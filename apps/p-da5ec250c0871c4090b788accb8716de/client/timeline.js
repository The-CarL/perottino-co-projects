import {move,wrapAngle} from '../shared/game.js';

function blend(previous,current,f,angles=false) {
  if(!previous || (previous.respawn>0)!==(current.respawn>0) || Math.hypot(current.x-previous.x,current.y-previous.y)>10) return current;
  const out={...current,x:previous.x+(current.x-previous.x)*f,y:previous.y+(current.y-previous.y)*f};
  if(angles) for(const k of ['angle','aim']) out[k]=previous[k]+wrapAngle(current[k]-previous[k])*f;
  return out;
}
// Remote actors render ~one snapshot behind, while local input moves immediately.
// Rebase on the authoritative pose and replay only the last round-trip of local intent.
export class Timeline {
  constructor(id){this.id=id; this.trail=[];this.events=[];}
  accept(snap,now) {
    this.previous=this.current; this.current=snap; this.at=now;
    this.events.push(...snap.events); if(this.events.length>72) this.events.splice(0,this.events.length-72);
    this.me=snap.players.find(p=>p.id===this.id);
    this.oldPlayers=new Map(this.previous?.players.map(p=>[p.id,p]));
    this.oldShots=new Map(this.previous?.shots.map(p=>[p.id,p]));
  }
  frame(now,dt,input,config,ping) {
    if(!this.me) return null;
    const {me,previous,current,at}=this;
    const delay=Math.max(35,Math.min(120,current.time-(previous?.time??current.time-67)));
    // A delayed animation callback can carry a timestamp older than the
    // latest socket event. Never extrapolate backwards past the prior sample.
    const f=Math.max(0,Math.min(1,(now-at)/delay));
    const trail=this.trail;
    trail.push({at:now,input,dt});while(trail.length && trail[0].at<now-380) trail.shift();
    const soon={...me};
    const start=Math.max(now-300,at-Math.min(230,ping+18));
    for(const step of trail) if(step.at>start) move(soon,step.input,step.dt,config);
    if(!this.pose || me.respawn || this.pose.respawn || now-at>350 || Math.hypot(soon.x-this.pose.x,soon.y-this.pose.y)>5) {
      this.pose={...me};
    } else {
      move(this.pose,input,dt,config);
      const corrected=blend(this.pose,soon,1-Math.exp(-11*dt),true);
      this.pose={...me, x:corrected.x, y:corrected.y, angle:corrected.angle};
    }
    this.pose.aim=input.aim;
    const players=current.players.map(p=>p.id===this.id?this.pose:blend(this.oldPlayers.get(p.id),p,f,true));
    const shots=current.shots.map(s=>blend(this.oldShots.get(s.id),s,f));
    return {...current,players,shots,id:this.id,me:this.pose,config,ping,events:this.events.splice(0)};
  }
}
