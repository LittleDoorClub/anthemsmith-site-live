// Regression fixtures only. All requests are intercepted; no payment or send occurs.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {webcrypto,randomBytes}=require('node:crypto');
const {JSDOM,VirtualConsole}=require(process.env.JSDOM_PATH || 'jsdom');
const root=process.env.ANTHEMSMITH_SOURCE_ROOT || path.resolve(__dirname,'..');
const oid='00000000-0000-4000-8000-000000000001';
const recovery=randomBytes(32).toString('base64url');
const share=randomBytes(32).toString('base64url');
const offer='https://anthemsmith.com/?utm_source=listener&utm_medium=referral&utm_campaign=song#builder';
const song='https://backend-production-0f3d.up.railway.app/song/'+share;
const tick=()=>new Promise(r=>setImmediate(r));

async function environment(t,{form=false,stored=false,storageDenied=false,checkoutFails=false}={}) {
  const fragment='#order='+oid+'&token='+recovery;
  const url='https://anthemsmith.com/'+(form?'':'backend-song.html'+(stored?'?order='+oid:fragment));
  const virtualConsole=new VirtualConsole(),redirects=[];
  virtualConsole.on('jsdomError',e=>{if(/navigation/i.test(e.message))redirects.push(e.message);});
  const dom=new JSDOM(fs.readFileSync(path.join(root,form?'index.html':'backend-song.html'),'utf8'),{url,runScripts:'outside-only',virtualConsole});
  t.after(()=>dom.window.close());
  const w=dom.window,calls=[],shares=[],copies=[],timers=new Map();let seq=0;
  w.setTimeout=(fn,delay)=>{timers.set(++seq,{fn,delay});return seq};w.clearTimeout=id=>timers.delete(id);
  w.HTMLElement.prototype.scrollIntoView=function(){};
  w.HTMLDialogElement.prototype.close=function(){};w.HTMLDialogElement.prototype.showModal=function(){};
  w.HTMLMediaElement.prototype.load=function(){};
  w.URL.createObjectURL=()=> 'blob:offline-fixture';w.URL.revokeObjectURL=()=>{};
  Object.defineProperty(w,'crypto',{value:webcrypto});
  Object.defineProperty(w.navigator,'share',{value:async payload=>shares.push(payload)});
  Object.defineProperty(w.navigator,'clipboard',{value:{writeText:async value=>copies.push(value)}});
  if(stored)w.sessionStorage.setItem('anthemsmith_private_'+oid,JSON.stringify({order_id:oid,token:recovery,share_token:share}));
  if(storageDenied)w.Storage.prototype.setItem=function(){throw new Error('fixture storage denied')};
  w.fetch=async(url,init={})=>{
    const route=new URL(url).pathname;calls.push({route,method:init.method||'GET',idempotency_key:init.headers?.['Idempotency-Key']});
    if(route==='/api/orders'&&init.method==='POST')return Response.json({order_id:oid,recovery_token:recovery,share_token:share,status:'draft'});
    if(route.endsWith('/checkout')){
      if(checkoutFails)throw new Error('fixture checkout unavailable');
      return Response.json({checkout_url:'https://checkout.stripe.com/c/pay/offline-fixture'});
    }
    if(route.endsWith('/download')||route.endsWith('/photo'))return Response.json({error:'fixture has no media'},{status:404});
    return Response.json({order_id:oid,status:'ready',notification_status:'delivered'});
  };
  for(const file of form?['app.js','order-config.js','order-legacy-recovery.js']:['order-config.js'])w.eval(fs.readFileSync(path.join(root,file),'utf8'));
  w.eval(fs.readFileSync(path.join(root,'order-client.js'),'utf8'));
  await tick();await tick();
  const fill=()=>{
    const f=w.document.getElementById('songForm');
    f.querySelector('[name=voice][value=Female]').checked=true;
    f.elements.namedItem('genre').value='Pop';
    f.elements.namedItem('laneDetails2').value='Fixture line in the customers own words for the source gate.';
    const email=f.querySelector('[name=delivery][value=email]');email.checked=true;email.dispatchEvent(new w.Event('change'));
    f.elements.namedItem('email').value='fixture@example.invalid';
    w.document.getElementById('consent_rights').checked=true;
    const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGMUCRBhIAUwkaR6VMOohiGlAQCirwCYc/brhgAAAABJRU5ErkJggg==','base64');
    const file=new w.File([bytes],'fixture.png',{type:'image/png'});file.arrayBuffer=async()=>Uint8Array.from(bytes).buffer;
    const input=w.document.getElementById('photoUpload');Object.defineProperty(input,'files',{value:[file]});input.dispatchEvent(new w.Event('change',{bubbles:true}));
  };
  const button=label=>[...w.document.querySelectorAll('#brief button')].find(x=>x.textContent===label);
  return {w,calls,shares,copies,redirects,fill,button};
}

