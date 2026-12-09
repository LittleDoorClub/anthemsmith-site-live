#!/usr/bin/env python3
"""AnthemSmith forge bridge — the wire between the order backend and the forge.

Polls the replacement order backend's internal forge door for paid orders,
feeds each one into the EXISTING production forge (the GitHub repo
LittleDoorClub/anthemsmith-site-live: seed-shaped Supabase intake +
scripts/order_workflow.py prepare/forge), and posts the finished MP3 back to
the backend, which flips the order to "ready" for the customer.

Backend contract (order_api.py, all Bearer HANDOFF_TOKEN):
  GET  /internal/paid-orders                      -> {"orders": [...]}
  GET  /internal/orders/<id>/files/<stored_name>  -> raw photo bytes
  POST /internal/orders/<id>/delivered            -> raw MP3 body,
       200 {"order_id": ..., "status": "ready"}

Forge-side intake mirrors scripts/seed_test_order.py (commit 771b85a):
  1. anthemsmith_recovery_orders row: status "source_received",
     payment_state "verified_paid", unique payment_ref, mapped brief/delivery.
  2. Photo bytes -> Supabase storage bucket "anthemsmith-orders" at
     <forge_oid>/<uuid>.<ext>; anthemsmith_recovery_uploads rows "ready"
     with byte_size/mime_type/sha256 (the exact shape
     order_workflow.canonical_order() gates on).
  3. Vision rows via photo_intake.inspect_private_sources (the forge's own
     engine), coverage re-checked by (object_path, source_sha256) + model.

The forge order id must match order_workflow.ORDER_PATTERN
(AS-[A-Za-z0-9_-]{1,90}); the backend UUID does not, so the bridge mints a
deterministic forge id: "AS-BE-" + <backend order uuid>. Deterministic =
idempotent: a re-run finds the same forge order, uploads and analyses.

Config (environment):
  BACKEND_BASE          default https://backend-production-0f3d.up.railway.app/api
  HANDOFF_TOKEN         required (Bearer for the backend's internal door)
  FORGE_BRIDGE_DRY_RUN  "1" stubs the forge stage (see run_forge/forge_intake)
  FORGE_REPO_ROOT       checkout root of anthemsmith-site-live
                        (default: parent of scripts/ when this file lives in
                        scripts/, else the current directory)
  FORGE_BRIDGE_STATE    default ./bridged.json in the working directory
  FORGE_BRIDGE_WORKDIR  default ./bridge-work in the working directory
  Forge stage passthrough: SUPABASE_SERVICE_ROLE_KEY, OPENAI_API_KEY,
  OPENROUTER_API_KEY, MUAPI_KEY, AS_PRIVATE_AUDIO_ENABLED,
  AS_MUAPI_OUTPUT_HOSTS, RUNNER_TEMP.

Exit code: non-zero ONLY when the paid-orders fetch itself fails.
Per-order failures are isolated and logged; they never block other orders.
"""

import hashlib
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

BACKEND_BASE = os.environ.get(
    "BACKEND_BASE", "https://backend-production-0f3d.up.railway.app/api").rstrip("/")
HANDOFF_TOKEN = os.environ.get("HANDOFF_TOKEN", "")
DRY_RUN = os.environ.get("FORGE_BRIDGE_DRY_RUN", "") == "1"
STATE_PATH = Path(os.environ.get("FORGE_BRIDGE_STATE", "bridged.json"))
WORK_ROOT = Path(os.environ.get("FORGE_BRIDGE_WORKDIR", "bridge-work"))

# Mirror of scripts/order_workflow.py (771b85a): ORIGIN + photo_intake.BUCKET.
SUPABASE_ORIGIN = "https://veqpmdsiqcjjpxgcubrp.supabase.co"
BUCKET = "anthemsmith-orders"
ORDERS_TABLE = "anthemsmith_recovery_orders"
UPLOADS_TABLE = "anthemsmith_recovery_uploads"
ANALYSES_TABLE = "anthemsmith_recovery_analyses"
# uuid5 namespace for deterministic storage object names (idempotent re-runs).
OBJECT_NAMESPACE = uuid.UUID("7c9e2b48-3f6a-4c1d-9e52-a57e00000000")


