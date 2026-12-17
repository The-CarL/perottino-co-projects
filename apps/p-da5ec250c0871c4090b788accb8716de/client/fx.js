// Short non-tonal impact sounds from filtered noise. Created only on a user gesture.
export function effects() {
  let ctx,noise;
  function unlock() {
    try {
      if(!ctx){
        ctx=new AudioContext();noise=ctx.createBuffer(1,ctx.sampleRate*.7,ctx.sampleRate);
        const d=noise.getChannelData(0);
        for(let i=0;i<d.length;i++) d[i]=Math.random()*2-1;
      }
      if(ctx.state==='suspended') ctx.resume().catch(()=>{});
    } catch {}
  }
  function impact(duration,cutoff,gain) {
    const source=ctx.createBufferSource(),filter=ctx.createBiquadFilter(),volume=ctx.createGain();
    const at=ctx.currentTime;
    source.buffer=noise; filter.type='lowpass'; filter.Q.value=2;
    filter.frequency.setValueAtTime(cutoff,at);filter.frequency.exponentialRampToValueAtTime(85,at+duration);
    volume.gain.setValueAtTime(gain,at);volume.gain.exponentialRampToValueAtTime(.0001,at+duration);
    source.connect(filter).connect(volume).connect(ctx.destination);
    source.start();source.stop(at+duration);
  }
  return {unlock,play({events,profile,me}){
    if(!ctx||ctx.state!=='running'||!profile.preferences?.sound||document.hidden) return;
    for(const e of events.slice(-10)) {
      const own = e.id===me.id || e.victim===me.id || e.killer===me.id;
      const d=Math.hypot(e.x-me.x,e.y-me.y);
      if(!own&&!(d<30)) continue;
      const f=own?1:Math.max(0,(1-d/30)*.32);
      if(e.type==='shot') impact(.21,1550,.26*f);
      if(e.type==='kill') impact(.61,780,.68*f);
      if(e.type==='hit') impact(.13,3400,.18*f);
    }
  }};
}
