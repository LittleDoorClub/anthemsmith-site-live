const stories=[{name:'My Story',tag:'A LIFE WORTH SINGING',title:'Every chapter counts.',desc:'Your roots, your comeback, your next great chapter.',image:0,moods:['Life journey','Hometown roots','Comeback','Celebration','Surprise me'],caption:'Sample caption: “First studio. Same dream I had at sixteen.”',lyric:'Sixteen-year-old dreams in a room of my own, / Every color on these walls says I made it home.'},{name:'Funny',tag:'A LITTLE LOVE. A LITTLE ROAST.',title:'The legend lives on.',desc:'That one friend. That one story. That unforgettable chorus.',image:1,moods:['Playful roast','Inside jokes','Birthday chaos','Surprise me'],caption:'Sample caption: “The cake collapsed. Our confidence did not.”',lyric:'You called it a masterpiece, we called the floor, / Best worst birthday we keep coming back for.'},{name:'Couples',tag:'YOUR VERY OWN LOVE SONG',title:'Our kind of forever.',desc:'From the first hello to the kitchen slow dance.',image:2,moods:['In love','Crush','Missing you','Breakup','Anniversary','Surprise me'],caption:'Sample caption: “No reservations. Just our kitchen and this song.”',lyric:'Two washes, extra noodles, one sock gone astray, / I’d choose you in this laundromat on any given day.'},{name:'Friendship',tag:'FOR YOUR FAVORITE PEOPLE',title:'Wrong turn. Right people.',desc:'The road trips, the laughter, the partners in crime.',image:3,moods:['Best friends','Partners in crime','Funny','Flirty','Falling out','Surprise me'],caption:'Sample caption: “Missed the exit. Found our favorite day.”',lyric:'We lost the map but found our way, / You’re the people I would choose on any day.'}];
const rawStories=[
{title:'Still here. Still building.',tag:'MY STORY / THE UNEDITED VERSION',desc:'The late shifts, second chances, and things you built yourself.',caption:'Fictional caption: “45. First shop with my name on the door.”',comment:'Fictional comment: “Still wearing the boots from your first job.”',lyric:'Same old boots on a brand-new floor, / Forty-five years brought me to this door.'},
{title:'He said he’d help.',tag:'FUNNY / A REGULAR SATURDAY',desc:'Ten minutes into gardening. He’s supervising.',caption:'Fictional caption: “He said he’d help.”',comment:'Fictional comment: “Hasn’t moved a single plant.”',lyric:'You came to move the garden, took the wheelbarrow seat, / Now I’m doing all the digging while you put up your feet.'},
{title:'Spin cycle soulmates.',tag:'COUPLES / LOVE, WITH EXTRA NOODLES',desc:'No grand gestures. Just you, me, and dryer number three.',caption:'Fictional caption: “Date night. Two washes and extra noodles.”',comment:'Fictional comment: “You still owe me the last dumpling.”',lyric:'Two washes, extra noodles, one sock gone astray, / I’d choose you in this laundromat on any given day.'},
{title:'He knows the regulars.',tag:'FRIENDSHIP / EVERYONE’S FAVORITE',desc:'We came to see our friends. They came to see the dog.',caption:'Fictional caption: “Pretty sure we’re just his ride home.”',comment:'Fictional comment: “He gets greeted before we do.”',lyric:'They shout your name before they ask for mine, / Green bandana, pink tongue, stealing all the limelight.'}
];