def repo_root() -> Path:
    env = os.environ.get("FORGE_REPO_ROOT")
    if env:
        return Path(env).resolve()
    here = Path(__file__).resolve()
    if here.parent.name == "scripts":
        return here.parent.parent
    return Path.cwd()


def log(order_id, stage, message):
    print(f"[forge-bridge] order={order_id or '-'} stage={stage} {message}",
          flush=True)


class BridgeError(Exception):
    """Per-order failure; carries the stage it died in."""

    def __init__(self, stage, message):
        super().__init__(message)
        self.stage = stage


class FetchError(Exception):
    """The paid-orders fetch itself failed — the only fatal class."""


# --------------------------------------------------------------------------
# Backend door
# --------------------------------------------------------------------------

def backend_request(method, path, body=None, content_type=None):
    headers = {"Authorization": "Bearer " + HANDOFF_TOKEN}
    if content_type:
        headers["Content-Type"] = content_type
    req = urllib.request.Request(BACKEND_BASE + path, data=body,
                                 method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read()
    except urllib.error.URLError as exc:
        raise FetchError(f"backend unreachable: {exc.reason}") from exc


def fetch_paid_orders():
    status, raw = backend_request("GET", "/internal/paid-orders")
    if status != 200:
        raise FetchError(f"paid-orders fetch failed: HTTP {status}")
    try:
        payload = json.loads(raw.decode("utf-8"))
        orders = payload["orders"]
        if not isinstance(orders, list):
            raise ValueError("orders not a list")
    except (ValueError, KeyError, UnicodeDecodeError) as exc:
        raise FetchError(f"paid-orders payload unreadable: {exc}") from exc
    return orders


def download_order_files(order, workdir: Path):
    """Download every photo via the internal files door; preserve the brief."""
    files_dir = workdir / "files"
    files_dir.mkdir(parents=True, exist_ok=True)
    (workdir / "brief.json").write_text(
        json.dumps(order.get("brief") or {}, indent=1), encoding="utf-8")
    (workdir / "order.json").write_text(
        json.dumps(order, indent=1), encoding="utf-8")
    downloaded = []
    for entry in order.get("files") or []:
        stored = entry["stored_name"]
        if not re.fullmatch(r"[A-Za-z0-9._-]+", stored):
            raise BridgeError("download", f"unsafe stored_name {stored!r}")
        status, raw = backend_request(
            "GET", f"/internal/orders/{order['order_id']}/files/{stored}")
        if status != 200:
            raise BridgeError("download", f"file {stored}: HTTP {status}")
        dest = files_dir / stored
        dest.write_bytes(raw)
        downloaded.append({"stored_name": stored, "path": dest,
                           "original_name": entry.get("original_name", stored)})
        log(order["order_id"], "download", f"{stored} {len(raw)} bytes")
    if not downloaded:
        raise BridgeError("download", "order carries no files")
    return downloaded


def post_delivered(order_id, mp3_path: Path):
    data = mp3_path.read_bytes()
    status, raw = backend_request(
        "POST", f"/internal/orders/{order_id}/delivered",
        body=data, content_type="audio/mpeg")
    if status != 200:
        raise BridgeError("delivered", f"HTTP {status}: {raw[:200]!r}")
    try:
        payload = json.loads(raw.decode("utf-8"))
    except ValueError as exc:
        raise BridgeError("delivered", f"unreadable response: {exc}") from exc
    if payload.get("status") != "ready" or payload.get("order_id") != order_id:
        raise BridgeError("delivered", f"unexpected response: {payload!r}")
    return payload


# --------------------------------------------------------------------------
# State (bridged.json) — the backend also excludes delivered orders from
# paid-orders; this file is the belt to that contract's braces, and it is
# what the Actions workflow caches between runs.
# --------------------------------------------------------------------------

def load_state():
    try:
        return json.loads(STATE_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"orders": {}}


def save_state(state):
    tmp = STATE_PATH.with_name(STATE_PATH.name + ".tmp")
    tmp.write_text(json.dumps(state, indent=1), encoding="utf-8")
    os.replace(tmp, STATE_PATH)


# --------------------------------------------------------------------------
# Forge-side intake — mirrors scripts/seed_test_order.py (771b85a)
# --------------------------------------------------------------------------

def forge_order_id(backend_order_id: str) -> str:
    return "AS-BE-" + backend_order_id


def sniff_image(data: bytes):
    """(ext, mime) for the formats the forge gate accepts, else None."""
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return ".png", "image/png"
    if data[:2] == b"\xff\xd8":
        return ".jpg", "image/jpeg"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp", "image/webp"
    return None


def map_brief(backend_brief: dict):
    """Map the backend's schema_version-2 brief onto the forge's canonical
    brief/delivery pair (order_workflow.canonical_order's read shape;
    seed_test_order.py's written shape)."""
    brief = backend_brief or {}
    reference = brief.get("reference") or {}
    details_parts = []
    for key in ("details", "captions"):
        value = str(brief.get(key) or "").strip()
        if value:
            details_parts.append(value)
    names = str(brief.get("names") or "").strip()
    if names:
        details_parts.append("Names: " + names)
    details = "\n".join(details_parts)[:12000]
    intake = brief.get("intake")
    if intake not in ("photos", "screenshot"):
        intake = "photos"  # files are always present on a paid backend order
    forge_brief = {
        "intake": intake,
        "details": details,
        "category": str(brief.get("category") or "")[:80],
        "voice": str(brief.get("voice") or "").lower()[:80],
        "mood": str(brief.get("mood") or reference.get("genre") or "")[:80],
        "reference_url": str(reference.get("url") or "")[:2000],
        "public_audio_consent": False,
    }
    delivery_in = brief.get("delivery") or {}
    address = str(delivery_in.get("address") or "").strip()
    consent = brief.get("consent") is True
    if delivery_in.get("method") == "sms":
        delivery = {"mode": "sms", "email": "", "sms_to": address,
                    "consent_verified": consent}
    else:
        delivery = {"mode": "email", "email": address, "sms_to": "",
                    "consent_verified": consent}
    return forge_brief, delivery


def _supabase_req(key, url, data=None, method="GET", ctype="application/json",
                  extra=None):
    headers = {"apikey": key, "Authorization": "Bearer " + key,
               "User-Agent": "AnthemSmithForgeBridge/1.0"}
    if ctype:
        headers["Content-Type"] = ctype
    if extra:
        headers.update(extra)
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            body = resp.read()
            return resp.status, (json.loads(body)
                                 if body and ctype == "application/json" else body)
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read()


def _analyses_cover(uploads, analyses):
    """Mirror seed_test_order.analyses_cover: exact object + exact sha."""
    need = {(u.get("object_path"), str(u.get("sha256"))) for u in uploads}
    have = {(a.get("object_path"), str(a.get("source_sha256"))) for a in analyses}
    return bool(need) and need.issubset(have)


def forge_intake(order, workdir: Path):
    """Create the forge-side intake state for one backend order.

    Mirrors scripts/seed_test_order.py's writes exactly (same tables, same
    shapes, same read-back discipline), generalised from the fixed test
    order to any backend order. Returns {"forge_order_id", "object_paths"}.
    Raises BridgeError(stage="intake") on any mismatch — never guesses.
    """
    backend_id = order["order_id"]
    forge_oid = forge_order_id(backend_id)
    downloaded = order["_downloaded"]  # set by process_order before intake
    forge_brief, delivery = map_brief(order.get("brief") or {})
    payment_ref = "BACKEND-" + backend_id

    if DRY_RUN:
        marker = {
            "dry_run": True,
            "backend_order_id": backend_id,
            "forge_order_id": forge_oid,
            "payment_ref": payment_ref,
            "brief": forge_brief,
            "delivery": delivery,
            "files": [d["stored_name"] for d in downloaded],
        }
        (workdir / "forge-intake-marker.json").write_text(
            json.dumps(marker, indent=1), encoding="utf-8")
        log(backend_id, "intake", "dry-run marker written (no Supabase writes)")
        return {"forge_order_id": forge_oid, "object_paths": []}

    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "")
    if not key:
        raise BridgeError("intake", "SUPABASE_SERVICE_ROLE_KEY not configured")
    origin = SUPABASE_ORIGIN

    # Photo bytes + hashes first; the forge gate caps photos at 10 MB each
    # (canonical_order) even though the backend accepts 15 MB.
    blobs = []
    for item in downloaded:
        raw = item["path"].read_bytes()
        sniffed = sniff_image(raw)
        if not sniffed:
            raise BridgeError("intake",
                              f"{item['stored_name']}: not a JPG/PNG/WebP image")
        ext, mime = sniffed
        if len(raw) > 10 * 1024 * 1024:
            raise BridgeError("intake",
                              f"{item['stored_name']}: {len(raw)} bytes exceeds "
                              "the forge gate's 10 MB per-photo cap")
        object_name = str(uuid.uuid5(OBJECT_NAMESPACE,
                                     backend_id + "/" + item["stored_name"]))
        blobs.append({
            "object_path": f"{forge_oid}/{object_name}{ext}",
            "raw": raw, "sha256": hashlib.sha256(raw).hexdigest(),
            "mime_type": mime,
        })

    # 1 — the order row (idempotent: an existing gate-shaped row stands).
    st, rows = _supabase_req(
        key, f"{origin}/rest/v1/{ORDERS_TABLE}?order_id=eq.{forge_oid}"
             "&select=order_id,status,payment_state,payment_ref")
    if st != 200 or not isinstance(rows, list):
        raise BridgeError("intake", f"orders_read_{st}")
    # token_sha256 is NOT NULL + hex64 + UNIQUE on the live table; no customer
    # token exists forge-side, so derive it deterministically (seed's shape).
    token_sha256 = hashlib.sha256(
        ("anthemsmith-bridge:" + backend_id).encode()).hexdigest()
    if rows:
        row = rows[0]
        if not (row.get("payment_state") == "verified_paid"
                and row.get("payment_ref") == payment_ref
                and row.get("status") == "source_received"):
            raise BridgeError("intake", "existing_row_not_gate_shaped")
        log(backend_id, "intake", "forge order row already stands gate-shaped")
    else:
        st, body = _supabase_req(
            key, f"{origin}/rest/v1/{ORDERS_TABLE}", method="POST",
            data=json.dumps({
                "order_id": forge_oid, "token_sha256": token_sha256,
                "status": "source_received", "payment_state": "verified_paid",
                "payment_ref": payment_ref,
                "brief": forge_brief, "delivery": delivery}).encode(),
            extra={"Prefer": "return=minimal"})
        if st not in (200, 201):
            raise BridgeError("intake", f"order_insert_{st}_{str(body)[:200]}")
        log(backend_id, "intake", f"forge order row inserted ({forge_oid})")

    # payment_ref uniqueness across verified_paid rows (the gate re-reads it).
    st, rows = _supabase_req(
        key, f"{origin}/rest/v1/{ORDERS_TABLE}?payment_state=eq.verified_paid"
             f"&payment_ref=eq.{urllib.parse.quote(payment_ref, safe='')}"
             "&select=order_id")
    if st != 200 or len(rows) != 1 or rows[0].get("order_id") != forge_oid:
        raise BridgeError("intake", "payment_ref_not_unique")

    # 2 — storage objects + upload rows (seed step 2, same read-back shape).
    for blob in blobs:
        path = blob["object_path"]
        st, _ = _supabase_req(
            key, f"{origin}/storage/v1/object/{BUCKET}/{path}", method="POST",
            data=blob["raw"], ctype=blob["mime_type"],
            extra={"x-upsert": "true"})
        if st not in (200, 201):
            raise BridgeError("intake", f"object_put_{st}_{path}")
        st, rows = _supabase_req(
            key, f"{origin}/rest/v1/{UPLOADS_TABLE}"
                 f"?object_path=eq.{urllib.parse.quote(path, safe='')}"
                 "&select=object_path,status,sha256")
        if st != 200:
            raise BridgeError("intake", f"uploads_read_{st}")
        if rows:
            if (rows[0].get("status") != "ready"
                    or rows[0].get("sha256") != blob["sha256"]):
                raise BridgeError("intake",
                                  f"existing_upload_row_mismatch_{path}")
        else:
            st, body = _supabase_req(
                key, f"{origin}/rest/v1/{UPLOADS_TABLE}", method="POST",
                data=json.dumps({
                    "id": str(uuid.uuid4()), "order_id": forge_oid,
                    "object_path": path, "status": "ready",
                    "byte_size": len(blob["raw"]),
                    "mime_type": blob["mime_type"],
                    "sha256": blob["sha256"]}).encode(),
                extra={"Prefer": "return=minimal"})
            if st not in (200, 201):
                raise BridgeError("intake",
                                  f"upload_row_insert_{st}_{str(body)[:200]}")
        log(backend_id, "intake", f"object + row ready: {path}")

    # 3 — read-back in the gate's own shape (seed step 3).
    st, ups = _supabase_req(
        key, f"{origin}/rest/v1/{UPLOADS_TABLE}?order_id=eq.{forge_oid}"
             "&status=eq.ready&select=object_path,byte_size,sha256")
    total = sum(u["byte_size"] for u in ups) if st == 200 and ups else -1
    if st != 200 or len(ups) != len(blobs) or total > 50_000_000:
        raise BridgeError("intake", "final_readback")

    # 4 — vision analysis rows (seed step 4): the forge's own engine, run
    # only when coverage is short so a re-run spends nothing.
    def analyses_rows():
        st, rows = _supabase_req(
            key, f"{origin}/rest/v1/{ANALYSES_TABLE}?order_id=eq.{forge_oid}"
                 "&select=object_path,source_sha256,model")
        return rows if st == 200 and isinstance(rows, list) else None

    rows = analyses_rows()
    if rows is None:
        raise BridgeError("intake", "analyses_unreadable")
    if not _analyses_cover(ups, rows):
        scripts = repo_root() / "scripts"
        sys.path.insert(0, str(scripts))
        try:
            from photo_intake import PhotoIntakeError, inspect_private_sources
        except ImportError as exc:
            raise BridgeError("intake",
                              f"photo_intake_unavailable: {exc}") from exc
        vision_key = (os.environ.get("OPENROUTER_API_KEY")
                      or os.environ.get("OPENAI_API_KEY", ""))
        try:
            inspect_private_sources([u["object_path"] for u in ups],
                                    forge_oid, origin, key, vision_key)
        except PhotoIntakeError as exc:
            raise BridgeError("intake", f"vision_{exc}") from exc
        except Exception as exc:  # the seed fails this class as vision_unavailable
            raise BridgeError("intake", "vision_unavailable") from exc
        rows = analyses_rows()
    if rows is None or not _analyses_cover(ups, rows):
        raise BridgeError("intake", "analysis_readback_incomplete")
    if any(not isinstance(r.get("model"), str) or not r["model"] for r in rows):
        raise BridgeError("intake", "analysis_model_missing")
    log(backend_id, "intake",
        f"vision coverage ok: {len(rows)} analysis rows for {len(ups)} uploads")
    return {"forge_order_id": forge_oid,
            "object_paths": [u["object_path"] for u in ups]}


