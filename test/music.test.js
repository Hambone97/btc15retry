const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
test('music remains opt-in, loops, and remembers volume',async()=>{
  const nodes={},saved=new Map();
  for(const id of ['backgroundMusic','musicToggle','musicVolume','musicStatus']){
    const handlers={};nodes[id]={handlers,addEventListener:(name,cb)=>handlers[name]=cb,setAttribute(){}};
  }
  const audio=nodes.backgroundMusic;
  Object.assign(audio,{paused:true,ended:false,play(){this.paused=false;this.handlers.play();return Promise.resolve()},pause(){this.paused=true;this.handlers.pause()}});
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..','music.js'),'utf8'),{document:{getElementById:id=>nodes[id]},window:{},localStorage:{getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,v)}});
  assert.equal(audio.paused,true);assert.equal(audio.loop,true);assert.equal(audio.volume,.24);
  await nodes.musicToggle.handlers.click();assert.equal(audio.paused,false);assert.equal(nodes.musicToggle.textContent,'Pause music');
  nodes.musicVolume.value='50';nodes.musicVolume.handlers.input();assert.equal(audio.volume,.5);assert.equal(saved.get('btcMusicVolume'),'50');
  await nodes.musicToggle.handlers.click();assert.equal(audio.paused,true);assert.equal(nodes.musicToggle.textContent,'Play music');
  assert.ok(fs.statSync(path.join(__dirname,'..','assets','classical-focus.mp3')).size>10000);
});