stories.forEach((s,i)=>Object.assign(s,rawStories[i]));
// Published demo selections. Keep reference masters unchanged.
const samples=[{genre:'Boom-bap Hip-hop',voice:'Female',src:'assets/audio/mystory-hook-30.mp3'},{genre:'Pop-punk',voice:'Male',src:'assets/audio/funny-hook-30.mp3'},{genre:'Art-pop / dream synth',voice:'Female',src:'assets/audio/couples-hook-30.mp3'},{genre:'Hip-hop',voice:'Male',src:'assets/audio/friendship-hook-30.mp3'}];
function sample(i){const x=samples[i];return `<div class="song-sample"><span class="sample-label">${x.genre} · ${x.voice} vocals</span><p class="sample-lyric">${stories[i].lyric.replace(' / ','<br>')}</p>${x.src?`<audio controls preload="metadata" aria-label="30-second ${stories[i].name} song sample" src="${x.src}"></audio>`:`<button class="sample-pending" disabled aria-label="30-second sample not recorded yet">▶ &nbsp; 30-second sample · Coming soon</button>`}</div>`}
let current=0,activeStory=1;
const $=s=>document.querySelector(s);
const builder=$('#builder');
function photo(i){return `<div role="img" aria-label="${['Fictional woman in her workshop','Fictional casually dressed adult couple joking with a wheelbarrow in their backyard','Fictional couple sharing noodles at a laundromat','Two friends at a bar with their black dog, who wears a green bandana'][i]}" class="photo q${i}"></div>`}
const mayaPosts=[
{img:'assets/ig/post1.jpg',url:'https://www.instagram.com/p/Dgp0SwUjgW8/',alt:'The Fat Raven — a round black raven sculpture with a glossy beak'},
{img:'assets/ig/post2.jpg',url:'https://www.instagram.com/p/DgoF5OyD7T0/',alt:'A framed Graboid creature head mounted on red velvet'},
{img:'assets/ig/post3.jpg',url:'https://www.instagram.com/p/DglhrwnDrS7/',alt:'Pyramid Head, knife and anatomical heart magnets on a fridge door'},
{img:'assets/ig/post4.jpg',url:'https://www.instagram.com/p/DgjIxnKjHMr/',alt:'Maya in her studio, in front of the wall of her own work'},
{img:'assets/ig/post5.jpg',url:'https://www.instagram.com/p/DgSoloPjvl9/',alt:'Maya hand-finishing a gold spine lamp at her workbench'},
{img:'assets/ig/post6.jpg',url:'https://www.instagram.com/p/DgQ8e0tD4WH/',alt:'A red anatomical heart in an ornate gold frame'}
];
const mayaDemo={title:'Inside My Head',genre:'Gothic pop · Dark cabaret',voice:'Female',src:'assets/audio/maya-full.mp3',lyric:'I’m making the inside of my head visible, / Bones and roses and lamplight, visible — / Come into the dark, watch it glow.'};
function mayaPlayer(){return `<div class="maya-player"><span class="eyebrow">HEAR A FULL ANTHEMSMITH SONG</span><h3>${mayaDemo.title}</h3><p class="small">${mayaDemo.genre} · ${mayaDemo.voice} vocals · 3:27</p><blockquote>${mayaDemo.lyric.replaceAll(' / ','<br>')}</blockquote>${mayaDemo.src?`<audio controls preload="metadata" src="${mayaDemo.src}" aria-label="Full AnthemSmith demo song"></audio>`:'<button class="sample-pending" disabled>▶ &nbsp; 30-second song demo · Recording pending</button>'}</div>`}
function onePlayerLaw(){document.addEventListener('play',e=>{if(e.target.tagName==='AUDIO')document.querySelectorAll('audio').forEach(a=>{if(a!==e.target)a.pause()})},true)};function render(){document.body.dataset.design='0';
$('#site').innerHTML=`<nav><a class="brand" href="#" aria-label="AnthemSmith home"><span class="brand-icon"><img src="assets/anthemsmith-mark.webp" alt=""></span><span class="brand-name">🎶 AnthemSmith🎵🔨</span></a><div class="nav-links"><a href="#stories">The stories</a><a href="#how">How it works</a><button class="nav-button" data-create="0" data-paused-label="Song form">Make a song</button></div></nav>
<section class="hero narrative-hero"><div class="copy"><span class="eyebrow">ANTHEMSMITH · YOUR VIBE, FORGED INTO A SONG</span><h1>A picture is worth<br>a thousand words.<br><em>Your Instagram<br>is worth a song.</em></h1><p class="intro">A personal song made from the stories between your posts.</p><p class="small" data-pause-notice><strong>New orders are paused.</strong> Already paid? <a href="./backend-song.html">Get help with your order.</a></p><button class="primary" data-create="0" data-paused-label="View the $5 song form">Start my song — $5</button><a class="explore" href="#stories">Find your kind of story ↓</a><p class="small">One original song. 3–4 minutes. All you.</p></div><section class="maya-profile" aria-label="Maya the Maker on Instagram — her real profile"><header class="ig-head"><span class="ig-ring"><img class="ig-avatar" src="assets/ig/avatar.jpg" alt="Maya the Maker"></span><div class="ig-head-main"><div class="ig-name-row"><a class="ig-username" href="https://www.instagram.com/maya.mayhem.maker" target="_blank" rel="noopener">maya.mayhem.maker</a><a class="ig-follow" href="https://www.instagram.com/maya.mayhem.maker" target="_blank" rel="noopener">Follow</a></div><div class="ig-counts"><span><b>115</b> posts</span><span><b>2,085</b> followers</span><span><b>501</b> following</span></div></div></header><div class="ig-bio"><b>Maya the Maker 🫀</b><p>Making the inside of my head visible. Bones. Roses. Lamps… and weird shit 🫀☠️</p><p class="profile-disclosure">The maker behind AnthemSmith — her real grid. Tap any post to open it on Instagram.</p></div><div class="ig-tabs"><span class="ig-tab ig-tab-active"><svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M2 2h9v9H2zM13 2h9v9h-9zM2 13h9v9H2zM13 13h9v9h-9z"/></svg>POSTS</span></div><div class="maya-grid">${mayaPosts.map(p=>`<article class="maya-post"><a href="${p.url}" target="_blank" rel="noopener" aria-label="Open this post on Instagram"><img class="maya-photo" src="${p.img}" alt="${p.alt}" loading="lazy"></a></article>`).join('')}</div>${mayaPlayer()}</section></section>

<section class="how-compact" id="how"><span class="eyebrow">HOW IT WORKS</span><h2>Three steps. That’s it.</h2><ol class="how-steps"><li><b>1 · Add photos</b> — yours, or a screenshot of your grid.</li><li><b>2 · Paste the captions</b> — the joke only you know. Optional, but it’s the good stuff.</li><li><b>3 · Get your song</b> — a private link by text or email. Tap to play or download.</li></ol><p class="small">You hand us the moments — we never log into your account, and nothing needs unlocking.</p></section><div id="soundSlot"></div><section class="story-intro" id="stories"><span class="eyebrow">EVERYONE HAS ONE.</span><h2>What’s your anthem?</h2><p>A love letter. A little roast. A whole life in a chorus.</p></section>
<section class="story-grid" aria-label="Four kinds of songs">${stories.map((s,i)=>`<article class="story-card"><button class="photo-button" data-demo="${i}" aria-label="Explore ${s.name}">${photo(i)}</button><div class="story-body"><span class="eyebrow">0${i+1} / ${s.name}</span><h3>${s.title}</h3><p>${s.desc}</p>${sample(i)}<button class="text-button story-cta" data-create="${i}">${['Tell my story','Roast my friend','Make our love song','Make our anthem'][i]} ↗</button></div></article>`).join('')}</section><p class="example-note">Fictional stories and sample lyrics — hear the real demos in each player.</p><section class="private-story"><div><span class="eyebrow">PRIVATE ACCOUNT?</span><h2>You’re in too.</h2><p>Photos or a grid screenshot are all we need. Questions? Message @AnthemSmith.</p></div><a class="instagram-button" href="https://www.instagram.com/anthemsmith/" target="_blank" rel="noopener">Find @AnthemSmith ↗</a></section>
<section class="closing"><span class="eyebrow">FOR YOU. FOR THEM. FOR THE GROUP CHAT.</span><h2>The soundtrack to your story.</h2><button class="primary" data-create="0" data-paused-label="View the $5 song form">Start my song — $5</button></section><footer><a class="brand" href="#"><span class="brand-icon"><img src="assets/anthemsmith-mark.webp" alt=""></span><span class="brand-name">🎶 AnthemSmith🎵🔨</span></a><a class="footer-ig" href="https://www.instagram.com/anthemsmith/" target="_blank" rel="noopener">instagram.com/anthemsmith</a><span>Choose text or email for order updates and your song. Songs are AI-generated from a custom brief and lyrics. <a href="terms.html">Terms</a> · <a href="privacy.html">Privacy</a></span></footer>`;$('#soundSlot').replaceWith(builder)}
function moods(){const s=stories.find(s=>s.name===$('#categorySelect').value);$('#moodSelect').innerHTML=s.moods.map(x=>`<option>${x}</option>`).join('')}
function openBuilder(i){$('#demo').close();if(window.ANTHEMSMITH_ORDERING_PAUSED===false)$('#songForm').hidden=false;$('#brief').hidden=true;$('#categorySelect').value=stories[i].name;moods();builder.scrollIntoView({behavior:'smooth',block:'start'})}
document.addEventListener('click',e=>{let b=e.target.closest('[data-create]');if(b){openBuilder(+b.dataset.create);return}b=e.target.closest('[data-demo]');if(b){activeStory=+b.dataset.demo;const s=stories[activeStory];$('#demoTitle').textContent=s.title;$('#demoPhoto').className='photo q'+s.image;$('#demoCaption').textContent=s.caption;$('#demoSample').innerHTML=sample(+b.dataset.demo);$('#demo').showModal()}if(e.target.closest('.close'))e.target.closest('dialog').close()});
$('#demoCreate').onclick=()=>openBuilder(activeStory);$('#categorySelect').onchange=moods;
render();onePlayerLaw();moods();

