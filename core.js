export const BLE = Object.freeze({
  name: 'PAO_RJL_BLE', service: 'ab78170e-b521-4b20-a9b4-5ddda15d7def',
  force: 'afcddd98-855c-46c4-999e-db6d94000e5e',
  interval: '0bad9a60-4dac-4d2a-a7ad-e7084646ae0c',
  contact: '1b58f50a-0bc8-4662-8f54-a21390d9910d',
  count: '7c6bb376-7dc6-410d-a88f-f82681e6f02b',
  speed: '796e497d-f961-46a1-bd9b-f72401def072',
  power: '36ded575-543b-46ef-b92c-47cae5c2627c',
  energy: '173912dd-1e03-48d6-aa14-88cfeaab1b09',
  event: 'ef5b1001-9e8b-4af3-8df6-583d8fd43721',
  sync: 'ef5b1002-9e8b-4af3-8df6-583d8fd43721'
});
export function decodeImpact(v) {
  if (v.byteLength !== 32) throw Error('Paquet impact : taille incorrecte');
  const result = {id:v.getUint32(0,true), startMs:v.getUint32(28,true)};
  for (const [key, offset] of [['force',4],['speed',8],['power',12],['energy',16]]) {
    const n=v.getFloat32(offset,true);
    if (n<0 || n===Infinity || n===-Infinity) throw Error('Valeur impact incorrecte');
    result[key]=Number.isNaN(n) ? null : n;
  }
  for (const [key,offset] of [['contact',20],['interval',24]]) {
    const n=v.getUint32(offset,true); result[key]=n===0xffffffff ? null : n/1000;
  }
  if(!result.id) throw Error('Impact vide');
  return result;
}
export function decodeSync(v) {
  if(v.byteLength!==20) throw Error('Version de protocole incompatible');
  return Object.fromEntries(['boot','latest','oldest','faults','nowMs'].map((k,i)=>[k,v.getUint32(i*4,true)]));
}
export class Reassembler {
  constructor(){ this.parts=new Map(); }
  push(v) {
    if(v.byteLength<6 || v.getUint8(1)!==3) throw Error('Fragment invalide');
    const part=v.getUint8(0), id=v.getUint32(2,true);
    if(part>2 || v.byteLength!==(part===2?10:20) || !id) throw Error('Fragment invalide');
    let entry=this.parts.get(id);
    if(!entry) {entry={bytes:new Uint8Array(32),mask:0}; this.parts.set(id,entry);}
    entry.bytes.set(new Uint8Array(v.buffer,v.byteOffset+6,v.byteLength-6),part*14);
    entry.mask|=1<<part;
    if(this.parts.size>1024) this.parts.delete(this.parts.keys().next().value);
    if(entry.mask!==7) return null;
    this.parts.delete(id);
    const result=decodeImpact(new DataView(entry.bytes.buffer));
    if(result.id!==id) throw Error('Identifiant fragment incohérent');
    return result;
  }
}
export class ImpactStream {
  constructor(cursor=0,cutoff=null){this.cursor=cursor;this.cutoff=cutoff;this.pending=new Map();}
  receive(hit) {
    if(hit.id<=this.cursor) return [];
    this.pending.set(hit.id,hit);
    if(this.pending.size>1024) this.pending.delete(Math.max(...this.pending.keys()));
    return this.drain();
  }
  drain() {
    const ready=[];
    while(this.pending.has(this.cursor+1)) {
      const h=this.pending.get(++this.cursor); this.pending.delete(this.cursor);
      // Signed modular difference handles millis() wrap for sessions <24.8 days.
      if(this.cutoff===null || ((h.startMs-this.cutoff)|0)>=0) ready.push(h);
    }
    return ready;
  }
  skipTo(oldest){this.cursor=Math.max(this.cursor,oldest-1);return this.drain();}
}
export function statistics(hits,elapsedMs) {
  const n=hits.length;
  const r={count:n,elapsedMs,cadence:elapsedMs>=5000?n*60000/elapsedMs:null,last:hits.at(-1)||null};
  for(const key of ['force','speed','power','energy']) {
    const values=hits.map(h=>h[key]).filter(Number.isFinite);
    const sum=values.reduce((a,b)=>a+b,0);
    r[key]={valid:values.length,mean:values.length?sum/values.length:null,
      max:values.length?values.reduce((a,b)=>Math.max(a,b),0):null,sum};
  }
  return r;
}
