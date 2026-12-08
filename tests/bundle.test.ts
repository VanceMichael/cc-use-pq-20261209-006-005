import assert from 'node:assert/strict';
import { test } from 'node:test';
import { first, league, packet, second } from '../examples/sample.js';
import { decodeMatch, encodeMatch, MAX_BUNDLE, type Action } from '../src/bundle/match.js';
import { decodeArchive, encodeArchive, MAX_ARCHIVE, readJson } from '../src/bundle/archive.js';
import { compileBundle } from '../src/bundle/import.js';
import { digest, MatchError, Reader, Writer } from '../src/bundle/wire.js';

const source=packet();
function fix(data:Buffer):Buffer {
  const body=data.subarray(0,-32);
  return Buffer.concat([body,digest(body)]);
}

function update(index:number,value:number):Buffer {
  const data=Buffer.from(source);
  data[index]=value;
  return fix(data);
}

const firstEvent=10+1+first.match.length+1+first.recorder.length+4+2;

test('binary round trip retains each event and exact fingerprint',()=>{
  const parsed=decodeMatch(source);
  const {fingerprint,...bundle}=parsed;
  assert.deepEqual(bundle,first);
  assert.equal(source.subarray(-32).toString('hex'),fingerprint);
  assert.equal(source.readUInt32LE(6),source.length-42);
  assert.deepEqual(encodeMatch(bundle),source);
  assert.notEqual(decodeMatch(packet(second)).fingerprint,fingerprint);
});

test('all proper prefixes are rejected as ordinary bounded parsing failures',()=>{
  for(let length=0;length<source.length;length+=1) {
    const candidate=source.subarray(0,length);
    assert.throws(()=>decodeMatch(candidate),(error:unknown)=>
      error instanceof MatchError && error.reason==='invalid',`prefix ${length}`);
  }
  assert.equal(decodeMatch(source).actions.length,10);
});

test('outer framing distinguishes magic, version, declared length, checksum and maximum bytes',()=>{
  assert.throws(()=>decodeMatch(update(0,0)),/magic/);
  assert.throws(()=>decodeMatch(update(4,8)),/version/);
  assert.throws(()=>decodeMatch(update(5,1)),/flags/);
  assert.throws(()=>decodeMatch(update(6,1)),/declared size/);
  const corrupted=Buffer.from(source);
  corrupted[40]^=4;
  assert.throws(()=>decodeMatch(corrupted),/checksum/);
  assert.throws(()=>decodeMatch(Buffer.concat([source,Buffer.of(0)])),/declared size/);
  assert.throws(()=>decodeMatch(Buffer.alloc(MAX_BUNDLE+1)),error=>
    error instanceof MatchError && error.reason==='capacity');
});

test('inner size and unknown record type are checked independently from the outer checksum',()=>{
  const tooShort=update(firstEvent,4);
  assert.throws(()=>decodeMatch(tooShort),/record byte count/);
  const overflow=Buffer.from(source);
  overflow.writeUInt16LE(630,firstEvent);
  assert.throws(()=>decodeMatch(fix(overflow)),/truncated field/);
  assert.throws(()=>decodeMatch(update(firstEvent+2,99)),/unknown match event/);
  assert.throws(()=>decodeMatch(update(firstEvent,6)),/unexpected bytes after final field/);
  assert.throws(()=>decodeMatch(update(firstEvent+3,0)),/sequence/);
});

test('small nested fields cannot violate their declared type or UTF-8 contract',()=>{
  const headerLength=10;
  assert.throws(()=>decodeMatch(update(headerLength,0)),/length/);
  assert.throws(()=>decodeMatch(update(headerLength+1,255)),/UTF-8/);
  const goal=firstEvent+7;
  assert.throws(()=>decodeMatch(update(goal+7,2)),/participant side/);
  assert.throws(()=>decodeMatch(update(goal+8,0)),/jersey/);
  assert.throws(()=>decodeMatch(update(goal+9,9)),/goal flags/);
  assert.equal(decodeMatch(source).actions[1].kind,'goal');
});

test('encoded multilingual remarks retain exact bytes and reject malformed text',()=>{
  const note:Action={ sequence:1,second:12,kind:'remark',text:'场边本地记号 ⚽' };
  const bytes=packet({...first,actions:[note]});
  assert.deepEqual(decodeMatch(bytes).actions,[note]);
  const damaged=Buffer.from(bytes);
  damaged[damaged.length-33]=255;
  assert.throws(()=>decodeMatch(fix(damaged)),/malformed UTF-8/);
  for(const text of ['', ' padded ', 'text\u0000', '子'.repeat(172)]) {
    assert.throws(()=>encodeMatch({...first,actions:[{...note,text}]}),/unsupported characters/);
  }
  assert.equal(decodeMatch(bytes).recorder,'field-one');
});

