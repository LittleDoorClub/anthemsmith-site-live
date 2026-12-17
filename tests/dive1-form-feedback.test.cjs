// Dive-1 form feedback fixtures. All requests intercepted; no payment or send occurs.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {webcrypto}=require('node:crypto');
const {JSDOM,VirtualConsole}=require(process.env.JSDOM_PATH || 'jsdom');
const root=process.env.ANTHEMSMITH_SOURCE_ROOT || path.resolve(__dirname,'..');
const tick=()=>new Promise(r=>setImmediate(r));
const GABE_LINK='https://open.spotify.com/track/0BzwCFIMu96c4biXhwQxiV?si=X4z8od0nTjyJeq8t0Uh-pg&utm_source=copy-link&sci=spotify%3Acard-config%3A20EriETEdU8BgSS1Mb2xkq';

async function environment(t){
  const dom=new JSDOM(fs.readFileSync(path.join(root,'index.html'),'utf8'),{url:'https://anthemsmith.com/',runScripts:'outside-only',virtualConsole:new VirtualConsole()});
  t.after(()=>dom.window.close());
  const w=dom.window;
  w.HTMLElement.prototype.scrollIntoView=function(){};
  w.HTMLDialogElement.prototype.close=function(){};w.HTMLDialogElement.prototype.showModal=function(){};
  w.HTMLMediaElement.prototype.load=function(){};
  w.URL.createObjectURL=()=>'blob:offline-fixture';w.URL.revokeObjectURL=()=>{};
  Object.defineProperty(w,'crypto',{value:webcrypto});
  w.fetch=async()=>Response.json({error:'offline fixture'},{status:404});
  for(const file of ['app.js','order-config.js','order-legacy-recovery.js','order-client.js'])w.eval(fs.readFileSync(path.join(root,file),'utf8'));
  await tick();await tick();
  return w;
}
function pickPhoto(w){
  const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGMUCRBhIAUwkaR6VMOohiGlAQCirwCYc/brhgAAAABJRU5ErkJggg==','base64');
  const file=new w.File([bytes],'grid.png',{type:'image/png'});file.arrayBuffer=async()=>Uint8Array.from(bytes).buffer;
  const input=w.document.getElementById('photoUpload');
  Object.defineProperty(input,'files',{value:[file],configurable:true});
  input.dispatchEvent(new w.Event('change',{bubbles:true}));
}

test('spotify share link (the exact share-sheet paste) confirms loudly',async t=>{
  const w=await environment(t);
  const field=w.document.getElementById('referenceUrl');
  field.value=GABE_LINK;
  field.dispatchEvent(new w.Event('input',{bubbles:true}));
  const st=w.document.getElementById('referenceStatus');
  assert.match(st.textContent,/Got it/);
  assert.equal(st.className,'field-status good');
  assert.equal(field.validationMessage,'');
  assert.equal(w.document.getElementById('songForm').elements.genre.required,false);
});

test('a non-music link fails loudly at the field, not silently',async t=>{
  const w=await environment(t);
  const field=w.document.getElementById('referenceUrl');
  field.value='https://www.instagram.com/p/ABC123/';
  field.dispatchEvent(new w.Event('input',{bubbles:true}));
  const st=w.document.getElementById('referenceStatus');
  assert.match(st.textContent,/YouTube video link or a Spotify track link/);
  assert.equal(st.className,'field-status bad');
});

test('photo status: silent at load, success state after a pick',async t=>{
  const w=await environment(t);
  const status=w.document.getElementById('photoCount');
  assert.equal(status.textContent,'');
  pickPhoto(w);await tick();
  assert.match(status.textContent,/1 photo ready/);
  assert.equal(status.classList.contains('good'),true);
  assert.equal(w.document.querySelector('.upload-required').classList.contains('satisfied'),true);
});

test('phone status formats a 10-digit number and confirms it',async t=>{
  const w=await environment(t);
  const phone=w.document.getElementById('deliveryPhone');
  phone.value='8635214984';
  phone.dispatchEvent(new w.Event('input',{bubbles:true}));
  const st=w.document.getElementById('phoneStatus');
  assert.match(st.textContent,/\(863\) 521-4984/);
  assert.equal(st.className,'field-status good');
});

test('form hint names the first missing piece, then reads ready when complete',async t=>{
  const w=await environment(t);
  const hint=w.document.getElementById('formHint');
  assert.match(hint.textContent,/Still needed: a photo or grid screenshot/);
  pickPhoto(w);
  const f=w.document.getElementById('songForm');
  f.querySelector('[name=voice][value=Male]').checked=true;
  f.elements.namedItem('genre').value='Pop';
  w.document.getElementById('deliveryPhone').value='8635214984';
  w.document.getElementById('consent_rights').checked=true;
  f.dispatchEvent(new w.Event('input',{bubbles:true}));
  assert.match(hint.textContent,/Everything’s in/);
  assert.equal(hint.className,'form-hint ready');
});
