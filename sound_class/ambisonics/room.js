'use strict';
const $=id=>document.getElementById(id);
const video=$('movie'), canvas=$('view'),gl=canvas.getContext('webgl2',{alpha:false,antialias:false});
const pi=Math.PI,deg=pi/180;
let yaw=0,pitch=0,context,bus,started=false;
let lastFrame=-10,lastPose='',session=null;
function error(s){$('err').textContent=s;$('err').hidden=!s}
if(!gl){error('請使用支援 WebGL 2 的瀏覽器。');$('start').disabled=true;throw Error('WebGL 2 required')}
const program=gl.createProgram();
function shader(type,code){
 const sh=gl.createShader(type);gl.shaderSource(sh,code);gl.compileShader(sh);
 if(!gl.getShaderParameter(sh,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(sh));
 gl.attachShader(program,sh)
}
shader(gl.VERTEX_SHADER,`#version 300 es
out vec2 uv;
void main(){
 uv=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2))*2.-1.;
 gl_Position=vec4(uv,0.,1.);
}`);
shader(gl.FRAGMENT_SHADER,`#version 300 es
precision highp float;
in vec2 uv;
uniform mat3 pose;
uniform vec4 lens;
uniform sampler2D movie;
out vec4 color;
void main(){
 vec3 v=pose*vec3(uv*lens.xy+lens.zw,-1.);
 vec2 tc=vec2(.5+atan(v.x,-v.z)/6.283185307,.5-atan(v.y,length(v.xz))/3.14159265);
 color=texture(movie,tc);
}`);
gl.linkProgram(program);gl.useProgram(program);
const matrix=gl.getUniformLocation(program,'pose'),lens=gl.getUniformLocation(program,'lens');
const tex=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,tex);
gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
function pose(y,p){
 let a=y*deg,b=p*deg,s=Math.sin(a),c=Math.cos(a),d=Math.sin(b),e=Math.cos(b);
 return [c,0,s,-s*d,e,c*d,-s*e,-d,c*e]
}
function upload(){
 if(video.readyState>=2&&video.currentTime!==lastFrame){
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,video);lastFrame=video.currentTime
 }
}
function draw(m,l){
 gl.uniformMatrix3fv(matrix,false,m);gl.uniform4fv(lens,l);gl.drawArrays(gl.TRIANGLES,0,3)
}
function resize(){
 const scale=Math.min(devicePixelRatio,1920/innerWidth);
 canvas.width=Math.round(innerWidth*scale);canvas.height=Math.round(innerHeight*scale);
 gl.viewport(0,0,canvas.width,canvas.height);lastPose=''
}
addEventListener('resize',resize);resize();
const clock=t=>Math.floor(t/60)+':'+String(Math.floor(t%60)).padStart(2,'0');
const firstOrderOnly=new URLSearchParams(location.search).get('order')==='1';
const decoders=new Map();
let xrPose=null;
function rotate(m){
 for(const decoder of decoders.values())decoder.rotate(m);
}

