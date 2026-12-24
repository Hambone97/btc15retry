'use strict';
(function(){
  const audio=document.getElementById('backgroundMusic'),play=document.getElementById('musicToggle'),range=document.getElementById('musicVolume'),status=document.getElementById('musicStatus');
  if(!audio||!play||!range||!status)return;
  let volume=24,ctx=null,gain=null,starting=false;
  try{const saved=localStorage.getItem('btcMusicVolume');if(saved!==null&&saved!==''&&Number.isFinite(Number(saved)))volume=Math.max(0,Math.min(100,Number(saved)));}catch{}
  range.value=String(volume);
  function setVolume(){
    const n=Number(range.value);volume=Number.isFinite(n)?Math.max(0,Math.min(100,n)):24;
    if(gain){gain.gain.value=volume/100;try{audio.volume=1;}catch{}audio.muted=false;}else {try{audio.volume=volume/100;}catch{}audio.muted=volume===0;}
    try{localStorage.setItem('btcMusicVolume',String(volume));}catch{}
  }
  function refresh(){
    const playing=!audio.paused&&!audio.ended;
    play.textContent=playing?'Pause music':'Play music';play.setAttribute('aria-pressed',String(playing));
    status.textContent=playing?'Playing · original instrumental loop':'Tap play for background music';
  }
  setVolume();audio.loop=true;range.addEventListener('input',setVolume);
  audio.addEventListener('play',refresh);audio.addEventListener('pause',refresh);
  audio.addEventListener('error',()=>{refresh();status.textContent='Music unavailable; dashboard still running.';});
  play.addEventListener('click',async()=>{
    if(starting)return;
    if(!audio.paused){audio.pause();refresh();return;}
    starting=true;play.disabled=true;
    try{
      // A gain node makes the slider effective on mobile browsers that
      // restrict HTMLMediaElement.volume. Music is an existing MP3, not synthesis.
      const AudioCtx=window.AudioContext||window.webkitAudioContext;
      if(!ctx&&AudioCtx){try{ctx=new AudioCtx();gain=ctx.createGain();const source=ctx.createMediaElementSource(audio);source.connect(gain);gain.connect(ctx.destination);setVolume();}catch{gain=null;ctx=null;setVolume();}}
      // Start both within the user gesture; audio autoplay is not assumed.
      const resumed=ctx?.state==='suspended'?ctx.resume():Promise.resolve();
      const playing=audio.play();await Promise.all([resumed,playing]);refresh();
    }catch{audio.pause();refresh();status.textContent='Playback blocked or unavailable. Tap play to try again.';}
    finally{starting=false;play.disabled=false;}
  });
})();