test('fresh private-link recovery offers functional public referrals without owner authority',async t=>{
  const e=await environment(t);
  assert(e.button('Copy $5 offer link'));
  e.button('Copy $5 offer link').click();await tick();
  assert.deepEqual(e.copies,[offer]);
  e.button('Share MP3 or $5 offer').click();await tick();await tick();
  assert.equal(e.shares.length,1);
  assert.equal(e.shares[0].url,offer);
  const whatsapp=e.w.document.querySelector('#brief a[href^="https://wa.me/"]');
  assert.match(whatsapp.textContent,/offer/);
  const outward=JSON.stringify([e.copies,e.shares,whatsapp.href]);
  assert(!outward.includes(recovery));assert(!outward.includes(oid));
  assert(e.calls.every(x=>x.method==='GET'));
  assert(!e.calls.some(x=>x.route.includes('/photo')));
});

test('denied browser storage shows private recovery before an explicit payment link',async t=>{
  const e=await environment(t,{form:true,storageDenied:true});e.fill();await e.w.submitInstant();
  const brief=e.w.document.getElementById('brief');
  assert.equal(brief.hidden,false);
  const recover=brief.querySelector('a[href*="backend-song.html#order="]');assert(recover);
  assert(recover.href.includes(recovery));
  assert.match(brief.textContent,/Save your private link before paying/);
  assert.equal(brief.querySelector('.checkout-link').href,'https://checkout.stripe.com/c/pay/offline-fixture');
  assert.equal(e.redirects.length,0);
  assert.equal(e.calls.filter(x=>x.route==='/api/orders').length,1);
});

test('checkout failure after draft creation preserves a visible private recovery path',async t=>{
  const e=await environment(t,{form:true,checkoutFails:true});e.fill();await e.w.submitInstant();
  const brief=e.w.document.getElementById('brief');
  assert.equal(brief.hidden,false);assert(brief.querySelector('a[href*="backend-song.html#order="]'));
  assert(e.button('Check payment status'));
  assert.equal(brief.querySelector('.checkout-link'),null);
  assert.equal(e.calls.filter(x=>x.route==='/api/orders').length,1);
  assert.equal(e.redirects.length,0);
});

test('storage denial plus checkout failure still preserves the same saved draft',async t=>{
  const e=await environment(t,{form:true,storageDenied:true,checkoutFails:true});e.fill();await e.w.submitInstant();
  const brief=e.w.document.getElementById('brief');
  assert.equal(brief.hidden,false);
  const recover=brief.querySelector('a[href*="backend-song.html#order="]');assert(recover);
  assert(recover.href.includes(oid));assert(recover.href.includes(recovery));
  assert(e.button('Check payment status'));assert.equal(brief.querySelector('.checkout-link'),null);
  assert.equal(e.calls.filter(x=>x.route==='/api/orders').length,1);
});

test('an existing valid share capability keeps the song-page sharing behavior',async t=>{
  const e=await environment(t,{stored:true});
  assert.match(e.w.document.getElementById('brief').textContent,/Share can attach your MP3 and the photo on your public song page/);
  e.button('Copy link').click();await tick();assert.deepEqual(e.copies,[song]);
  e.button('Share…').click();await tick();await tick();
  assert.equal(e.shares.length,1);assert.equal(e.shares[0].url,song);
  const whatsapp=e.w.document.querySelector('#brief a[href^="https://wa.me/"]');
  assert(new URL(whatsapp.href).searchParams.get('text').includes(song));
  assert(!JSON.stringify([e.copies,e.shares,whatsapp.href]).includes(recovery));
  assert(e.calls.every(x=>x.method==='GET'));
});

test('a normal fresh order retains one checkout redirect and its idempotency key',async t=>{
  const e=await environment(t,{form:true});e.fill();await e.w.submitInstant();
  const orders=e.calls.filter(x=>x.route==='/api/orders');
  const checkouts=e.calls.filter(x=>x.route.endsWith('/checkout'));
  assert.equal(orders.length,1);assert.equal(checkouts.length,1);
  assert.equal(checkouts[0].idempotency_key,oid+'-checkout');
  assert.equal(e.redirects.length,1);
  const saved=JSON.parse(e.w.sessionStorage.getItem('anthemsmith_private_'+oid));
  assert.equal(saved.order_id,oid);assert.equal(saved.token,recovery);assert.equal(saved.share_token,share);
});