// Keep ACN 0..3 identical to the classroom master. Additional ACN 4..8
// travel as two pairs and one mono FLAC. Play one sample-aligned buffer.
const step=8,duration=334,lastSegment=Math.ceil(duration/step)-1;
const cache=new Map(),pending=new Map(),sources=new Map();
let anchor=null,waiting=false,intent=false,epoch=0,seeking=false;
async function fetchAudio(file,ctx=context){
 const extra=file.startsWith('soa/');
 const version=extra?'07':/^(19|20)-/.test(file)?'06':'05';
 const controller=new AbortController();
 const timer=setTimeout(()=>controller.abort(),file.startsWith('soa/hrir-')?4500:extra?8500:16000);
 try{
  const response=await fetch('./media/'+file+'?mix='+version,{signal:controller.signal});
  if(!response.ok)throw Error('Missing segment: '+file);
  return await ctx.decodeAudioData(await response.arrayBuffer());
 }finally{clearTimeout(timer)}
}
function checkPart(part,channels,frames){
 if(part.numberOfChannels!==channels||part.length!==frames||part.sampleRate!==48000)
  throw Error('Incorrect AmbiX segment');
}
async function loadSegment(k,ctx){
 const id=String(k).padStart(2,'0'),frames=Math.min(step,duration-k*step)*48000;
 const base=Promise.all(['WY','ZX'].map(tag=>fetchAudio(id+'-'+tag+'.flac',ctx)));
 const extra=decoders.has(9)?Promise.all(['45','67','8'].map(async(tag,i)=>{
  const b=await fetchAudio('soa/'+id+'-'+tag+'.flac',ctx);
  checkPart(b,i===2?1:2,frames);return b;
 })).catch(()=>null):null;
 const parts=await base;
 for(const part of parts)checkPart(part,2,frames);
 const high=await extra;
 let clip;
 try{clip=ctx.createBuffer(high?9:4,frames,48000)}
 catch(e){
  if(!high)throw e;
  clip=ctx.createBuffer(4,frames,48000);
 }
 let ch=0;
 for(const part of clip.numberOfChannels===9?parts.concat(high):parts)
  for(let c=0;c<part.numberOfChannels;c++)clip.copyToChannel(part.getChannelData(c),ch++);
 return clip;
}
function segment(k){
 if(cache.has(k))return Promise.resolve(cache.get(k));
 if(pending.has(k))return pending.get(k);
 const ctx=context;
 const work=loadSegment(k,ctx).then(clip=>{
  if(context===ctx&&ctx.state!=='closed')cache.set(k,clip);
  return clip;
 }).finally(()=>{if(pending.get(k)===work)pending.delete(k)});
 pending.set(k,work);return work;
}
function here(){return Math.min(lastSegment,Math.floor(video.currentTime/step))}
function prime(k){
 for(let i of cache.keys())if(i<k-1||i>k+1)cache.delete(i);
 if(k<lastSegment)segment(k+1).then(schedule).catch(()=>{});
}
function showOrder(k){
 const clip=cache.get(k);
 if(!clip)return;
 const order=clip.numberOfChannels===9?'2':'1';
 if(canvas.dataset.ambisonicOrder===order)return;
 console.info('SEAT08 AmbiX ACN/SN3D '+clip.numberOfChannels+'ch '+clip.sampleRate+'Hz');
 canvas.dataset.ambisonicOrder=order;
 $('order').textContent=order==='2'?'二階':'一階';
 $('order').title='Ambisonics · '+clip.numberOfChannels+' 聲道';
}
async function init(){
 cache.clear();pending.clear();decoders.clear();block=-1;
 context=new AudioContext({sampleRate:48000,latencyHint:'interactive'});
 await context.resume();
 bus=context.createGain();bus.gain.value=.92;
 // Transparent below .90, smooth ceiling for rare coherent peaks after rotation.
 const ceiling=context.createWaveShaper();
 const curve=new Float32Array(4097);
 for(let i=0;i<curve.length;i++){
  const x=i/2048-1;
  curve[i]=Math.abs(x)<=.90?x:Math.sign(x)*(.90+.09*Math.tanh((Math.abs(x)-.90)/.09));
 }
 ceiling.curve=curve;bus.connect(ceiling);ceiling.connect(context.destination);
 const low=Promise.all(['WY.wav','ZX.wav'].map(file=>fetchAudio(file)));
 const high=firstOrderOnly?null:Promise.all([0,1,2,3,4].map(i=>fetchAudio('soa/hrir-'+i+'.wav'))).catch(()=>null);
 decoders.set(4,SeatAmbix.decoder(context,4,await low,bus));
 const filters=await high;
 if(filters){
  try{
   context.createBuffer(9,1,48000);
   decoders.set(9,SeatAmbix.decoder(context,9,filters,bus));
  }catch{ /* Use the complete first-order decoder on limited implementations. */ }
 }
 rotate(xrPose||pose(yaw,pitch));
 await segment(0);
 showOrder(0);
}

