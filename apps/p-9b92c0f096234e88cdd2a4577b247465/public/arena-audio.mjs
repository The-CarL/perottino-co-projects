const trim=(v,l,h)=>Math.max(l,Math.min(h,v));
export function transmissionAudio(){
  let ctx,master,noise,engine,engineGain,engineFilter,ambience,ambienceGain;
  let enabled=false,active=true;
  function init(){
    if(ctx)return true;
    const Audio=window.AudioContext??window.webkitAudioContext;if(!Audio)return false;
    try{
      ctx=new Audio();const n=Math.floor(ctx.sampleRate*.75);noise=ctx.createBuffer(1,n,ctx.sampleRate);
      const data=noise.getChannelData(0);for(let i=0;i<n;i++)data[i]=(Math.random()*2-1)*(.79+.21*Math.sin(i*.004));
      master=ctx.createGain();master.gain.value=0;master.connect(ctx.destination);
      ambience=ctx.createBufferSource();ambience.buffer=noise;ambience.loop=true;
      const high=ctx.createBiquadFilter();high.type='bandpass';high.frequency.value=280;high.Q.value=.36;
      ambienceGain=ctx.createGain();ambienceGain.gain.value=.027;ambience.connect(high).connect(ambienceGain).connect(master);ambience.start();
      engine=ctx.createOscillator();engine.type='triangle';engine.frequency.value=37;
      engineFilter=ctx.createBiquadFilter();engineFilter.type='lowpass';engineFilter.frequency.value=95;
      engineGain=ctx.createGain();engineGain.gain.value=.018;engine.connect(engineFilter).connect(engineGain).connect(master);engine.start();
      return true;
    }catch{return false;}
  }
  function level(){if(ctx&&master)master.gain.setTargetAtTime(enabled&&active?.62:0,ctx.currentTime,.033);}
  function set(on,activate=false){enabled=on;if(on&&activate&&init())void ctx.resume().catch(()=>{});level();}
  function unlock(){if(enabled&&init()){if(ctx.state!=='running')void ctx.resume().catch(()=>{});level();}}
  function speed(s=0,alive=true){
    if(!ctx||!enabled||!active||!engineGain)return;
    const t=ctx.currentTime;engineGain.gain.setTargetAtTime(alive?.017+.057*s:0,t,.12);engine.frequency.setTargetAtTime(37+s*27,t,.10);engineFilter.frequency.setTargetAtTime(94+s*130,t,.10);
  }
  function play(kind,amp=1){
    if(!ctx||ctx.state!=='running'||!enabled||!active)return;
    const t=ctx.currentTime,a=trim(amp,.006,1);
    const k=kind==='fire'?[.19,152,44,.31,1030]:kind==='kill'?[.55,105,28,.45,430]:kind==='hit'?[.23,97,48,.36,740]:kind==='respawn'?[.40,174,424,.16,1440]:[.105,232,166,.08,1250];
    const [time,high,low,power,cut]=k,osc=ctx.createOscillator(),g=ctx.createGain();osc.type=kind==='respawn'?'sine':'triangle';osc.frequency.setValueAtTime(high,t);osc.frequency.exponentialRampToValueAtTime(low,t+time*.82);
    g.gain.setValueAtTime(.001,t);g.gain.exponentialRampToValueAtTime(Math.max(.003,power*a),t+.009);g.gain.exponentialRampToValueAtTime(.001,t+time);osc.connect(g).connect(master);osc.start(t);osc.stop(t+time+.005);
    if(kind==='respawn')return;
    const src=ctx.createBufferSource(),fil=ctx.createBiquadFilter(),ng=ctx.createGain();src.buffer=noise;fil.type='lowpass';fil.frequency.value=cut;ng.gain.setValueAtTime(Math.max(.002,power*.58*a),t+.003);ng.gain.exponentialRampToValueAtTime(.001,t+time*.73);src.connect(fil).connect(ng).connect(master);src.start(t,Math.random()*.18);src.stop(t+time*.8+.012);
  }
  return {set,unlock,speed,play,visibility:a=>{active=a;level();},get enabled(){return enabled;}};
}
