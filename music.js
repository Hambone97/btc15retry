'use strict';
(function(){
  // Five hours of scheduled playback, not a five-hour download. Every track
  // is an original, locally hosted recording. A fixed varied order repeats
  // after exactly 18,000 scheduled seconds.
  const CYCLE=5*60*60;
  const tracks=[
    {title:'Classical Focus',file:'classical-focus.mp3',seconds:30},
    {title:'Moonlit Piano',file:'moonlit-piano.mp3',seconds:60},
    {title:'Cello Garden',file:'cello-garden.mp3',seconds:60},
    {title:'Quiet Strings',file:'quiet-strings.mp3',seconds:60},
    {title:'Morning Harp',file:'morning-harp.mp3',seconds:60}
  ];
  const schedule=[];let total=0,seed=20261224;
  function random(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;}
  while(total<CYCLE){
    const previous=schedule.at(-1)?.track;
    let eligible=tracks.filter(t=>t.seconds<=CYCLE-total&&t!==previous);
    if(!eligible.length)eligible=tracks.filter(t=>t.seconds<=CYCLE-total);
    const track=eligible[Math.floor(random()*eligible.length)];
    schedule.push({track,start:total});total+=track.seconds;
  }
  // Ensure that the last track and the first track are different across the seam.
  if(schedule.at(-1).track===schedule[0].track){
    const end=schedule.at(-1),replacement=tracks.find(t=>t!==end.track&&t!==schedule.at(-2)?.track&&t.seconds===end.track.seconds);
    if(replacement)end.track=replacement;
    // Only the original piece is 30s; swap it with an interior 30s piece
    // or change the first track to a distinct piece of the same duration.
    else if(end.track.seconds===30&&schedule[0].track.seconds===30){
      const i=schedule.findIndex((x,i)=>i>1&&i<schedule.length-2&&x.track.seconds===60&&schedule[i-1].track.seconds!==30&&schedule[i+1].track.seconds!==30);
      if(i!==-1){
        const temp=schedule[i].track;schedule[i].track=end.track;end.track=temp;
        let t=0;for(const s of schedule){s.start=t;t+=s.track.seconds;}
      }
    }
  }
  if(typeof module==='object'&&module.exports){module.exports={CYCLE,tracks,schedule};return;}
  const audio=document.getElementById('backgroundMusic'),play=document.getElementById('musicToggle'),range=document.getElementById('musicVolume'),status=document.getElementById('musicStatus');
  if(!audio||!play||!range||!status)return;
  const KEY='btcMusicPlaylist_v1';
  let volume=24,ctx=null,gain=null,starting=false,changing=false,cursor=0,offset=0,loaded=-1,lastSaved=-1;
  try{
    const saved=localStorage.getItem('btcMusicVolume');if(saved!==null&&saved!==''&&Number.isFinite(Number(saved)))volume=Math.max(0,Math.min(100,Number(saved)));
    const progress=JSON.parse(localStorage.getItem(KEY)||'null');
    if(Number.isInteger(progress?.cursor)&&progress.cursor>=0&&progress.cursor<schedule.length&&Number.isFinite(progress.offset)&&progress.offset>=0&&progress.offset<schedule[progress.cursor].track.seconds){cursor=progress.cursor;offset=progress.offset;}
  }catch{}
  range.value=String(volume);audio.loop=false;
  function setVolume(){
    const n=Number(range.value);volume=Number.isFinite(n)?Math.max(0,Math.min(100,n)):24;
    if(gain){gain.gain.value=volume/100;try{audio.volume=1;}catch{}audio.muted=false;}else {try{audio.volume=volume/100;}catch{}audio.muted=volume===0;}
    try{localStorage.setItem('btcMusicVolume',String(volume));}catch{}
  }
  function position(){
    let n=loaded===cursor&&Number.isFinite(audio.currentTime)?audio.currentTime:offset;
    return Math.max(0,Math.min(schedule[cursor].track.seconds-.001,n));
  }
  function save(force=false){
    const pos=position(),at=Math.floor(pos/5);
    if(!force&&at===lastSaved)return;lastSaved=at;
    try{localStorage.setItem(KEY,JSON.stringify({cursor,offset:pos}));}catch{}
  }
  function clock(seconds){const t=Math.min(CYCLE,Math.max(0,Math.floor(seconds)));return Math.floor(t/3600)+':'+String(Math.floor(t/60)%60).padStart(2,'0')+':'+String(t%60).padStart(2,'0');}
  function refresh(){
    const playing=!audio.paused&&!audio.ended;
    play.textContent=playing?'Pause music':'Play music';play.setAttribute('aria-pressed',String(playing));
    const elapsed=clock(schedule[cursor].start+position());
    status.textContent=(playing?schedule[cursor].track.title+' · ':loaded!==-1||offset>0||cursor>0?'Paused · ':'Tap play · ')+elapsed+' / 5:00:00 · repeating playlist';
  }
  function loadTrack(){
    if(loaded===cursor)return;
    const track=schedule[cursor].track;
    loaded=cursor;audio.src='assets/'+track.file;
    // Set the seek before play (and try again at loadedmetadata if necessary).
    if(offset>0)try{audio.currentTime=offset;}catch{}
  }
  audio.addEventListener('loadedmetadata',()=>{if(offset>0&&loaded===cursor)try{audio.currentTime=offset;}catch{}});
  audio.addEventListener('playing',()=>{offset=0;refresh();});
  audio.addEventListener('play',refresh);
  audio.addEventListener('pause',()=>{if(!changing){save(true);refresh();}});
  audio.addEventListener('timeupdate',()=>{if(!changing){save();refresh();}});
  audio.addEventListener('error',()=>{if(!changing)save(true);refresh();status.textContent='Music unavailable; tap play to retry. Dashboard still running.';});
  audio.addEventListener('ended',async()=>{
    if(changing)return;
    changing=true;cursor=(cursor+1)%schedule.length;offset=0;loaded=-1;lastSaved=-1;save(true);
    try{loadTrack();await audio.play();refresh();}
    catch{audio.pause();refresh();status.textContent='Tap play to continue the five-hour playlist.';}
    finally{changing=false;}
  });
  setVolume();range.addEventListener('input',setVolume);
  if(typeof window.addEventListener==='function')window.addEventListener('pagehide',()=>save(true));
  refresh();
  play.addEventListener('click',async()=>{
    if(starting||changing)return;
    if(!audio.paused&&!audio.ended){audio.pause();save(true);refresh();return;}
    starting=true;play.disabled=true;
    try{
      if(audio.error){offset=position();loaded=-1;}
      loadTrack();
      const AudioCtx=window.AudioContext||window.webkitAudioContext;
      if(!ctx&&AudioCtx){try{ctx=new AudioCtx();gain=ctx.createGain();const source=ctx.createMediaElementSource(audio);source.connect(gain);gain.connect(ctx.destination);setVolume();}catch{gain=null;ctx=null;setVolume();}}
      const resumed=ctx?.state==='suspended'?ctx.resume():Promise.resolve();
      const playing=audio.play();await Promise.all([resumed,playing]);refresh();
    }catch{audio.pause();refresh();status.textContent='Playback blocked or unavailable. Tap play to try again.';}
    finally{starting=false;play.disabled=false;}
  });
})();