function stop(){
 anchor=null;
 sources.forEach(n=>{try{n.stop()}catch{}n.disconnect()});
 sources.clear();
}
function schedule(){
 if(!anchor||video.paused||video.seeking||!intent||context.state!=='running')return;
 const k=here();
 for(let i=k;i<=Math.min(k+1,lastSegment);i++){
  if(sources.has(i)||!cache.has(i))continue;
  const start=anchor+i*step,now=context.currentTime;
  const offset=Math.max(0,now-start),buf=cache.get(i);
  if(offset>=buf.duration)continue;
  const src=context.createBufferSource();src.buffer=buf;src.connect(decoders.get(buf.numberOfChannels).input);
  src.onended=()=>{src.disconnect();if(sources.get(i)===src)sources.delete(i)};
  sources.set(i,src);src.start(Math.max(start,now),offset);
 }
}
function sync(){
 stop();
 if(!started||video.seeking||!intent||video.paused||video.readyState<2)return;
 const k=here();
 if(!cache.has(k)){startAt(video.currentTime);return}
 anchor=context.currentTime-video.currentTime;
 rotate(xrPose||pose(yaw,pitch));showOrder(k);schedule();prime(k);
}
function setBusy(b){waiting=b;$('busy').hidden=!b}
function setPlay(b){
 $('play').setAttribute('aria-label',b?'暫停':'播放');
 $('playPath').setAttribute('d',b?'M6 4H10V20H6ZM14 4H18V20H14Z':'M6 3L21 12L6 21Z')
}
function fail(){
 pause();setBusy(false);error('載入中斷，請確認連線再按播放。');
}
function pause(){
 intent=false;++epoch;stop();video.pause();setBusy(false);setPlay(false);wake()
}
async function startAt(t){
 const ticket=++epoch;intent=true;stop();video.pause();setBusy(true);setPlay(true);error('');
 t=Math.min(duration-.03,Math.max(0,t));
 try{
  if(context.state!=='running')await context.resume();
  if(ticket!==epoch)return;
  if(Math.abs(video.currentTime-t)>.001)video.currentTime=t;
  const k=Math.floor(t/step);await segment(k);
  if(ticket!==epoch||!intent)return;
  prime(k);await video.play();
  if(ticket===epoch&&intent&&!anchor&&!video.seeking)sync();
 }catch(e){if(ticket===epoch&&intent)fail()}
}
function play(){
 if(!started)return;
 if(intent)pause();else startAt(video.ended||video.currentTime>=duration-.04?0:video.currentTime)
}
function jump(t){
 t=Math.max(0,Math.min(duration-.03,t));
 if(intent)startAt(t);else{stop();video.currentTime=t;segment(Math.floor(t/step)).catch(()=>{})}
 wake()
}
video.onplaying=()=>{
 if(!intent){video.pause();return}
 setBusy(false);sync();wake();
 if(session&&anchor)console.info('SEAT08 WebXR playing '+cache.get(here()).numberOfChannels+'ch')
};
video.onwaiting=()=>{stop();if(intent)setBusy(true)};
video.onseeking=stop;
video.onseeked=()=>{lastFrame=-10;if(intent&&!video.paused)sync()};
video.onpause=()=>{if(video.paused)stop()};
video.onended=()=>{pause();$('stamp').textContent='5:34 / 5:34'};
video.onerror=()=>{fail();error('影片無法載入，請重新整理或使用新版 Chrome。')};
let block=-1;
function maintain(){
 if(!started||!intent||video.paused||video.seeking||!anchor)return;
 const k=here();
 if(k!==block){block=k;showOrder(k);prime(k);schedule()}
 if(Math.abs(video.currentTime-(context.currentTime-anchor))>.11){sync();return}
 if(!cache.has(k)||(k<lastSegment&&video.currentTime>(k+1)*step-.12&&!cache.has(k+1))){
  const resume=video.currentTime;stop();video.pause();setBusy(true);
  const ticket=++epoch;
  segment(cache.has(k)?k+1:k).then(()=>{if(epoch===ticket&&intent)startAt(resume)}).catch(()=>{if(epoch===ticket)fail()})
 }
}
// The hint belongs to a point in the theater between the screen and front seat.
// Project it with the exact camera pose used by the panorama; drag events pass through.
const gesture=$('gesture'), icons=gesture.querySelectorAll('svg');
const still=matchMedia('(prefers-reduced-motion: reduce)');
function cueGesture(t){
 if(t<20.45||t>=277.5||session){gesture.hidden=true;return}
 const az=yaw*deg, up=pitch*deg, height=-11.5*deg;
 const f=Math.cos(height)*Math.cos(az), z=Math.sin(height);
 const depth=f*Math.cos(up)+z*Math.sin(up);
 if(depth<=0){gesture.hidden=true;return}
 const r=canvas.width/canvas.height,lens=verticalLens(r);
 const x=.5-Math.sin(az)*Math.cos(height)/(2*r*lens*depth);
 const y=.5+(f*Math.sin(up)-z*Math.cos(up))/(2*lens*depth);
 if(x<-.12||x>1.12||y<-.08||y>1.08){gesture.hidden=true;return}
 gesture.hidden=false;
 gesture.style.left=(x*100)+'%';gesture.style.top=(y*100)+'%';
 const phase=(t-20.45)/3.5, stepIndex=Math.floor(phase)%2, u=phase%1;
 const opacity=.55*Math.min(1,(t-20.45)/1.15);
 const v=Math.max(0,Math.min(1,(u-.88)/.12));
 const fading=v*v*(3-2*v);
 const dx=still.matches?0:Math.min(innerWidth*.045,27)*Math.sin(phase*pi*2);
 gesture.style.transform='translate(-50%, -50%) translateX('+dx+'px)';
 icons[stepIndex].style.opacity=opacity*(1-fading);
 icons[1-stepIndex].style.opacity=opacity*fading;
}
function verticalLens(r){return Math.max(.55,Math.min(.86,1.06/r),.8/r)}
function animate(){
 requestAnimationFrame(animate);
 if(!started)return;
 const t=video.currentTime;
 maintain();
 cueGesture(t);
 if(!seeking){
  $('stamp').textContent=clock(t)+' / 5:34';
  $('scrub').value=t;$('scrub').style.setProperty('--time',100*t/duration+'%');
 }
 if(session)return;
 const key=yaw+','+pitch;
 if(key!==lastPose||lastFrame!==t){
  upload();
  const m=pose(yaw,pitch),r=canvas.width/canvas.height,h=verticalLens(r);
  draw(m,[h*r,h,0,0]);
  if(lastPose!==key){
   const y=((yaw%360+540)%360)-180;
   $('pos').textContent=(Math.abs(y)<.5?'正前方':(y>0?'右 ':'左 ')+Math.abs(Math.round(y))+'°')+(Math.abs(pitch)>.5?'　'+(pitch<0?'↓ ':'↑ ')+Math.abs(Math.round(pitch))+'°':'');
   rotate(m)
  }
  lastPose=key;
 }
}
requestAnimationFrame(animate);
async function enter(){
 if(started||$('start').disabled)return;
 $('start').disabled=true;$('startLabel').textContent='載入中…';
 try{
  error('');await init();started=true;intent=true;
  video.muted=true;await video.play();
  $('poster').hidden=true;$('transport').hidden=false;setPlay(true);wake()
 }catch(e){started=false;intent=false;stop();video.pause();if(context)await context.close();$('start').disabled=false;$('startLabel').textContent='重新播放';error('請確認連線，並使用支援空間音訊的新版瀏覽器。')}
}
$('poster').onclick=enter;
$('play').onclick=play;
$('scrub').oninput=e=>{seeking=true;const t=+e.target.value;$('stamp').textContent=clock(t)+' / 5:34';e.target.style.setProperty('--time',100*t/duration+'%')};
$('scrub').onchange=e=>{seeking=false;jump(+e.target.value)};
$('chapter').onchange=e=>{const t=+e.target.value;e.target.selectedIndex=0;e.target.blur();yaw=0;pitch=0;startAt(t);wake()};
$('home').onclick=()=>{yaw=pitch=0;wake()};
if(!document.documentElement.requestFullscreen)$('full').hidden=true;
$('full').onclick=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen()}catch{error('此瀏覽器不支援全螢幕。')}};
let move=null;
const bound=a=>Math.max(-89,Math.min(89,a));
canvas.onpointerdown=e=>{if(!e.isPrimary)return;move=[e.clientX,e.clientY,yaw,pitch,document.body.classList.contains('idle')];canvas.setPointerCapture(e.pointerId)};
canvas.onpointerup=e=>{
 if(!move)return;
 if(!move[4]&&e.pointerType==='mouse'&&Math.hypot(e.clientX-move[0],e.clientY-move[1])<4)play();
 move=null;wake()
};
canvas.onpointercancel=()=>move=null;
canvas.onpointermove=e=>{
 if(!move)return;
 const rate=105/Math.min(innerWidth,innerHeight*1.55);
 yaw=move[2]+(move[0]-e.clientX)*rate;pitch=bound(move[3]+(e.clientY-move[1])*rate);
};
addEventListener('keydown',e=>{
 if(!started||['SELECT','INPUT'].includes(e.target.tagName))return;
 if(e.code==='Space'){e.preventDefault();play()}
 if(e.code==='ArrowRight')yaw+=10;if(e.code==='ArrowLeft')yaw-=10;
 if(e.code==='ArrowUp')pitch=bound(pitch+10);if(e.code==='ArrowDown')pitch=bound(pitch-10);
 if(e.key==='0')$('home').click();wake()
});
let timer;
function wake(){
 clearTimeout(timer);document.body.classList.remove('idle');
 if(intent)timer=setTimeout(()=>{if(!move&&!seeking&&!document.querySelector('select:focus'))document.body.classList.add('idle')},3000)
}
for(const k of ['pointermove','pointerdown','focusin'])addEventListener(k,wake);
document.addEventListener('visibilitychange',()=>{if(document.hidden&&!session&&started)pause()});
if(navigator.xr)navigator.xr.isSessionSupported('immersive-vr').then(ok=>$('vr').hidden=!ok).catch(()=>{});
$('vr').onclick=async()=>{
 try{
  session=await navigator.xr.requestSession('immersive-vr');gesture.hidden=true;
  session.addEventListener('end',()=>{session=null;xrPose=null;gl.bindFramebuffer(gl.FRAMEBUFFER,null);resize();wake()});
  await gl.makeXRCompatible();
  const layer=new XRWebGLLayer(session,gl),ref=await session.requestReferenceSpace('local');
  session.updateRenderState({baseLayer:layer});
  session.addEventListener('select',play);
  function xr(t,frame){
   if(!session)return;session.requestAnimationFrame(xr);
   const p=frame.getViewerPose(ref);if(!p)return;
   gl.bindFramebuffer(gl.FRAMEBUFFER,layer.framebuffer);upload();
   const rot=m=>[m[0],m[1],m[2],m[4],m[5],m[6],m[8],m[9],m[10]];
   xrPose=rot(p.transform.matrix);rotate(xrPose);
   gl.clearColor(0,0,0,1);gl.clear(gl.COLOR_BUFFER_BIT);maintain();
   for(const eye of p.views){
    const v=layer.getViewport(eye),m=eye.projectionMatrix;
    gl.viewport(v.x,v.y,v.width,v.height);
    draw(rot(eye.transform.matrix),[1/m[0],1/m[5],m[8]/m[0],m[9]/m[5]])
   }
  }
  session.requestAnimationFrame(xr)
 }catch(e){if(session)await session.end();error('這台裝置暫時無法啟用 WebXR。')}
};
