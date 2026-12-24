const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const {CYCLE,tracks,schedule}=require('../music');
const read=()=>fs.readFileSync(path.join(__dirname,'..','music.js'),'utf8');
function player(saved=new Map()){
  const nodes={};
  for(const id of ['backgroundMusic','musicToggle','musicVolume','musicStatus']){
    const handlers={};nodes[id]={handlers,addEventListener:(name,cb)=>handlers[name]=cb,setAttribute(){}};
  }
  const audio=nodes.backgroundMusic;
  Object.assign(audio,{paused:true,ended:false,currentTime:0,play(){this.paused=false;this.ended=false;this.handlers.loadedmetadata?.();this.handlers.play();this.handlers.playing?.();return Promise.resolve()},pause(){this.paused=true;this.handlers.pause()}});
  let src='';Object.defineProperty(audio,'src',{get:()=>src,set:v=>{src=v;audio.currentTime=0;audio.ended=false;}});
  vm.runInNewContext(read(),{document:{getElementById:id=>nodes[id]},window:{},localStorage:{getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,v)}});
  return {nodes,audio,saved};
}
test('five-hour schedule uses every recording, no adjacent repeats, and a continuous cycle',()=>{
  assert.equal(CYCLE,18000);
  assert.equal(schedule.reduce((n,s)=>n+s.track.seconds,0),CYCLE);
  assert.equal(schedule.at(-1).start+schedule.at(-1).track.seconds,CYCLE);
  assert.equal(new Set(schedule.map(s=>s.track.file)).size,tracks.length);
  for(let i=0;i<schedule.length;i++){
    assert.notEqual(schedule[i].track,schedule[(i+1)%schedule.length].track);
    if(i)assert.equal(schedule[i].start,schedule[i-1].start+schedule[i-1].track.seconds);
  }
  for(const t of tracks)assert.ok(fs.statSync(path.join(__dirname,'..','assets',t.file)).size>10000);
});
test('music stays opt-in and remembers volume and playlist position',async()=>{
  const {nodes,audio,saved}=player();
  assert.equal(audio.paused,true);assert.equal(audio.loop,false);assert.equal(audio.volume,.24);
  await nodes.musicToggle.handlers.click();assert.equal(audio.paused,false);assert.equal(nodes.musicToggle.textContent,'Pause music');
  assert.equal(audio.src,'assets/'+schedule[0].track.file);
  nodes.musicVolume.value='50';nodes.musicVolume.handlers.input();assert.equal(audio.volume,.5);assert.equal(saved.get('btcMusicVolume'),'50');
  audio.currentTime=12;audio.handlers.timeupdate();
  await nodes.musicToggle.handlers.click();assert.equal(audio.paused,true);assert.equal(nodes.musicToggle.textContent,'Play music');
  assert.equal(JSON.parse(saved.get('btcMusicPlaylist_v1')).offset,12);
  const restored=player(saved);assert.equal(restored.audio.paused,true);assert.equal(restored.audio.volume,.5);
  await restored.nodes.musicToggle.handlers.click();assert.equal(restored.audio.currentTime,12);
});
test('end of a piece advances automatically; end of five-hour cycle returns to first piece',async()=>{
  const {audio,nodes,saved}=player();
  await nodes.musicToggle.handlers.click();audio.ended=true;await audio.handlers.ended();
  assert.equal(audio.src,'assets/'+schedule[1].track.file);
  assert.equal(JSON.parse(saved.get('btcMusicPlaylist_v1')).cursor,1);
  const last=player(new Map([['btcMusicPlaylist_v1',JSON.stringify({cursor:schedule.length-1,offset:0})]]));
  await last.nodes.musicToggle.handlers.click();last.audio.ended=true;await last.audio.handlers.ended();
  assert.equal(last.audio.src,'assets/'+schedule[0].track.file);
  assert.equal(JSON.parse(last.saved.get('btcMusicPlaylist_v1')).cursor,0);
  assert.match(last.nodes.musicStatus.textContent,/0:00:00 \/ 5:00:00/);
});