# --------------------------------------------------------------------------
# The forge run — scripts/order_workflow.py, invoked the way
# .github/workflows/anthemsmith-order.yml invokes it (prepare -> forge).
# The publish/deliver steps are deliberately NOT run: delivery belongs to
# the backend now (the customer holds the backend recovery token), and the
# forge's own Twilio/Resend delivery would double-deliver.
# --------------------------------------------------------------------------

def silent_mp3_bytes(seconds=1.0) -> bytes:
    """A tiny valid silent MP3: MPEG-1 Layer III frames, 128 kbps, 44.1 kHz.

    Frame header FF FB 90 00; frame length 144*128000/44100 = 417 bytes;
    zero payload decodes as silence. Starts with 0xFF, satisfying the
    backend's MP3 sniff, and ~38 frames make it > 1 KB.
    """
    frame = b"\xff\xfb\x90\x00" + b"\x00" * (417 - 4)
    frames = max(3, int(seconds * 44100 / 1152) + 1)
    return frame * frames


def run_forge(order, workdir: Path) -> Path:
    """Run the existing forge for this order; return the delivered MP3 path.

    Real mode: order_workflow.py prepare -> forge, driven by a synthetic
    workflow_dispatch event (the shape anthemsmith-order.yml consumes).
    The full song lands in the private stage at
    RUNNER_TEMP/anthemsmith-private/<forge_oid>/songs/<forge_oid>-full.mp3
    (order_workflow.forge's own staging; private_audio.register_audio reads
    its bytes from there and leaves the file in place).
    """
    backend_id = order["order_id"]
    forge_oid = forge_order_id(backend_id)

    if DRY_RUN:
        mp3_path = workdir / "dry-run-song.mp3"
        mp3_path.write_bytes(silent_mp3_bytes(1.0))
        log(backend_id, "forge",
            f"dry-run silent MP3 synthesized ({mp3_path.stat().st_size} bytes)")
        return mp3_path

    root = repo_root()
    workflow = root / "scripts" / "order_workflow.py"
    if not workflow.is_file():
        raise BridgeError("forge", f"order_workflow.py not found under {root}")
    runner_temp = Path(os.environ.get("RUNNER_TEMP") or (workdir / "runner-temp"))
    runner_temp.mkdir(parents=True, exist_ok=True)
    event_path = workdir / "github-event.json"
    event_path.write_text(json.dumps({"inputs": {"order_id": forge_oid}}),
                          encoding="utf-8")
    env = dict(os.environ)
    env.update({
        "GITHUB_EVENT_PATH": str(event_path),
        "RUNNER_TEMP": str(runner_temp),
        "GITHUB_OUTPUT": str(workdir / "github-output.txt"),
    })
    for stage in ("prepare", "forge"):
        completed = subprocess.run(
            [sys.executable, str(workflow), stage],
            cwd=str(root), env=env, capture_output=True, text=True,
            timeout=30 * 60)
        if completed.returncode != 0:
            # Child output can quote customer material; log only the tail of
            # the stage's own operator lines, never the full stream.
            tail = (completed.stdout or "").strip().splitlines()[-3:]
            raise BridgeError(
                "forge", f"order_workflow {stage} exited "
                         f"{completed.returncode}: {' | '.join(tail)}")
        log(backend_id, "forge", f"order_workflow {stage} ok")
    full = (runner_temp / "anthemsmith-private" / forge_oid / "songs"
            / (forge_oid + "-full.mp3"))
    if not full.is_file() or full.stat().st_size == 0:
        raise BridgeError("forge", f"full MP3 not found at {full}")
    log(backend_id, "forge",
        f"full MP3 staged: {full} ({full.stat().st_size} bytes)")
    return full


