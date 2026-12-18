/* Durable orders: private intake -> verified payment -> recoverable delivery.
 * The server is authoritative for payment, generation and notification status.
 * No public relay, client-paid flag, or browser-triggered generation exists here.
 */
(function () {
  'use strict';
  const form = document.getElementById('songForm');
  const brief = document.getElementById('brief');
  const feedback = document.getElementById('requestStatus');
  const button = document.getElementById('checkoutButton');
  const storageKey = 'anthemsmith_order_v2';
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const oldOrder = /^AS-[A-Za-z0-9_-]{8,80}$/;
  const cancelledReturn = new URLSearchParams(location.search).get('cancelled') === '1';
  // Item 42 — campaign attribution capture (additive, optional): read ONLY
  // the allowlisted source/click-ID params from the landing URL, at form
  // load here and again in collect() so a late query change is not lost.
  // Sanitized: control chars stripped, trimmed, max 200 chars each;
  // empty values dropped entirely. Sent as one nested `attribution`
  // object on the create brief, only when non-empty.
  const ATTRIBUTION_KEYS = ['utm_source','utm_medium','utm_campaign','utm_content','utm_term','fbclid','gclid','ttclid'];
  function captureAttribution() {
    const params = new URLSearchParams(location.search);
    const out = {};
    for (const key of ATTRIBUTION_KEYS) {
      const raw = params.get(key);
      if (raw === null) continue;
      const clean = raw.replace(/[\x00-\x1F\x7F]/g, '').trim().slice(0, 200);
      if (clean) out[key] = clean;
    }
    return out;
  }
  const landingAttribution = captureAttribution();
  const api = new URL(window.ANTHEMSMITH_API_BASE || '/api', location.origin);
  const captionsField = 'laneDetails2';
  let pending = null, busy = false, pollTimer = null, networkFailures = 0;
  let watchVersion = 0, clearMedia = () => {};
  let songBlob = null, songBlobOrderId = null;

  if (api.protocol !== 'https:' && !['localhost','127.0.0.1'].includes(api.hostname)) {
    (feedback || brief).textContent = 'The order service is temporarily unavailable. Please try again shortly.';
    if (button) button.disabled = true;
    return;
  }
  const endpoint = path => api.href.replace(/\/$/, '') + path;
  function safeUrl(value, allowedHosts) {
    const url = new URL(value, location.origin);
    if (url.protocol !== 'https:' && !['localhost','127.0.0.1'].includes(url.hostname)) throw new Error('Invalid link.');
    if (allowedHosts && !allowedHosts.includes(url.hostname)) throw new Error('Invalid checkout link.');
    return url.href;
  }
  function phoneNumber(value) {
    const raw = value.trim();
    if (!/^[+\d\s().-]+$/.test(raw)) throw new Error('Enter a valid mobile number, or choose email.');
    const digits = raw.replace(/\D/g, '');
    const normalized = raw.startsWith('+') ? '+' + digits : digits.length === 10 ? '+1' + digits : digits.length === 11 && digits[0] === '1' ? '+' + digits : '';
    if (!/^\+[1-9]\d{7,14}$/.test(normalized)) throw new Error('Include your country code, starting with +, or choose email.');
    return normalized;
  }
  function instagramHandle(value) {
    // Optional @handle, for delivery shoutouts only. It is never an intake
    // source: a bare handle, an @handle, or a pasted profile link all
    // normalize to the canonical profile URL the brief already carries.
    const raw = (value || '').trim();
    if (!raw) return null;
    const fromUrl = raw.match(/^(?:https?:\/\/)?(?:www\.)?instagram\.com\/([A-Za-z0-9_.]{1,30})\/?$/i);
    const handle = fromUrl ? fromUrl[1] : raw.replace(/^@+/, '');
    if (!/^[A-Za-z0-9_.]{1,30}$/.test(handle) || ['p','reel','reels','stories','explore','accounts'].includes(handle.toLowerCase())) throw new Error('That does not look like an Instagram handle — or just leave it blank.');
    return 'https://www.instagram.com/' + handle + '/';
  }
  function trackUrl(value) {
    const raw=value.trim();
    if (!raw) return '';
    let url;
    try { url=new URL(raw); } catch (_) {}
    const message='Paste a YouTube video link or a Spotify track link from open.spotify.com.';
    if (!url || url.protocol!=='https:' || url.username || url.password || url.port) throw new Error(message);
    if (url.hostname==='open.spotify.com') {
      const track=url.pathname.match(/^\/(?:intl-[a-z]{2}\/)?track\/([a-zA-Z0-9]{22})\/?$/);
      if (track) return 'https://open.spotify.com/track/'+track[1];
    }
    const youtube=['www.youtube.com','youtube.com','m.youtube.com','music.youtube.com'];
    let video;
    if (url.hostname==='youtu.be') video=url.pathname.replace(/^\/|\/$/g,'');
    else if (youtube.includes(url.hostname)) {
      if (url.pathname==='/watch') video=url.searchParams.get('v');
      else video=url.pathname.match(/^\/(?:embed|shorts)\/([a-zA-Z0-9_-]{11})\/?$/)?.[1];
    }
    if (video && /^[a-zA-Z0-9_-]{11}$/.test(video)) return 'https://www.youtube.com/watch?v='+video;
    throw new Error(message);
  }
  const SOURCE_LINE_MESSAGE = "We have your photos. Add one sentence in your own words so your song can include a line that's yours.";
  const SOURCE_CHECKING_MESSAGE = "Checking your photos and story\u2026";
  const SOURCE_READY_MESSAGE = "Your source is ready. Continue to $5 checkout.";
  function customerLine(value) {
    // The chorus anchor must be the customer's own words (F1): one real
    // line in the captions or the details. Names, a handle, links and the
    // musical reference never count \u2014 none of them is a line they wrote.
    const words = (value || '').split(/\s+/).filter(w => /[A-Za-z0-9]/.test(w));
    return words.length >= 4;
  }
  function updateSoundFields() {
    const fields=form.elements;
    const artist=fields.artist.value.trim(), song=fields.song.value.trim(), url=fields.referenceUrl;
    fields.genre.required=!url.value.trim() && !artist && !song;
    fields.artist.required=!url.value.trim() && Boolean(song);
    fields.song.required=!url.value.trim() && Boolean(artist);
    const refStatus=document.getElementById('referenceStatus');
    try {const canon=trackUrl(url.value);url.setCustomValidity('');
      if (refStatus) { if (canon) {refStatus.textContent='\u2713 Got it \u2014 we will study that song\u2019s sound. Your link covers the sound, so genre is optional.';refStatus.className='field-status good';} else {refStatus.textContent='';refStatus.className='field-status';} }
    }
    catch (error) {url.setCustomValidity(error.message);
      if (refStatus) {refStatus.textContent=error.message+' Paste the full link from YouTube or Spotify.';refStatus.className='field-status bad';}
    }
  }
  function collect() {
    const values = Object.fromEntries(Array.from(new FormData(form)).filter(([,v]) => typeof v === 'string'));
    const files = selectedIntakeFiles();
    // The upload is the only source: production rejects an order with no
    // photo (422 instagram_photo_upload_required). The optional @handle
    // rides along as context; it never substitutes for an upload.
    if (!files.length) throw new Error('Add at least one photo or a grid screenshot — that is what your song is built from.');
    const max = 10;
    if (files.length > max || files.reduce((s,f)=>s+f.size,0) > 50*1024*1024 || files.some(f=>f.size<=0 || f.size>15*1024*1024 || !['image/jpeg','image/png','image/webp'].includes(f.type))) throw new Error('Use JPG, PNG or WebP images: up to 15 MB each and 50 MB total.');
    if (values.consent !== 'yes') throw new Error('Please confirm you have permission to share this content.');
    const delivery = values.delivery;
    if (!['sms','email'].includes(delivery)) throw new Error('Choose text or email delivery.');
    const contact = delivery === 'sms' ? phoneNumber(values.phone || '') : (values.email || '').trim();
    if (delivery === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact)) throw new Error('Enter a valid email address, or choose text.');
    const profile = instagramHandle(values.instagramHandle || '');
    const profiles = profile ? [profile] : [];
    const reference={url:trackUrl(values.referenceUrl || ''), artist:(values.artist || '').trim(),
      song:(values.song || '').trim(), genre:values.genre || ''};
    if (!['Male','Female'].includes(values.voice)) throw new Error('Choose a voice for your song.');
    if (!reference.url && Boolean(reference.artist)!==Boolean(reference.song)) {
      throw new Error('Enter both the artist and song title, or clear them and choose a genre.');
    }
    if (!reference.genre && !reference.url && !reference.artist) {
      throw new Error('Choose a genre, paste a song link, or enter both an artist and song title.');
    }
    const request = {
      schema_version:2,
      intake:'photos',
      instagram_urls:profiles,
      captions:(values[captionsField] || '').trim(),
      details:(values.details || '').trim(),
      names:(values.names || '').trim(),
      category:values.category,
      mood:values.mood,
      voice:values.voice,
      reference,
      delivery:{method:delivery,address:contact},
      consent:true,
      files:files.map(f=>({name:f.name,type:f.type,size:f.size,last_modified:f.lastModified}))
    };
    // Item 42: fresh capture wins per key; the form-load capture fills
    // any key the current query no longer carries. Omitted when empty.
    const attribution = {...landingAttribution, ...captureAttribution()};
    if (Object.keys(attribution).length) request.attribution = attribution;
    return {request,files};
  }
  function setDelivery() {
    const sms = form.querySelector('[name="delivery"]:checked').value === 'sms';
    document.getElementById('phoneField').hidden = !sms;
    document.getElementById('emailField').hidden = sms;
    const phone = document.getElementById('deliveryPhone'), email = document.getElementById('deliveryEmail');
    phone.disabled = !sms; phone.required = sms;
    email.disabled = sms; email.required = !sms;
  }
  function updatePhoneStatus(){
    const el=document.getElementById('phoneStatus'); if(!el) return;
    const checked=form.querySelector('[name="delivery"]:checked');
    const sms=!checked || checked.value==='sms';
    const raw=(document.getElementById('deliveryPhone')?.value||'').trim();
    if(!sms||!raw){el.textContent='';el.className='field-status';return;}
    try{const n=phoneNumber(raw);
      const disp=/^\+1\d{10}$/.test(n)?'('+n.slice(2,5)+') '+n.slice(5,8)+'-'+n.slice(8):n;
      el.textContent='\u2713 '+disp+' \u2014 your private song link lands here.';el.className='field-status good';
    }catch(e){el.textContent=e.message;el.className='field-status bad';}
  }
  function updateFormHint(){
    const hint=document.getElementById('formHint'); if(!hint) return;
    if (typeof PAUSED!=='undefined' && PAUSED) {hint.textContent='';return;}
    const f=form.elements; const missing=[];
    let files=[]; try{files=selectedIntakeFiles();}catch(_){}
    if(!files.length) missing.push('a photo or grid screenshot');
    if(!customerLine(f[captionsField]?.value||'') && !customerLine(f.details?.value||'')) missing.push('one sentence in your own words');
    if(!['Male','Female'].includes(f.voice.value)) missing.push('a voice');
    let urlOk=false; try{urlOk=Boolean(trackUrl(f.referenceUrl.value));}catch(_){}
    if(!f.genre.value && !urlOk && !(f.artist.value.trim()&&f.song.value.trim())) missing.push('a genre, a song link, or an artist + song title');
    const checked=form.querySelector('[name="delivery"]:checked');
    const sms=!checked || checked.value==='sms';
    if(sms && !(f.phone?.value||'').trim()) missing.push('your mobile number');
    if(!sms && !(f.email?.value||'').trim()) missing.push('your email');
    const consent=document.getElementById('consent_rights');
    if(consent && !consent.checked) missing.push('the permission checkbox');
    if(missing.length){hint.textContent='Still needed: '+missing[0]+(missing.length>1?' (+'+(missing.length-1)+' more)':'')+'.';hint.className='form-hint';}
    else{hint.textContent='\u2713 Everything\u2019s in \u2014 you\u2019re ready.';hint.className='form-hint ready';}
  }

  // Containment gate (incident). Ordering stays paused until live verification passes, so no
  // new order, upload or payment can leave this page. Recovery of an existing order is NOT paused:
  // restore()/watch() below still read the private link and show a paid customer their song.
  const PAUSED = window.ANTHEMSMITH_ORDERING_PAUSED !== false;
  const PAUSE_MESSAGE = 'New orders are temporarily paused while we verify uploads and payment. '
    + 'Already paid? Open your saved private order link. Do not pay again.';
  if (form) {
    document.querySelectorAll('[data-pause-notice]').forEach(el=>{el.hidden=!PAUSED;});
    if (PAUSED) document.querySelectorAll('[data-paused-label]').forEach(el=>{el.textContent=el.dataset.pausedLabel;});
    form.querySelectorAll('[name="delivery"]').forEach(el=>el.addEventListener('change',setDelivery));
    setDelivery();
    updateSoundFields();
    updatePhoneStatus();
    updateFormHint();
    form.addEventListener('input',event=>{
      feedback.textContent='';
      if (['genre','artist','song','referenceUrl'].includes(event.target.name)) updateSoundFields();
      updatePhoneStatus();
      updateFormHint();
    });
    form.addEventListener('change',()=>{updateSoundFields();updatePhoneStatus();updateFormHint();});
    form.addEventListener('invalid',event=>{
      const details=event.target.closest('details');
      if (details) details.open=true;
    },true);
    button.disabled = PAUSED;
    button.textContent = PAUSED ? 'Ordering paused' : 'Continue to secure payment — $5';
    if (PAUSED) feedback.textContent = PAUSE_MESSAGE;
    if (PAUSED) form.hidden = true; // paused means no fillable form: the notice above the form carries the state
  }

  // Android photo pickers grant only temporary read access to a picked File:
  // by submit time the grant can be gone and File.arrayBuffer() throws
  // NotReadableError, killing the order after the whole form is filled. So the
  // bytes are snapshotted at SELECTION time, while the grant is fresh: each
  // picked file is copied into an in-memory Blob and its SHA-256 computed
  // then. Submit consumes only the snapshots and never reads a raw File.
  const intakeSnapshots = new Map();
  const SNAPSHOT_REPICK_MESSAGE = 'We could not read one of your photos. Please pick it again, then continue.';
  function snapshotIntakeFile(file) {
    const entry = {blob:null, hash:null, error:null, done:null};
    entry.done = (async () => {
      try {
        const buffer = await file.arrayBuffer();
        const digest = await crypto.subtle.digest('SHA-256', buffer);
        entry.hash = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
        entry.blob = new Blob([buffer], {type:file.type});
      } catch (error) {
        entry.error = error;
        // Surface the failure now, while the customer can still re-pick with
        // a live grant — never defer it to submit.
        if (feedback) feedback.textContent = SNAPSHOT_REPICK_MESSAGE;
      }
      return entry;
    })();
    intakeSnapshots.set(file, entry);
    return entry;
  }
  function snapshotSelection() {
    let files;
    try { files = selectedIntakeFiles(); } catch (_) { return; }
    for (const file of files) if (!intakeSnapshots.has(file)) snapshotIntakeFile(file);
  }
  // app.js registers its change handler first (it loads before this file),
  // so when this listener runs the accepted selection is already settled:
  // a rejected pick never enters selectedIntakeFiles() and is never read.
  const photoInput = document.getElementById('photoUpload');
  if (photoInput) photoInput.addEventListener('change', snapshotSelection);

  async function jsonFetch(path, options={}) {
    const controller = new AbortController();
    const timer = setTimeout(()=>controller.abort(),90000);
    try {
      const r = await fetch(endpoint(path),{...options,signal:controller.signal,credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer'});
      const body = await r.json().catch(()=>null);
      if (!r.ok || !body || typeof body !== 'object') { const err=new Error(body?.message || (r.status===429?'Please wait a moment, then try again.':'We could not reach your order. Please try again.')); err.body=body; err.status=r.status; throw err; }
      return body;
    } finally {clearTimeout(timer);}
  }
  function persist(order) {
    // Store only the private recovery credential, never the photos or contact.
    try {
      if (uuid.test(order.order_id)) {
        let kept=null;
        try { kept=JSON.parse(sessionStorage.getItem('anthemsmith_private_'+order.order_id)||'null'); } catch (_) {}
        const shareToken=order.share_token || (kept && kept.share_token) || null;
        const key='anthemsmith_private_'+order.order_id;
        const value=JSON.stringify({order_id:order.order_id,token:order.recovery_token,share_token:shareToken});
        sessionStorage.setItem(key,value);
        return sessionStorage.getItem(key)===value;
      } else {
        const value=JSON.stringify(order);
        localStorage.setItem(storageKey,value);
        return localStorage.getItem(storageKey)===value;
      }
    } catch (_) { return false; }
  }
  function recoveryUrl(order) {
    if (uuid.test(order.order_id)) {
      const url = new URL('backend-song.html',location.href);
      url.hash = new URLSearchParams({order:order.order_id,token:order.recovery_token}).toString();
      return url.href;
    }
    const url = new URL(location.pathname,location.origin);
    url.searchParams.set('order',order.order_id);
    url.hash = new URLSearchParams({access:order.recovery_token}).toString();
    return url.href;
  }
  function validOrder(order) {
    if (!order || typeof order.order_id !== 'string' || typeof order.recovery_token !== 'string') return false;
    return uuid.test(order.order_id) ? /^[A-Za-z0-9_-]{43}$/.test(order.recovery_token)
      : oldOrder.test(order.order_id) && /^[A-Za-z0-9_-]{32,256}$/.test(order.recovery_token);
  }
  function sharePageUrl(order) {
    // The public share page rides the order's SHARE token — the read-only
    // capability the backend issues for exactly this (the ready text builds
    // the same link). The recovery token is owner authority: it never
    // leaves the owner surface, on any share control. No share token, no
    // public link — the controls below simply omit the link actions.
    if (!order.share_token) return '';
    const base = api.href.replace(/\/+$/, '').replace(/\/api$/, '');
    return base + '/song/' + encodeURIComponent(order.share_token);
  }
  function fallbackCopy(text, done) {
    const field=document.createElement('textarea');
    field.value=text; field.style.position='fixed'; field.style.opacity='0';
    document.body.append(field); field.select();
    try { document.execCommand('copy'); done(); } catch (_) { /* leave the link visible in the page */ }
    field.remove();
  }
  function copyShareLink(url, button) {
    const done=() => {
      if (!button) return;
      const original=button.textContent;
      button.textContent='Link copied';
      setTimeout(()=>{button.textContent=original;},2000);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(done,()=>fallbackCopy(url,done));
    } else fallbackCopy(url,done);
  }
  function shareControls(order) {
    const songUrl=sharePageUrl(order);
    const offerUrl='https://anthemsmith.com/?utm_source=listener&utm_medium=referral&utm_campaign=song#builder';
    // A private recovery link may not carry a public share capability. Never
    // substitute owner authority: keep a usable, clearly labeled offer link.
    const url=songUrl || offerUrl;
    const title='My AnthemSmith song';
    const text=songUrl
      ? 'AnthemSmith turned my photo into a full custom song — hear it, then get your own for $5: https://anthemsmith.com'
      : 'Make a custom song from your photos and story for $5 with AnthemSmith.';
    const wrap=document.createElement('div');
    const heading=document.createElement('h3');heading.textContent=songUrl ? 'Share your song' : 'Send your song or invite a friend';
    const shareBtn=document.createElement('button');
    shareBtn.type='button';shareBtn.className='primary';shareBtn.textContent=songUrl ? 'Share…' : 'Share MP3 or $5 offer';
    shareBtn.addEventListener('click',async()=>{
      // Prefer sharing the actual files (the MP3 and the photo) so the song
      // itself travels; fall back to title/text/link where files cannot go.
      try {
        const files=[];
        if (songBlob && songBlobOrderId===order.order_id) {
          files.push(new File([songBlob],'AnthemSmith-song.mp3',{type:'audio/mpeg'}));
        }
        if (songUrl) try {
          const photoResponse=await fetch(songUrl+'/photo',{credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer'});
          if (photoResponse.ok) {
            const photoBlob=await photoResponse.blob();
            if (photoBlob.type.startsWith('image/')) {
              const ext=photoBlob.type==='image/png' ? '.png' : photoBlob.type==='image/webp' ? '.webp' : '.jpg';
              files.push(new File([photoBlob],'AnthemSmith-photo'+ext,{type:photoBlob.type}));
            }
          }
        } catch (_) { /* The shared page still shows the photo; files are a bonus. */ }
        if (files.length && navigator.canShare && navigator.canShare({files})) {
          await navigator.share(url?{files,title,text,url}:{files,title,text});
          return;
        }
      } catch (error) {
        if (error && error.name==='AbortError') return;
      }
      if (navigator.share) {
        if (url) { try { await navigator.share({title,text,url}); } catch (_) { /* dismissed */ } }
      } else if (url) copyShareLink(url,copyBtn);
    });
    const wa=document.createElement('a');
    wa.href='https://wa.me/?text='+encodeURIComponent(text+' '+url);
    wa.target='_blank'; wa.rel='noopener noreferrer';
    wa.className='primary'; wa.textContent=songUrl ? 'WhatsApp' : 'Send $5 offer on WhatsApp';
    const copyBtn=document.createElement('button');
    copyBtn.type='button'; copyBtn.className='primary'; copyBtn.textContent=songUrl ? 'Copy link' : 'Copy $5 offer link';
    copyBtn.addEventListener('click',()=>copyShareLink(url,copyBtn));
    const igNote=document.createElement('p');
    igNote.className='small';
    igNote.textContent=songUrl
      ? 'Share can attach your MP3 and the photo on your public song page. Check the attachments before sending, or download the MP3 to share the audio only.'
      : 'The offer link invites friends to AnthemSmith. To send the song itself, use Share on a device that supports audio files, or download your MP3 above and attach it.';
    const cta=document.createElement('a');
    cta.href=offerUrl; cta.className='primary';
    cta.textContent='Get your own song — $5';
    wrap.append(heading,shareBtn,wa,copyBtn,igNote,cta);
    return wrap;
  }
  function clearPoll() {if(pollTimer) clearTimeout(pollTimer);pollTimer=null;}
  function showOrder(order, heading, message) {
    brief.hidden=false;brief.replaceChildren();
    const h=document.createElement('h2');h.textContent=heading;
    const p=document.createElement('p');p.textContent=message;
    const id=document.createElement('p');id.className='small';id.textContent='Order '+order.order_id;
    const recover=document.createElement('a');recover.href=recoveryUrl(order);recover.textContent='Save this private order link';recover.className='text-button';recover.referrerPolicy='no-referrer';
    brief.append(h,p,id,recover);
    return brief;
  }
  function action(text, handler) {
    const b=document.createElement('button');b.type='button';b.className='primary';b.textContent=text;b.addEventListener('click',handler);brief.append(document.createElement('br'),b);return b;
  }
  function showCheckout(order, checkoutUrl) {
    showOrder(order,'Save your private link before paying.','This browser cannot remember your order. Copy the private order link below and keep it somewhere safe.');
    const link=document.createElement('a');link.href=safeUrl(checkoutUrl,['checkout.stripe.com','buy.stripe.com']);link.textContent='Pay securely — $5';link.className='primary checkout-link';
    // Same-tab checkout avoids relying on sessionStorage shared across windows.
    brief.append(document.createElement('br'),link);
    action('Check payment status',()=>watch(order));
  }
  async function createCheckout(order) {
    if (PAUSED) throw new Error('Checkout is paused. You can check your saved order here.');
    let data;
    try {
      data=await jsonFetch('/orders/'+encodeURIComponent(order.order_id)+'/checkout',{method:'POST',headers:{Authorization:'Bearer '+order.recovery_token,'Idempotency-Key':order.order_id+'-checkout'}});
    } catch (e) {
      if (e && e.body && (e.body.error==='source_unconfirmed' || e.body.error==='source_unclear')) { showSourcePrompt(order, e.body); return; }
      if (e && e.body && (e.body.error==='source_invalid' || e.body.error==='source_check_failed')) { showSourceFix(order, e.body); return; }
      throw e;
    }
    const target=safeUrl(data.checkout_url,['checkout.stripe.com','buy.stripe.com']);
    if (!persist(order)) {
      showCheckout(order,target);
      if (feedback) feedback.textContent='This browser cannot save the order. Save the private link below before paying.';
      brief.scrollIntoView({behavior:'smooth',block:'start'});
      return;
    }
    window.location.assign(target);
  }
  function showSourcePrompt(order, body) {
    const src=body.source||{};
    let message=body.message||'';
    if (body.error==='source_unclear' && src.phrase) message+=' We read: "'+src.phrase+'"';
    showOrder(order,'Your words, checked with you.',message);
    if (src.phrase) action('Use these words',async()=>{
      try {
        await jsonFetch('/orders/'+encodeURIComponent(order.order_id)+'/source/confirm',{method:'POST',headers:{Authorization:'Bearer '+order.recovery_token,'Content-Type':'application/json'},body:JSON.stringify({})});
        if (feedback) feedback.textContent=SOURCE_READY_MESSAGE;
        await createCheckout(order);
      } catch(e) { showOrder(order,'Your request is saved.',e.message); action('Try again',()=>watch(order)); }
    });
    action('Check payment status',()=>watch(order));
    brief.scrollIntoView({behavior:'smooth',block:'start'});
  }
  function showSourceFix(order, body) {
    showOrder(order, 'One more thing \u2014 your own words.', body.message || SOURCE_LINE_MESSAGE);
    const label=document.createElement('label');label.textContent='Add one sentence in your own words';const field=document.createElement('textarea');field.maxLength=12000;label.append(field);brief.append(label);
    const error=document.createElement('p');error.setAttribute('role','status');brief.append(error);
    const b=action('Save and continue to payment',async()=>{
      if(!customerLine(field.value)){error.textContent='That needs to be one full sentence in your own words \u2014 a few more words and you are set.';field.focus();return;}
      b.disabled=true;
      try{
        await jsonFetch('/orders/'+encodeURIComponent(order.order_id)+'/details',{method:'PATCH',headers:{Authorization:'Bearer '+order.recovery_token,'Content-Type':'application/json'},body:JSON.stringify({details:field.value.trim()})});
        if (feedback) feedback.textContent=SOURCE_READY_MESSAGE;
        await createCheckout(order);
      }catch(e){error.textContent=e.message;b.disabled=false;}
    });
    action('Check payment status',()=>watch(order));
    brief.scrollIntoView({behavior:'smooth',block:'start'});
  }
  async function loadPrivateSong(order) {
    const controller=new AbortController();
    const audio=document.createElement('audio'), download=document.createElement('a'), message=document.createElement('p');
    const limit=20*1024*1024;
    let objectUrl, timeout;
    audio.controls=true; audio.preload='auto'; audio.hidden=true;
    download.textContent='Download your song'; download.className='text-button'; download.download='AnthemSmith-song.mp3'; download.hidden=true;
    message.setAttribute('role','status'); message.textContent='Loading your full song…';
    brief.append(message,audio,download);
    clearMedia=() => {
      controller.abort();
      clearTimeout(timeout);
      audio.removeAttribute('src');
      download.removeAttribute('href');
      audio.hidden=true; download.hidden=true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl=null; songBlob=null; songBlobOrderId=null;
    };
    function failed() {
      if (controller.signal.aborted) return;
      clearMedia();
      message.textContent='Your full song could not be loaded. Retry this order or contact @AnthemSmith. Do not pay again.';
      action('Retry loading song',()=>watch(order));
    }
    try {
      timeout=setTimeout(failed,90000);
      const response=await fetch(endpoint('/orders/'+encodeURIComponent(order.order_id)+'/download'),{
        headers:{Authorization:'Bearer '+order.recovery_token},credentials:'omit',cache:'no-store',
        referrerPolicy:'no-referrer',redirect:'error',signal:controller.signal
      });
      if (controller.signal.aborted) return;
      if (response.status!==200 || !/^audio\/(mpeg|mp3)(;|$)/i.test(response.headers.get('Content-Type') || '') ||
          Number(response.headers.get('Content-Length'))>limit || !response.body) throw new Error();
      const reader=response.body.getReader(), parts=[];
      let size=0;
      try {
        for (;;) {
          const {done,value}=await reader.read();
          if (done) break;
          size+=value.byteLength;
          if (size>limit) throw new Error();
          parts.push(value);
        }
      } finally {reader.releaseLock();}
      if (controller.signal.aborted) return;
      if (!size) throw new Error();
      songBlob=new Blob(parts,{type:'audio/mpeg'}); songBlobOrderId=order.order_id;
      objectUrl=URL.createObjectURL(songBlob);
      function fullLength() {
        return Number.isFinite(audio.duration) && audio.duration>=180 && audio.duration<=240;
      }
      audio.addEventListener('loadedmetadata',()=>{if (!fullLength()) failed();});
      audio.addEventListener('error',failed);
      audio.addEventListener('canplay',()=>{
        if (controller.signal.aborted) return;
        if (!fullLength()) {failed();return;}
        clearTimeout(timeout);
        message.textContent='Your full song is ready to play or download.';
        audio.hidden=false;download.href=objectUrl;download.hidden=false;
      });
      message.textContent='Checking your full song…';
      audio.src=objectUrl;
      audio.load();
    } catch (_) {failed();}
  }
  async function watch(order) {
    const version=++watchVersion;
    clearPoll();
    clearMedia();
    try {
      const data=await jsonFetch('/orders/'+encodeURIComponent(order.order_id),{headers:{Authorization:'Bearer '+order.recovery_token}});
      if (version!==watchVersion) return;
      networkFailures=0;
      if(data.order_id!==order.order_id || typeof data.status!=='string') throw new Error('Order lookup mismatch. Please try again.');
      persist(order);
      if(data.status==='awaiting_payment' || data.status==='draft') {
        const heading = cancelledReturn ? 'Checkout was closed. Your request is saved.' : 'Your request is saved.';
        const message = PAUSED ? 'Payment has not been confirmed. Checkout is paused. You can check this order here.'
          : 'Payment has not been confirmed. Check its status before resuming checkout.';
        showOrder(order,heading,message);
        if (!PAUSED) action('Continue to payment',async()=>{try{await createCheckout(order);}catch(e){showOrder(order,'Your request is saved.',e.message);action('Try again',()=>watch(order));}});
        action('Check payment status',()=>watch(order));return;
      }
      if(data.status==='ready' || data.status==='delivered') {
        showOrder(order,'Your song is ready.','Play it here, or save the full song.');
        if (uuid.test(order.order_id)) {
          loadPrivateSong(order);
        } else if(data.audio_url) {
          const url=safeUrl(data.audio_url);const audio=document.createElement('audio');audio.controls=true;audio.preload='none';audio.src=url;
          const link=document.createElement('a');link.href=url;link.textContent='Download your song';link.className='text-button';link.download='AnthemSmith-song.mp3';link.referrerPolicy='no-referrer';brief.append(audio,link);
        } else {const p=document.createElement('p');p.textContent='Your download link is being prepared. Check again in a moment.';brief.append(p);action('Refresh download',()=>watch(order));}
        if (uuid.test(order.order_id)) brief.append(shareControls(order));
        const note=document.createElement('p');note.className='small';
        const receipt=data.notification_receipt?.status || data.notification_status;
        if(receipt==='delivered') note.textContent='Your delivery message was delivered.';
        else if(['accepted','sent','already_sent','submitted'].includes(receipt)) note.textContent='Your delivery message was submitted. Delivery confirmation is pending.';
        else if(['failed','blocked','uncertain'].includes(receipt)) note.textContent='Delivery of your message could not be confirmed. Your song is available here.';
        else note.textContent='Your delivery message is being prepared.';
        brief.append(note);return;
      }
      if(data.status==='needs_input') {
        showOrder(order,'Your song needs one more detail.',data.message || 'Add a caption or an inside joke so the song can tell your story.');
        const label=document.createElement('label');label.textContent='Add a caption, memory or inside joke';const field=document.createElement('textarea');field.maxLength=12000;label.append(field);brief.append(label);
        const error=document.createElement('p');error.setAttribute('role','status');brief.append(error);
        const b=action('Save details',async()=>{
          if(!field.value.trim()){error.textContent='Add a little detail before continuing.';field.focus();return;}
          b.disabled=true;
          try{await jsonFetch('/orders/'+encodeURIComponent(order.order_id)+'/details',{method:'PATCH',headers:{Authorization:'Bearer '+order.recovery_token,'Content-Type':'application/json'},body:JSON.stringify({details:field.value.trim()})});await watch(order);}catch(e){error.textContent=e.message;b.disabled=false;}
        });return;
      }
      const held={
        blocked_spec:'We need to review the song plan before continuing.',
        blocked_profile:'We need to review the details used to build your song.',
        needs_reference:'We need help matching your reference track. Include the artist and song title when you contact us.',
        needs_sources:'We need more of your story. Contact us to confirm which photos or captions to add.',
        needs_vision:'We could not finish reviewing your photos.',
        notification_uncertain:'We are checking whether your delivery message reached you.'
      };
      if(Object.hasOwn(held,data.status) || ['failed','payment_failed','cancelled','canceled','cancel','refunded'].includes(data.status)) {
        const instructions='Contact @AnthemSmith with this order ID. You do not need to pay again.';
        const message=Object.hasOwn(held,data.status) ? held[data.status] : (data.message || '');
        showOrder(order,data.status==='refunded'?'Your payment was refunded.':'Your order needs attention.',[message,instructions].filter(Boolean).join(' '));
        const support=document.createElement('a');support.href='https://www.instagram.com/anthemsmith/';support.textContent='Contact @AnthemSmith';support.target='_blank';support.rel='noopener noreferrer';brief.append(document.createElement('br'),support);return;
      }
      const labels={
        paid:['Payment confirmed.','Your order is saved. We will send your song when it is ready.'],
        queued:['Your song is in the queue.','You can close this page. Use your private link to check back.'],
        running:['Your song is in progress.','Use your private link to check back.'],
        processing:['Reading your story.','We are finding the details that make the song yours.'],
        ingesting:['Reading your story.','We are reviewing the material you shared.'],
        measuring_reference:['Checking your reference track.','We are working out the musical details for your song.'],
        vibe_reading:['Reading your story.','We are working on the style of your song.'],
        spec:['Planning your song.','We are bringing together your story and musical preferences.'],
        generating:['Making your song.','You can close this page. We will send a link when it is ready.'],
        qc:['Checking your song.','We are checking the finished recording.']
      };
      if(!Object.hasOwn(labels,data.status))throw new Error('We could not confirm the latest order status. Your private link will still work.');
      showOrder(order,...labels[data.status]);
      pollTimer=setTimeout(()=>watch(order),5000);
    }catch(e){
      if (version!==watchVersion) return;
      networkFailures++;
      showOrder(order,'Your order link is saved.',e.name==='AbortError'?'The connection timed out. Check again in a moment.':e.message);
      action('Check again',()=>watch(order));
      if(networkFailures<4)pollTimer=setTimeout(()=>watch(order),Math.min(30000,5000*networkFailures));
    }
  }

  if (form) window.submitInstant=async function() {
    if(PAUSED){feedback.textContent=PAUSE_MESSAGE;button.disabled=true;return;}
    if(busy)return;
    let draft=null;
    updateSoundFields();
    if(!form.reportValidity())return;
    busy=true;button.disabled=true;button.textContent='Creating your checkout\u2026';feedback.textContent='Saving your story\u2026';
    try{
      const {request,files}=collect();
      // A content fingerprint preserves idempotency on a network retry, including
      // files with identical names but different bytes. Changed input gets a new key.
      const hashes=[];
      for(const f of files){
        const entry=intakeSnapshots.get(f);
        if(!entry) throw new Error(SNAPSHOT_REPICK_MESSAGE);
        await entry.done;
        if(entry.error || !entry.blob || !entry.hash) throw new Error(SNAPSHOT_REPICK_MESSAGE);
        hashes.push(entry.hash);
      }
      const fingerprint=JSON.stringify([request,hashes]);
      if(!pending || pending.fingerprint!==fingerprint)pending={fingerprint,key:crypto.randomUUID()};
      const payload=new FormData();payload.append('request',JSON.stringify(request));files.forEach(f=>payload.append('files',intakeSnapshots.get(f).blob,f.name));
      const data=await jsonFetch('/orders',{method:'POST',headers:{'Idempotency-Key':pending.key},body:payload});
      const order={order_id:data.order_id,recovery_token:data.recovery_token,share_token:data.share_token};
      if(!validOrder(order))throw new Error('We could not save your recovery link. Please try again before paying.');
      draft=order;
      persist(order);feedback.textContent='';
      feedback.textContent=SOURCE_CHECKING_MESSAGE;
      if(data.status==='awaiting_payment' || data.status==='draft') await createCheckout(order);
      else await watch(order);
      brief.scrollIntoView({behavior:'smooth',block:'start'});
    }catch(e){
      if (draft) {
        feedback.textContent=e.message;
        showOrder(draft,'Your request is saved.','Save the private link below. Check payment status before retrying checkout.');
        action('Check payment status',()=>watch(draft));
        brief.scrollIntoView({behavior:'smooth',block:'start'});
      } else {
        feedback.textContent=e.name==='AbortError'?'Saving timed out. Try again; the same request will not be duplicated.':e.message;
      }
    }
    finally{busy=false;button.disabled=false;button.textContent='Continue to secure payment \u2014 $5';}
  };
  function restore() {
    const search=new URLSearchParams(location.search),hash=new URLSearchParams(location.hash.slice(1));
    if (window.restoreLegacyOrder?.(search, hash, brief, () => {
      try { return validOrder(JSON.parse(localStorage.getItem(storageKey))); }
      catch { return false; }
    })) return;
    let order=null;
    const id=search.get('order');
    const querySecret=search.has('token') || search.has('access');
    const addressed=search.has('order') || search.has('paid') || search.has('cancelled') || querySecret;
    const hasFragment=Boolean(location.hash);
    if (!querySecret && search.getAll('order').length<=1) {
      if (hasFragment) {
        if (!id && hash.size===2 && hash.has('order') && hash.has('token') && uuid.test(hash.get('order'))) {
          order={order_id:hash.get('order'),recovery_token:hash.get('token')};
        } else if (id && hash.size===1 && hash.has('access')) {
          order={order_id:id,recovery_token:hash.get('access')};
        }
        if (!validOrder(order)) order=null;
      } else if (uuid.test(id || '')) {
        try {
          const saved=JSON.parse(sessionStorage.getItem('anthemsmith_private_'+id));
          if (saved?.order_id===id) order={order_id:id,recovery_token:saved.token,share_token:saved.share_token};
        } catch (_) {}
      } else if (oldOrder.test(id || '') || (!addressed && form)) {
        try {
          const saved=JSON.parse(localStorage.getItem(storageKey));
          if (oldOrder.test(saved?.order_id || '') && (!id || saved.order_id===id)) order=saved;
        } catch (_) {}
      }
    }
    // Scrub even invalid capabilities. An ID-only return can only use its own saved credential.
    if (querySecret || (hasFragment && (!form || addressed || hash.has('order') || hash.has('token') || hash.has('access')))) {
      const cleanId=validOrder(order) ? order.order_id : id;
      const clean=new URLSearchParams();
      if (uuid.test(cleanId || '') || oldOrder.test(cleanId || '')) clean.set('order',cleanId);
      if (cancelledReturn && clean.has('order')) clean.set('cancelled','1');
      history.replaceState(null,'',location.pathname+(clean.size?'?'+clean:''));
    }
    if (validOrder(order)) watch(order);
    else if (!form || addressed || hash.has('order') || hash.has('token') || hash.has('access')) {
      brief.hidden=false;
      brief.textContent='An order ID alone cannot open your song. Open the complete private order link you saved or received, or return to the original checkout tab. You do not need to pay again. ';
      const support=document.createElement('a');
      support.href='mailto:cozyafllc@gmail.com';
      support.textContent='Email AnthemSmith with your order ID for help.';
      brief.append(support);
    }
  }
  restore();
  window.addEventListener('pagehide',()=>{watchVersion++;clearPoll();clearMedia();});
  window.addEventListener('pageshow',event=>{if(event.persisted) restore();});
})();