$('#addProfile').onclick=()=>{const open=$('#secondProfile').hidden;$('#secondProfile').hidden=!open;$('#instagram2').disabled=!open;$('#addProfile').textContent=open?'− Remove second Instagram':'+ Add a second Instagram';if(open)$('#instagram2').focus()};
for(const selector of ['#instagram1','#instagram2']){$(selector).addEventListener('input',e=>{const f=e.target;f.setCustomValidity('');if(!f.value.trim())return;try{const u=new URL(f.value);if(u.protocol!=='https:'||!['instagram.com','www.instagram.com'].includes(u.hostname.toLowerCase())||u.pathname==='/'||/^\/(p|reel|reels|stories)\//.test(u.pathname))f.setCustomValidity('Paste an Instagram profile URL, not a post link.')}catch{f.setCustomValidity('Paste a complete Instagram profile URL.')}})}

const intakeFiles={photos:[]};
const fileConfig={photos:{input:'photoUpload',status:'photoCount',preview:'photoPreviews',limit:10}};
const fileUrls={photos:[]};
function activeLane(){return document.querySelector('[name="intake_lane"]:checked').value}
function pickLane(){} // one intake door now (photos); the three-lane switch is retired
function showFiles(kind){
 const c=fileConfig[kind],container=document.getElementById(c.preview);
 fileUrls[kind].forEach(URL.revokeObjectURL);fileUrls[kind]=[];container.replaceChildren();
 intakeFiles[kind].forEach((file,index)=>{
  const figure=document.createElement('figure');figure.className='file-preview';
  const img=document.createElement('img');const url=URL.createObjectURL(file);fileUrls[kind].push(url);img.src=url;img.alt='Selected photo '+(index+1);
  const cap=document.createElement('figcaption');cap.textContent=file.name;
  const remove=document.createElement('button');remove.type='button';remove.textContent='Remove';remove.setAttribute('aria-label','Remove '+file.name);
  remove.onclick=()=>{intakeFiles[kind].splice(index,1);document.getElementById(c.input).value='';document.getElementById(c.input).setCustomValidity('');showFiles(kind)};
  figure.append(img,cap,remove);container.append(figure);
 });
 document.getElementById(c.status).textContent=intakeFiles[kind].length+' selected';
}
for(const kind of Object.keys(fileConfig)){
 const c=fileConfig[kind],input=document.getElementById(c.input);
 input.addEventListener('change',()=>{
  const selected=Array.from(input.files);let error='';
  if(selected.length>c.limit)error='Choose at most '+c.limit+' '+(kind==='screenshot'?'screenshot'+(c.limit>1?'s':'')+'.':'photos.');
  else if(selected.some(f=>!['image/jpeg','image/png','image/webp'].includes(f.type)))error='Use JPG, PNG or WebP images.';
  else if(selected.some(f=>f.size===0||f.size>15*1024*1024))error='Each image must contain data and be no larger than 15 MB.';
  else if(selected.reduce((total,f)=>total+f.size,0)>50*1024*1024)error='Keep the selected images under 50 MB in total.';
  if(error){input.value='';input.setCustomValidity(error);document.getElementById(c.status).textContent=error;return}
  input.setCustomValidity('');if(selected.length)intakeFiles[kind]=selected;showFiles(kind);
 });
}
function selectedIntakeFiles(){return intakeFiles[activeLane()]||[]}
function requestData(){
 const values=Object.fromEntries(Array.from(new FormData($('#songForm'))).filter(([,v])=>typeof v==='string'));
 values.schema_version=1;values.request_id='AS-'+Date.now().toString(36).toUpperCase();values.created_at=new Date().toISOString();
 values.status='prepared_not_sent';values.currency='USD';values.quoted_price=5;
 values.files=selectedIntakeFiles().map((f,i)=>({path:'photos/'+String(i+1).padStart(2,'0')+'-'+f.name.replace(/[^a-zA-Z0-9._-]/g,'_'),original_name:f.name,type:f.type,size:f.size}));
 return values;
}
function requestText(data){return JSON.stringify(data,null,1)}

// Checkout and recovery are implemented by order-client.js.
pickLane(0);
