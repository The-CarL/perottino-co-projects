export function createControls({canvas, arena, reticle, moveStick, aimStick, screenAim}) {
  const keys=new Set();
  const watched=new Set(['KeyW','KeyA','KeyS','KeyD','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Space','KeyJ','KeyL']);
  let enabled=false, pressing=false, pointing=false, mouseX=0, mouseY=0, aim=0;
  const drive={id:null,x:0,y:0};const gun={id:null,x:0,y:0};
  const canControl=()=>enabled&&!document.hidden&&!document.querySelector('dialog[open], [aria-modal="true"]');
  function stick(el,data) {
    function position(e) {
      const rect=el.getBoundingClientRect(), radius=rect.width*.36;
      const dx=(e.clientX-rect.left-rect.width*.5)/Math.max(1,radius),dy=(e.clientY-rect.top-rect.height*.5)/Math.max(1,radius);
      const distance=Math.hypot(dx,dy), norm=Math.max(1,distance);
      el.style.setProperty('--stick-x',`${dx/norm*radius}px`);el.style.setProperty('--stick-y',`${dy/norm*radius}px`);
      const level=Math.min(1,Math.max(0,(distance-.13)/.87));
      data.x=distance?dx/distance*level:0;data.y=distance?dy/distance*level:0;
      if(data===gun&&level>0)aim=Math.atan2(data.y*1.20,data.x);
    }
    function cancel(){
      const id=data.id;data.id=null;data.x=data.y=0;
      if(id!==null&&el.hasPointerCapture(id))el.releasePointerCapture(id);
      el.style.removeProperty('--stick-x');el.style.removeProperty('--stick-y');
    }
    el.addEventListener('pointerdown',e=>{
      if(!canControl()||data.id!==null||e.pointerType==='mouse')return;
      data.id=e.pointerId;el.setPointerCapture(e.pointerId);position(e);e.preventDefault();
    });
    el.addEventListener('pointermove',e=>{if(e.pointerId===data.id){position(e);e.preventDefault();}});
    for(const name of ['pointerup','pointercancel','lostpointercapture'])el.addEventListener(name,e=>{if(e.pointerId===data.id)cancel();});
    return cancel;
  }
  const cancelMove=stick(moveStick,drive),cancelAim=stick(aimStick,gun);
  function clear() {keys.clear();pressing=pointing=false;cancelMove();cancelAim();reticle.classList.remove('is-pointing');}
  function point(e) {
    if(e.pointerType==='touch'||!canControl())return;
    pointing=true;mouseX=e.clientX;mouseY=e.clientY;
    const rect=arena.getBoundingClientRect();reticle.style.left=`${mouseX-rect.left}px`;reticle.style.top=`${mouseY-rect.top}px`;
    reticle.classList.add('is-pointing');
  }
  canvas.addEventListener('pointermove',point);
  canvas.addEventListener('pointerleave',()=>{pointing=pressing=false;reticle.classList.remove('is-pointing');});
  canvas.addEventListener('pointerdown',e=>{if(e.button===0&&e.pointerType!=='touch'&&canControl()){point(e);pressing=true;e.preventDefault();}});
  window.addEventListener('pointerup',e=>{if(e.button===0&&e.pointerType!=='touch') pressing=false;});
  window.addEventListener('pointercancel',e=>{if(e.pointerType!=='touch')pressing=false;});
  canvas.addEventListener('contextmenu',e=>e.preventDefault());
  window.addEventListener('keydown',e=>{
    if (!canControl() || !watched.has(e.code) || e.altKey || e.ctrlKey || e.metaKey || (e.target?.closest?.('input,textarea,select,[contenteditable]') || (e.code==='Space' && e.target?.closest?.('button,a[href]'))) )return;
    keys.add(e.code);e.preventDefault();
  });
  window.addEventListener('keyup',e=>keys.delete(e.code));
  window.addEventListener('blur',clear);window.addEventListener('pagehide',clear);
  document.addEventListener('visibilitychange',clear);
  arena.addEventListener('focusout',e=>{if(e.relatedTarget&&!arena.contains(e.relatedTarget))clear();});
  const either=(a,b)=>keys.has(a)||keys.has(b)?1:0;
  function sample(tank,dt=0) {
    if(!canControl()||!tank?.alive)return {mx:0,my:0,aim,fire:false};
    const kx=either('KeyD','ArrowRight')-either('KeyA','ArrowLeft');
    const ky=either('KeyS','ArrowDown')-either('KeyW','ArrowUp');
    const mag=Math.max(1,Math.hypot(kx,ky));
    const kAim=Number(keys.has('KeyL'))-Number(keys.has('KeyJ'));
    if(kAim){pointing=false;reticle.classList.remove('is-pointing');aim+=kAim*2.35*dt;}
    else if(pointing&&gun.id===null) aim=screenAim(mouseX,mouseY,tank);
    if(!Number.isFinite(aim)) aim=0;
    aim=Math.atan2(Math.sin(aim),Math.cos(aim));
    const touchFire=gun.id!==null&&Math.hypot(gun.x,gun.y)>.16;
    return {mx:drive.id===null?kx/mag:drive.x,my:drive.id===null?ky/mag:drive.y,aim,fire:pressing||keys.has('Space')||touchFire};
  }
  return {clear,sample,setEnabled(next){enabled=next;if(!next)clear();},syncAim(next){if(!pointing&&gun.id===null&&Number.isFinite(next))aim=next;}};
}