test('only supported numbers and payloads can be encoded',()=>{
  assert.throws(()=>encodeMatch({...first,serial:0}),/device serial/);
  assert.throws(()=>encodeMatch({...first,actions:[]}),/event count/);
  assert.throws(()=>encodeMatch({...first,match:'../odd'}),/lower-case/);
  const one:Action={sequence:1,second:12,kind:'remark',text:'a'.repeat(512)};
  const actions=Array.from({length:400},(_,i)=>({...one,sequence:i+1}));
  assert.throws(()=>encodeMatch({...first,actions}),/event budget/);
  assert.ok(encodeMatch({...first,actions:actions.slice(0,20)}).length>10_000);
});

test('synthetic fixed-seed bit changes always fail closed without affecting good input',()=>{
  let rng=27211;
  for(let i=0;i<190;i+=1) {
    rng=(Math.imul(rng,1664525)+1013904223)>>>0;
    const edited=Buffer.from(source);
    edited[rng%edited.length]^=1<<((rng>>>7)&7);
    assert.throws(()=>decodeMatch(edited),e=>e instanceof MatchError);
  }
  assert.equal(decodeMatch(source).actions.length,first.actions.length);
});

test('bounded cursor offsets remain correct after taking a nested record',()=>{
  const out=new Writer();
  out.u8(9);
  out.u16(260);
  out.u32(0xffffffff);
  out.reference('match-one','reference');
  const reader=new Reader(out.build(),42);
  assert.equal(reader.u8(),9);
  const inner=reader.sub(2);
  assert.equal(inner.u16(),260);
  inner.finish();
  assert.throws(()=>inner.u8(),e=>e instanceof MatchError && e.offset===45);
  assert.equal(reader.u32(),0xffffffff);
  assert.equal(reader.reference('reference'),'match-one');
  reader.finish();
});

test('editable log derives sequence from order and preserves existing compatible output',()=>{
  const draft=structuredClone(first);
  const editor={...draft,actions:draft.actions.map(({sequence,...action})=>action)};
  assert.deepEqual(compileBundle(editor),source);
  assert.throws(()=>compileBundle({...draft,actions:[{...draft.actions[0],sequence:2}]}),/written order/);
  assert.throws(()=>compileBundle({...draft,actions:[{kind:'goal',side:'away',second:9,actor:2}]}),/own goal/);
  assert.throws(()=>compileBundle({...draft,actions:[{kind:'card',side:'away',second:9,actor:2,card:'blue'}]}),/card type/);
  assert.throws(()=>compileBundle({...draft,actions:[{kind:'goal',side:'south',second:9,actor:2,own:false}]}),/participant side/);
  assert.throws(()=>compileBundle({...draft,actions:null}),/must be an array/);
});

test('archive is independent framing around the schedule and original match byte streams',()=>{
  const extra=packet(second);
  const full=encodeArchive(league,[source,extra,source]);
  const decoded=decodeArchive(full);
  assert.deepEqual(decoded.catalogue,league);
  assert.deepEqual(decoded.packets,[source,extra,source]);
  assert.equal(decoded.fingerprint,full.subarray(-32).toString('hex'));
  assert.deepEqual(decodeArchive(encodeArchive(league,[])).packets,[]);
  assert.throws(()=>decodeArchive(full.subarray(0,-1)),/archive checksum mismatch/);
  assert.throws(()=>decodeArchive(Buffer.alloc(MAX_ARCHIVE+1)),/maximum byte count/);
});

test('a recomputed outer checksum cannot bypass an archive member boundary',()=>{
  const full=encodeArchive(league,[source]);
  const size=full.readUInt32LE(8);
  full.writeUInt32LE(65536,12+size);
  assert.throws(()=>decodeArchive(fix(full)),/truncated field/);
  const excessive=encodeArchive(league,[source]);
  excessive.writeUInt16LE(514,6);
  assert.throws(()=>decodeArchive(fix(excessive)),/packet count/);
  const trailing=encodeArchive(league,[source]);
  trailing.writeUInt16LE(0,6);
  assert.throws(()=>decodeArchive(fix(trailing)),/unexpected bytes/);
  const junk=encodeArchive(league,[source]);
  junk[12]=255;
  assert.throws(()=>decodeArchive(fix(junk)),/malformed UTF-8/);
  assert.throws(()=>readJson(Buffer.from('{"missing":}'),'schedule'),/not JSON/);
});