# --------------------------------------------------------------------------
# Per-order pipeline
# --------------------------------------------------------------------------

def process_order(order, state):
    backend_id = order["order_id"]
    workdir = WORK_ROOT / backend_id
    workdir.mkdir(parents=True, exist_ok=True)
    stage = "download"
    try:
        downloaded = download_order_files(order, workdir)
        order["_downloaded"] = downloaded
        stage = "intake"
        forge_intake(order, workdir)
        stage = "forge"
        mp3_path = run_forge(order, workdir)
        stage = "delivered"
        post_delivered(backend_id, mp3_path)
    except BridgeError as exc:
        log(backend_id, exc.stage, f"FAILED: {exc}")
        return "failed"
    except Exception as exc:  # isolation: one order never kills the run
        log(backend_id, stage,
            f"FAILED (unexpected): {type(exc).__name__}: {exc}")
        return "failed"
    state["orders"][backend_id] = {
        "forge_order_id": forge_order_id(backend_id),
        "status": "ready",
        "bridged_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "dry_run": DRY_RUN,
    }
    save_state(state)
    log(backend_id, "done", "bridged -> backend status ready")
    return "bridged"


def main():
    if not HANDOFF_TOKEN:
        log("-", "config", "WARNING: HANDOFF_TOKEN is empty; the fetch will fail")
    log("-", "start", f"backend={BACKEND_BASE} dry_run={DRY_RUN}")
    try:
        orders = fetch_paid_orders()
    except FetchError as exc:
        log("-", "fetch", f"FATAL: {exc}")
        return 1
    state = load_state()
    bridged = skipped = failed = 0
    for order in orders:
        backend_id = order.get("order_id", "")
        if backend_id in state.get("orders", {}):
            skipped += 1
            log(backend_id, "skip", "already in bridged.json")
            continue
        outcome = process_order(order, state)
        if outcome == "bridged":
            bridged += 1
        else:
            failed += 1
    print(f"BRIDGE_SUMMARY fetched={len(orders)} bridged={bridged} "
          f"skipped={skipped} failed={failed}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
