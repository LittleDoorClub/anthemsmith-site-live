/* Free-song claims: pool counter -> claim -> private order link.
 * Same API base and brief shape (schema_version 2) as order-client.js.
 * The server is authoritative for the pool, the phone dedup and the
 * queue guard; this page only renders what /claims/status reports.
 */
(function () {
  'use strict';
  const counter = document.getElementById('claimCounter');
  const closed = document.getElementById('claimClosed');
  const closedTitle = document.getElementById('claimClosedTitle');
  const closedText = document.getElementById('claimClosedText');
  const form = document.getElementById('claimForm');
  const done = document.getElementById('claimDone');
  const statusLine = document.getElementById('claimStatus');
  const button = document.getElementById('claimButton');
  const photoInput = document.getElementById('photoUpload');
  const photoCount = document.getElementById('photoCount');
  const api = new URL(window.ANTHEMSMITH_API_BASE || '/api', location.origin);
  let pending = null, busy = false, claimed = false;

  const MOODS = {
    'My Story': ['Life journey', 'Hometown roots', 'Comeback', 'Celebration', 'Heartbreak', 'Surprise me'],
    'Funny': ['Playful roast', 'Inside jokes', 'Birthday chaos', 'Surprise me'],
    'Couples': ['In love', 'Crush', 'Missing you', 'Breakup', 'Anniversary', 'Surprise me'],
    'Friendship': ['Best friends', 'Partners in crime', 'Funny', 'Flirty', 'Falling out', 'Surprise me']
  };
  const category = document.getElementById('categorySelect');
  const mood = document.getElementById('moodSelect');
  function fillMoods() {
    mood.innerHTML = '';
    (MOODS[category.value] || []).forEach(name => {
      const option = document.createElement('option');
      option.textContent = name;
      mood.append(option);
    });
  }
  category.addEventListener('change', fillMoods);
  fillMoods();

  if (api.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(api.hostname)) {
    counter.textContent = 'The claim service is temporarily unavailable. Please try again shortly.';
    return;
  }
  const endpoint = path => api.href.replace(/\/$/, '') + path;

  async function jsonFetch(path, options) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90000);
    try {
      const r = await fetch(endpoint(path), Object.assign({}, options || {}, {
        signal: controller.signal, credentials: 'omit', cache: 'no-store',
        redirect: 'error', referrerPolicy: 'no-referrer'
      }));
      const body = await r.json().catch(() => null);
      return { status: r.status, ok: r.ok, body };
    } finally { clearTimeout(timer); }
  }

  // Validators mirror order-client.js so a claim brief reads exactly
  // like an order brief on the server.
  function phoneNumber(value) {
    const raw = value.trim();
    if (!/^[+\d\s().-]+$/.test(raw)) throw new Error('Enter a valid mobile number.');
    const digits = raw.replace(/\D/g, '');
    const normalized = raw.startsWith('+') ? '+' + digits : digits.length === 10 ? '+1' + digits : digits.length === 11 && digits[0] === '1' ? '+' + digits : '';
    if (!/^\+[1-9]\d{7,14}$/.test(normalized)) throw new Error('Include your country code, starting with +, if you are outside the US or Canada.');
    return normalized;
  }
  function instagramHandle(value) {
    // Optional @handle, for delivery shoutouts only — never an intake
    // source. Mirrors order-client.js: a bare handle, an @handle, or a
    // pasted profile link all normalize to the canonical profile URL.
    const raw = (value || '').trim();
    if (!raw) return null;
    const fromUrl = raw.match(/^(?:https?:\/\/)?(?:www\.)?instagram\.com\/([A-Za-z0-9_.]{1,30})\/?$/i);
    const handle = fromUrl ? fromUrl[1] : raw.replace(/^@+/, '');
    if (!/^[A-Za-z0-9_.]{1,30}$/.test(handle) || ['p', 'reel', 'reels', 'stories', 'explore', 'accounts'].includes(handle.toLowerCase())) throw new Error('That does not look like an Instagram handle — or just leave it blank.');
    return 'https://www.instagram.com/' + handle + '/';
  }
  function trackUrl(value) {
    const raw = value.trim();
    if (!raw) return '';
    let url;
    try { url = new URL(raw); } catch (_) {}
    const message = 'Paste a YouTube video link or a Spotify track link from open.spotify.com.';
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) throw new Error(message);
    if (url.hostname === 'open.spotify.com') {
      const track = url.pathname.match(/^\/(?:intl-[a-z]{2}\/)?track\/([a-zA-Z0-9]{22})\/?$/);
      if (track) return 'https://open.spotify.com/track/' + track[1];
    }
    const youtube = ['www.youtube.com', 'youtube.com', 'm.youtube.com', 'music.youtube.com'];
    let video;
    if (url.hostname === 'youtu.be') video = url.pathname.replace(/^\/|\/$/g, '');
    else if (youtube.includes(url.hostname)) {
      if (url.pathname === '/watch') video = url.searchParams.get('v');
      else video = url.pathname.match(/^\/(?:embed|shorts)\/([a-zA-Z0-9_-]{11})\/?$/)?.[1];
    }
    if (video && /^[a-zA-Z0-9_-]{11}$/.test(video)) return 'https://www.youtube.com/watch?v=' + video;
    throw new Error(message);
  }

  function selectedFiles() {
    return Array.from(photoInput.files || []);
  }
  function checkFiles() {
    const files = selectedFiles();
    if (!files.length) { photoCount.textContent = ''; return files; }
    if (files.length > 10 || files.reduce((s, f) => s + f.size, 0) > 50 * 1024 * 1024 ||
        files.some(f => f.size <= 0 || f.size > 15 * 1024 * 1024 || !['image/jpeg', 'image/png', 'image/webp'].includes(f.type))) {
      photoCount.textContent = 'Use JPG, PNG or WebP images: up to 10, 15 MB each and 50 MB total.';
    } else {
      photoCount.textContent = files.length + (files.length === 1 ? ' photo ready.' : ' photos ready.');
    }
    return files;
  }
  photoInput.addEventListener('change', checkFiles);

  // Android photo pickers grant only temporary read access to a picked File:
  // by submit time the grant can be gone and File.arrayBuffer() throws
  // NotReadableError, killing the claim after the whole form is filled. So the
  // bytes are snapshotted at SELECTION time, while the grant is fresh: each
  // picked file is copied into an in-memory Blob and its SHA-256 computed
  // then. Submit consumes only the snapshots and never reads a raw File.
  // (Same fix as order-client.js.)
  const intakeSnapshots = new Map();
  const SNAPSHOT_REPICK_MESSAGE = 'We could not read one of your photos. Please pick it again, then continue.';
  function snapshotIntakeFile(file) {
    const entry = { blob: null, hash: null, error: null, done: null };
    entry.done = (async () => {
      try {
        const buffer = await file.arrayBuffer();
        const digest = await crypto.subtle.digest('SHA-256', buffer);
        entry.hash = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
        entry.blob = new Blob([buffer], { type: file.type });
      } catch (error) {
        entry.error = error;
        // Surface the failure now, while the customer can still re-pick with
        // a live grant — never defer it to submit.
        photoCount.textContent = SNAPSHOT_REPICK_MESSAGE;
      }
      return entry;
    })();
    intakeSnapshots.set(file, entry);
    return entry;
  }
  function snapshotSelection() {
    for (const file of selectedFiles()) {
      if (!intakeSnapshots.has(file)) snapshotIntakeFile(file);
    }
  }
  // Registered after checkFiles, so when this listener runs the accepted
  // selection is already settled and counted.
  photoInput.addEventListener('change', snapshotSelection);

  function collect() {
    const files = selectedFiles();
    if (!files.length) throw new Error('Add at least one photo or a grid screenshot — that is what your song is built from.');
    if (files.length > 10 || files.reduce((s, f) => s + f.size, 0) > 50 * 1024 * 1024 ||
        files.some(f => f.size <= 0 || f.size > 15 * 1024 * 1024 || !['image/jpeg', 'image/png', 'image/webp'].includes(f.type))) {
      throw new Error('Use JPG, PNG or WebP images: up to 10, 15 MB each and 50 MB total.');
    }
    if (!document.getElementById('consent').checked) throw new Error('Please confirm you have permission to share this content.');
    const contact = phoneNumber(document.getElementById('deliveryPhone').value || '');
    const profile = instagramHandle(document.getElementById('instagramHandle').value || '');
    const reference = {
      url: trackUrl(document.getElementById('referenceUrl').value || ''),
      artist: document.getElementById('artist').value.trim(),
      song: document.getElementById('songTitle').value.trim(),
      genre: document.getElementById('genre').value || ''
    };
    if (!reference.url && Boolean(reference.artist) !== Boolean(reference.song)) {
      throw new Error('Enter both the artist and song title, or clear them and choose a genre.');
    }
    if (!reference.genre && !reference.url && !reference.artist) {
      throw new Error('Choose a genre, paste a song link, or enter both an artist and song title.');
    }
    const voice = form.querySelector('[name="voice"]:checked');
    if (!voice) throw new Error('Choose a voice for your song.');
    const request = {
      schema_version: 2,
      intake: 'photos',
      instagram_urls: profile ? [profile] : [],
      captions: document.getElementById('captions').value.trim(),
      details: document.getElementById('details').value.trim(),
      names: document.getElementById('names').value.trim(),
      category: category.value,
      mood: mood.value,
      voice: voice.value,
      reference,
      delivery: { method: 'sms', address: contact },
      consent: true,
      files: files.map(f => ({ name: f.name, type: f.type, size: f.size, last_modified: f.lastModified }))
    };
    return { request, files };
  }

  function showClosed(title, text) {
    form.hidden = true;
    closed.hidden = false;
    closedTitle.textContent = title;
    closedText.textContent = text;
  }
  function renderStatus(view) {
    if (claimed) return;
    if (!view || typeof view.claims_remaining !== 'number') {
      counter.textContent = 'The pool counter is unreachable right now. Please try again shortly.';
      return;
    }
    counter.innerHTML = '';
    const strong = document.createElement('strong');
    strong.textContent = view.claims_remaining + ' of ' + view.pool_size + ' free songs left';
    counter.append(strong);
    if (!view.enabled) {
      showClosed('The giveaway is not open right now.',
        'The free-song pool opens with the giveaway. Until then, the song is $5 — and worth it.');
    } else if (view.pool_empty) {
      showClosed('All the free songs are claimed.',
        'The pool is empty — every free song found its person. Yours is still $5.');
    } else if (view.claims_paused) {
      showClosed('We are catching up.',
        'Claims are paused while we finish the songs already in line — the next ones deserve the same care. Check back in a little while; the counter above stays live.');
    } else {
      closed.hidden = true;
      form.hidden = false;
    }
  }
  async function refresh() {
    try {
      const result = await jsonFetch('/claims/status', { method: 'GET' });
      if (result.ok) renderStatus(result.body);
    } catch (_) { /* the next poll retries; the form never guesses pool state */ }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    statusLine.textContent = '';
    let collected;
    try { collected = collect(); }
    catch (error) { statusLine.textContent = error.message; return; }
    busy = true;
    button.disabled = true;
    button.textContent = 'Claiming…';
    try {
      // A content fingerprint preserves idempotency on a network retry,
      // including files with identical names but different bytes (the
      // order form's pattern). Changed input gets a new key.
      const hashes = [];
      for (const f of collected.files) {
        const entry = intakeSnapshots.get(f);
        if (!entry) { statusLine.textContent = SNAPSHOT_REPICK_MESSAGE; return; }
        await entry.done;
        if (entry.error || !entry.blob || !entry.hash) { statusLine.textContent = SNAPSHOT_REPICK_MESSAGE; return; }
        hashes.push(entry.hash);
      }
      const fingerprint = JSON.stringify([collected.request, hashes]);
      if (!pending || pending.fingerprint !== fingerprint) pending = { fingerprint, key: crypto.randomUUID() };
      const payload = new FormData();
      payload.append('request', JSON.stringify(collected.request));
      collected.files.forEach(f => payload.append('files', intakeSnapshots.get(f).blob, f.name));
      const result = await jsonFetch('/claims', {
        method: 'POST', headers: { 'Idempotency-Key': pending.key }, body: payload
      });
      const body = result.body || {};
      if (result.ok && body.order_id && body.recovery_token) {
        claimed = true;
        try {
          sessionStorage.setItem('anthemsmith_private_' + body.order_id,
            JSON.stringify({ order_id: body.order_id, token: body.recovery_token }));
        } catch (_) { /* the private link below is the record */ }
        const link = new URL('backend-song.html', location.href);
        link.hash = new URLSearchParams({ order: body.order_id, token: body.recovery_token }).toString();
        document.getElementById('claimPrivateLink').href = link.href;
        form.hidden = true;
        closed.hidden = true;
        done.hidden = false;
        counter.innerHTML = '';
        const strong = document.createElement('strong');
        strong.textContent = typeof body.claims_remaining === 'number'
          ? body.claims_remaining + ' free songs left in the pool' : '';
        counter.append(strong);
        done.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
      if (body.error === 'pool_empty' || body.error === 'claims_paused' || body.error === 'claims_disabled') {
        await refresh();
        statusLine.textContent = body.message || '';
        return;
      }
      statusLine.textContent = body.message ||
        (result.status === 429 ? 'Please wait a moment, then try again.' : 'We could not save your claim. Please try again.');
    } catch (error) {
      statusLine.textContent = error.name === 'AbortError'
        ? 'Claiming timed out. Try again; the same request will not be duplicated.'
        : 'We could not reach the claim service. Please try again.';
    } finally {
      busy = false;
      button.disabled = false;
      button.textContent = 'Claim my free song';
    }
  });

  refresh();
  setInterval(refresh, 20000);
})();
