import {BLE,decodeSync,Reassembler,ImpactStream,statistics} from './core.js';
const $=id=>document.getElementById(id);
const state={device:null,server:null,chars:{},busy:false,epoch:0,mode:null,timer:null,
  assembler:new Reassembler(),stream:null,source:null,hits:[],started:null,warnings:new Set(),latest:null};
const fmt=(n,d=1)=>Number.isFinite(n)?n.toLocaleString('fr-FR',{maximumFractionDigits:d}):'—';
const set=(id,v)=>$(id).textContent=v;
function status(text,hint=''){set('statusText',text);set('hintText',hint);}
function warning(text){state.warnings.add(text);set('qualityText',[...state.warnings].join(' · '));}
function buttons(){
  $('scanBtn').disabled=state.busy||!!state.server?.connected;
  $('connectBtn').disabled=state.busy||!!state.server?.connected;
  $('disconnectBtn').disabled=state.busy||!state.server?.connected;
  $('newSessionBtn').disabled=state.busy||state.mode!=='modern';
}
function showView(name){
  $('homeView').classList.toggle('active',name==='home');
  $('measuresView').classList.toggle('active',name==='measures');
  $('showHomeBtn').classList.toggle('active-tab',name==='home');
  $('showMeasuresBtn').classList.toggle('active-tab',name==='measures');
  render();
}
function add(hits){
  for(const h of hits) {
    state.hits.push({...h,index:state.hits.length+1,timestamp:Date.now(),
      device:state.device.id,boot:state.source.boot});
    state.latest=state.hits.at(-1);
    if(['force','speed','power','energy'].some(k=>h[k]===null)) warning('Certaines mesures sont indisponibles ; moyennes calculées sur les valeurs valides.');
  }
  if(hits.length) render();
}
function notification(event){
  try {
    const hit=state.assembler.push(event.target.value);
    if(hit && state.stream) add(state.stream.receive(hit));
  } catch(error){warning('Paquet incomplet ou invalide : récupération automatique.');}
}
function cleanup(){
  ++state.epoch; clearTimeout(state.timer); state.timer=null;
  state.chars.event?.removeEventListener('characteristicvaluechanged',notification);
  state.chars={};state.server=null;state.mode=null;state.assembler=new Reassembler();
  buttons();
}
function disconnected(){cleanup();status('Déconnecté','Historique conservé. Cliquer sur « Connecter ».');}
async function scan(){
  if(state.busy)return;
  state.busy=true;buttons();
  try{
    if(!isSecureContext||!navigator.bluetooth) throw Error('Utiliser HTTPS et un navigateur compatible Web Bluetooth.');
    const device=await navigator.bluetooth.requestDevice({filters:[{name:BLE.name}],optionalServices:[BLE.service]});
    state.device?.removeEventListener('gattserverdisconnected',disconnected);
    state.device=device;device.addEventListener('gattserverdisconnected',disconnected);
    status('Appareil sélectionné','Cliquer sur « Connecter ».');
  }catch(e){status('Déconnecté',e.message);}
  finally{state.busy=false;buttons();}
}
function check(epoch){if(epoch!==state.epoch||!state.server?.connected)throw Error('Connexion interrompue');}
async function replay(epoch){
  const p=new DataView(new ArrayBuffer(8));p.setUint32(0,state.source.boot,true);p.setUint32(4,state.stream.cursor,true);
  await state.chars.sync.writeValueWithResponse(p);check(epoch);
}
function resetSession(meta){
  state.hits=[];state.started=performance.now();state.latest=null;state.warnings.clear();set('qualityText','');
  state.stream=new ImpactStream(meta.latest,meta.nowMs);state.assembler=new Reassembler();
  state.source={device:state.device.id,boot:meta.boot,faults:meta.faults};
  render();
}
function applyMeta(meta){
  if(meta.boot!==state.source.boot){
    warning('ESP32 redémarré : les impacts non récupérés avant le redémarrage sont indisponibles.');
    state.source={device:state.device.id,boot:meta.boot,faults:meta.faults};
    state.stream=new ImpactStream(0);state.assembler=new Reassembler();
  }
  if(meta.faults!==state.source.faults){warning('Le capteur signale une anomalie d’acquisition ; bilan potentiellement incomplet.');state.source.faults=meta.faults;}
  if(meta.oldest>state.stream.cursor+1){
    warning('Tampon dépassé : '+(meta.oldest-state.stream.cursor-1)+' impact(s) non récupérable(s).');
    add(state.stream.skipTo(meta.oldest));
  }
}
async function connect(){
  if(state.busy)return;
  if(!state.device){await scan();if(!state.device)return;}
  state.busy=true;cleanup();buttons();const epoch=state.epoch;
  try{
    status('Connexion…');state.server=await state.device.gatt.connect();check(epoch);
    const service=await state.server.getPrimaryService(BLE.service);check(epoch);
    const all=await service.getCharacteristics();check(epoch);
    for(const [name,uuid]of Object.entries(BLE))state.chars[name]=all.find(c=>c.uuid===uuid);
    if(state.chars.event&&state.chars.sync){
      // Establish an initial boundary, then subscribe, then request replay.
      const meta=decodeSync(await state.chars.sync.readValue());check(epoch);
      if(!state.source||state.source.device!==state.device.id)resetSession(meta);
      else applyMeta(meta);
      state.mode='modern';
      state.chars.event.addEventListener('characteristicvaluechanged',notification);
      await state.chars.event.startNotifications();check(epoch);
      await replay(epoch);
      status('Connecté','Notifications par impact · séance en cours');
    }else{
      state.mode='legacy';
      for(const k of ['force','interval','contact','count'])if(!state.chars[k])throw Error('Service PAO incomplet');
      status('Connecté · ancien firmware','Valeurs courantes uniquement ; installer le firmware mis à jour pour les séances.');
    }
    schedule(epoch,0);
  }catch(e){state.device?.gatt.disconnect();cleanup();status('Déconnecté',e.message);}
  finally{state.busy=false;buttons();}
}
function schedule(epoch,ms=2000){state.timer=setTimeout(()=>{state.flight=heartbeat(epoch);},ms);}
async function heartbeat(epoch){
  try{
    check(epoch);
    if(state.mode==='modern'){
      const meta=decodeSync(await state.chars.sync.readValue());check(epoch);applyMeta(meta);
      // Replay also acts as acknowledgement; no scalar polling builds session history.
      await replay(epoch);
    }else{
      const h={};
      for(const key of ['force','speed','power','energy','contact','interval','count']){
        const c=state.chars[key];h[key]=null;if(!c)continue;
        const v=await c.readValue();check(epoch);
        if(v.byteLength===4){const n=v.getFloat32(0,true);h[key]=Number.isFinite(n)?n:null;}
      }
      h.interval=h.interval===null?null:h.interval*1000;h.id=h.count;state.latest=h;render();
    }
    schedule(epoch,state.mode==='modern'?2000:750);
  }catch(e){if(epoch===state.epoch){state.device?.gatt.disconnect();cleanup();status('Déconnecté','Lecture interrompue. Cliquer sur « Connecter ».');}}
}
async function newSession(){
  if(state.busy||state.mode!=='modern')return;
  state.busy=true;buttons();
  const epoch=state.epoch;
  clearTimeout(state.timer);
  try {
    await state.flight; clearTimeout(state.timer); check(epoch);
    const meta=decodeSync(await state.chars.sync.readValue());check(epoch);
    resetSession(meta);await replay(epoch);schedule(epoch);
    status('Connecté','Nouvelle séance démarrée');
  } catch(e) {
    state.device?.gatt.disconnect();cleanup();status('Déconnecté',e.message);
  } finally {state.busy=false;buttons();}
}
function render(){
  const elapsed=state.started===null?0:Math.max(0,performance.now()-state.started);
  const s=statistics(state.hits,elapsed), h=state.latest||{};
  for(const [id,key,unit]of [['forceValue','force','u. étal.'],['speedValue','speed','m/s'],['powerValue','power','W*'],['energyValue','energy','J*'],['largeurValue','contact','ms']])set(id,fmt(h[key])+' '+unit);
  set('dureeValue',fmt(h.interval===null?null:h.interval/1000,3)+' s');set('impulsionsValue',fmt(h.id,0));
  set('summaryImpacts',s.count);set('summaryForce',fmt(s.last?.force,0));set('summaryAverageForce',fmt(s.force.mean));set('maxForce',fmt(s.force.max));
  const sec=Math.floor(elapsed/1000);set('summaryTime',String(Math.floor(sec/60)).padStart(2,'0')+':'+String(sec%60).padStart(2,'0'));
  set('summaryFrequency',fmt(s.cadence));
  for(const key of ['speed','power'])for(const kind of ['last','mean','max'])set(key+kind,fmt(kind==='last'?s.last?.[key]:s[key][kind]));
  set('energylast',fmt(s.last?.energy));set('energysum',fmt(s.energy.valid?s.energy.sum:null));
  const percent=Math.min(100,Math.max(0,(s.last?.force||0)/150*100));$('forceFill').style.width=percent+'%';$('forceMarker').style.left=percent+'%';
  drawGraph();
}
function drawGraph(){
  const metric=$('graphMetric').value;
  const units={force:'u. étal.',speed:'m/s',power:'W*'};
  const svg=$('impactGraph');svg.replaceChildren();
  const ns='http://www.w3.org/2000/svg';
  const node=(tag,attrs,text)=>{const el=document.createElementNS(ns,tag);for(const[k,v]of Object.entries(attrs))el.setAttribute(k,v);if(text)el.textContent=text;svg.append(el);return el;};
  // Bound SVG cost while retaining all impacts in the session/statistics.
  const hits=state.hits.slice(-200),values=hits.map(h=>h[metric]).filter(Number.isFinite);
  const max=Math.max(1,...values);
  node('text',{x:4,y:14,fill:'currentColor','font-size':11},fmt(max)+' '+units[metric]);
  node('path',{d:'M 35 22 V 123 H 298',fill:'none',stroke:'currentColor','stroke-opacity':.25});
  let path='',open=false;
  hits.forEach((h,i)=>{
    if(!Number.isFinite(h[metric])){open=false;return;}
    const x=35+i/Math.max(1,hits.length-1)*263,y=123-h[metric]/max*95;
    path+=(open?' L ':' M ')+x+' '+y;open=true;
    node('circle',{cx:x,cy:y,r:2,fill:'currentColor'});
  });
  node('path',{d:path,fill:'none',stroke:'currentColor','stroke-width':2});
  node('text',{x:35,y:143,fill:'currentColor','font-size':10},hits.length?`Coups ${hits[0].index}–${hits.at(-1).index}`:'Aucun impact dans la séance');
}
$('scanBtn').onclick=scan;$('connectBtn').onclick=connect;
$('disconnectBtn').onclick=()=>state.device?.gatt.disconnect();$('newSessionBtn').onclick=newSession;
$('showHomeBtn').onclick=()=>showView('home');$('showMeasuresBtn').onclick=()=>showView('measures');$('backToHomeBtn').onclick=()=>showView('home');
$('graphMetric').onchange=drawGraph;
setInterval(render,1000);buttons();render();
if('serviceWorker'in navigator)window.addEventListener('load',()=>navigator.serviceWorker.register('./sw.js').catch(()=>warning('Mode hors ligne indisponible.')));
