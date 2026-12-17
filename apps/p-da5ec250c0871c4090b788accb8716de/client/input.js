export function controls(canvas, blocked, activate, changed) {
  const layer=document.querySelector('#inputs'), reticle=layer.querySelector('#reticle');
  const abort=new AbortController();
  const keys=new Set(), pointers=new Map();
  const drive=layer.querySelector('.drive'), aimStick=layer.querySelector('.aim');
  const valid=['KeyW','KeyS','KeyA','KeyD','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Space'];
  let aim=0, mouse=false, press=0, visible=false, mobile=matchMedia('(pointer: coarse)').matches;
  let yScale=1, hidden=false;
  function clear() {
    keys.clear(); pointers.clear(); mouse=false;press=0;
    reticle.classList.remove('pressed');
    for(const el of [drive,aimStick]) {
      el.classList.remove('active'); el.removeAttribute('style');el.firstElementChild.removeAttribute('style');
    }
  }
  function idle() {
    for(const el of [drive,aimStick]) el.classList.toggle('idle',mobile&&!el.classList.contains('active'));
  }
  function point(e) {
    const x=e.clientX-innerWidth/2, y=(e.clientY-innerHeight/2)/yScale;
    if(Math.hypot(x,y)>4) aim=Math.atan2(y,x);
    if(e.pointerType==='mouse') {
      reticle.style.transform=`translate3d(${e.clientX}px,${e.clientY}px,0)`;
      reticle.style.display='block'; visible=true;
    }
  }
  function drag(e,p) {
    const dx=e.clientX-p.x,dy=e.clientY-p.y;
    const len=Math.hypot(dx,dy), scale=Math.max(1,len/37);
    p.dx=dx/scale; p.dy=dy/scale;
    if(p.el===aimStick && len>6) aim=Math.atan2(dy/yScale,dx);
    p.el.firstElementChild.style.transform=`translate3d(${p.dx}px,${p.dy}px,0)`;
  }
  function down(e) {
    if(e.button!==0 || blocked()) return;
    e.preventDefault(); canvas.setPointerCapture(e.pointerId);
    if(e.pointerType==='mouse') {
      mobile=false;idle();point(e);mouse=true;press=performance.now()+65;reticle.classList.add('pressed');changed();activate();return;
    }
    mobile=true;reticle.style.display='none';
    const el=e.clientX<innerWidth/2?drive:aimStick;
    if([...pointers.values()].some(p=>p.el===el)) return;
    const p={el,x:e.clientX,y:e.clientY,dx:0,dy:0};

    pointers.set(e.pointerId,p);
    el.style.left=`${p.x}px`;el.style.top=`${p.y}px`;el.classList.add('active');idle();activate();
  }
  function up(e) {
    if(e.pointerType==='mouse') {if(mouse){mouse=false;reticle.classList.remove('pressed');changed();}}
    const p=pointers.get(e.pointerId);
    if(!p) return;
    pointers.delete(e.pointerId);p.el.classList.remove('active');p.el.removeAttribute('style');p.el.firstElementChild.removeAttribute('style');idle();changed();
  }
  canvas.addEventListener('pointerdown',down);
  for(const event of ['pointerup','pointercancel','lostpointercapture']) canvas.addEventListener(event,up);
  canvas.addEventListener('pointermove',e=>{
    if(blocked()) return;
    if(e.pointerType==='mouse') {point(e);if(mouse||keys.has('Space'))changed();}
    else if(pointers.has(e.pointerId)) {drag(e,pointers.get(e.pointerId));changed();}
  });
  canvas.addEventListener('pointerleave',()=>{reticle.style.display='none';visible=false;});
  canvas.addEventListener('contextmenu',e=>e.preventDefault());
  window.addEventListener('keydown',e=>{
    if(blocked()||e.ctrlKey||e.metaKey||e.altKey||!valid.includes(e.code)||e.target.closest?.('input,textarea,select,[contenteditable]')) return;
    if(e.code==='Space'&&e.target.closest?.('button,a')) return;
    e.preventDefault();if(e.repeat) return;
    keys.add(e.code);if(e.code==='Space')press=performance.now()+65;
    changed();activate();
  },{signal:abort.signal});
  window.addEventListener('keyup',e=>{if(keys.delete(e.code))changed();},{signal:abort.signal});
  window.addEventListener('blur',()=>{clear();changed();},{signal:abort.signal});document.addEventListener('visibilitychange',clear,{signal:abort.signal});idle();
  return {clear,dispose(){abort.abort();clear();},setProjection(scale){yScale=scale||1;},setAim(a){if(!visible&&!mobile)aim=a;},read(){
    const b=blocked()||document.hidden;
    // Only clear on the way into a menu. A new key/touch may have arrived
    // between its close and the next frame on slow devices.
    if(b!==hidden){hidden=b;layer.classList.toggle('hidden',b);if(b)clear();idle();}
    if(b) return {x:0,y:0,aim,fire:false};
    const key=(a,b)=>Number(keys.has(a)||keys.has(b));
    let x=key('KeyD','ArrowRight')-key('KeyA','ArrowLeft');
    let y=key('KeyS','ArrowDown')-key('KeyW','ArrowUp');
    let fire=mouse||keys.has('Space')||press>performance.now();
    for(const p of pointers.values()) {
      if(p.el===aimStick) fire=fire||Math.hypot(p.dx,p.dy)>6;
      else if(Math.hypot(p.dx,p.dy)>4){x=p.dx/32;y=p.dy/32;}
    }
    const len=Math.max(1,Math.hypot(x,y));
    return {x:x/len,y:y/len,aim,fire};
  }};
}
