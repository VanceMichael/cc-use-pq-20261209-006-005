import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { first, league, packet, second, starting, third } from '../examples/sample.js';
import { encodeMatch, type MatchBundle } from '../src/bundle/match.js';
import { digest } from '../src/bundle/wire.js';
import { decodeArchive, encodeArchive } from '../src/bundle/archive.js';
import { boundedFile, saveResult } from '../src/desk/files.js';

function recheck(data:Buffer):Buffer {
  const body=data.subarray(0,-32);
  return Buffer.concat([body,digest(body)]);
}

function corruptRecordAt(bundle:MatchBundle,sequence:number,delta:number):Buffer {
  const original=encodeMatch(bundle);
  let offset=10+bundle.match.length+1+bundle.recorder.length+1+4+2;
  for (const action of bundle.actions) {
    const size=original.readUInt16LE(offset);
    const start=offset+2;
    const end=start+size;
    if (action.sequence===sequence) {
      original[Math.min(start+delta,end-1)]^=0xff;
      return recheck(original);
    }
    offset=end;
  }
  throw new Error(`sequence ${sequence} not found`);
}

async function workspace(t:TestContext) {
  const folder=await mkdtemp(join(tmpdir(),'pitch-ledger-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const paths=Object.fromEntries(['schedule','first','second','third','preview','archive','report','draft','edit'].map(
    name=>[name,join(folder,name)]));
  await writeFile(paths.schedule,JSON.stringify(league));
  await writeFile(paths.first,packet());
  await writeFile(paths.second,packet(second));
  await writeFile(paths.third,packet(third));
  await writeFile(paths.preview,packet(starting()));
  return {folder,...paths} as Record<string,string>;
}

function cli(args:string[],status=0) {
  const run=spawnSync(process.execPath,['dist/src/main.js',...args],{encoding:'utf8',timeout:7000});
  if (run.error) {
    throw run.error;
  }
  assert.equal(run.status,status,run.stdout+'\n'+run.stderr);
  return JSON.parse(status===1 ? run.stderr : run.stdout);
}

test('command help names the real offline ingest, inspection and verification paths',()=>{
  const help=cli(['--help']);
  assert.equal(help.usage,'npm start -- COMMAND');
  assert.ok(help.commands.includes('archive SCHEDULE ARCHIVE [BUNDLE...]'));
  assert.ok(help.commands.includes('check ARCHIVE REPORT'));
  assert.ok(help.commands.includes('players ARCHIVE MATCH'));
  assert.equal(cli(['review'],1).reason,'invalid');
  assert.equal(cli(['unknown'],1).reason,'invalid');
});

test('normal CLI archive, display, review and replay agree on the same byte evidence',async t=>{
  const f=await workspace(t);
  const built=cli(['archive',f.schedule,f.archive,f.first,f.second,f.first]);
  assert.equal(built.fixtures,2);
  assert.equal(built.bytes,(await readFile(f.archive)).length);
  const records=cli(['inventory',f.archive]);
  assert.equal(records.packets.length,2);
  const firstRecord=records.packets.find((row:{fixture:string})=>row.fixture==='creek-bay');
  assert.equal(firstRecord.appearances,2);
  assert.equal(firstRecord.bytes,(await readFile(f.first)).length);
  const output=cli(['review',f.archive,f.report]);
  const saved=JSON.parse(await readFile(f.report,'utf8'));
  assert.equal(saved.fingerprint,output.fingerprint);
  assert.equal(saved.duplicates,1);
  assert.equal(saved.matches[0].fingerprint,firstRecord.checksum);
  assert.deepEqual(saved.coverage[0].pending,['bay-pine']);
  assert.equal(cli(['check',f.archive,f.report]).matches,true);
});

test('invalid match bytes do not replace an earlier valid archive or cause points to disappear',async t=>{
  const f=await workspace(t);
  cli(['archive',f.schedule,f.archive,f.first,f.second]);
  const saved=await readFile(f.archive);
  const bad=join(f.folder,'truncated');
  await writeFile(bad,packet().subarray(0,-9));
  const result=cli(['archive',f.schedule,f.archive,bad,f.second],1);
  assert.equal(result.reason,'invalid');
  assert.match(result.error,/declared size/);
  assert.deepEqual(await readFile(f.archive),saved);
  assert.equal(cli(['group',f.archive,'a']).rows[0].points,4);
  const leftover=(await readdir(f.folder)).filter(name=>name.endsWith('.tmp'));
  assert.deepEqual(leftover,[]);
});

test('a verifiable report identifies the first incorrect point or malformed source',async t=>{
  const f=await workspace(t);
  cli(['archive',f.schedule,f.archive,f.first,f.second]);
  cli(['review',f.archive,f.report]);
  const saved=JSON.parse(await readFile(f.report,'utf8'));
  saved.matches[0].events[1].score=[8,0];
  await writeFile(f.report,JSON.stringify(saved));
  const data=cli(['check',f.archive,f.report],2);
  assert.equal(data.matches,false);
  assert.equal(data.firstDifference,'report.matches[0].events[1].score[0]');
  const broken=Buffer.from(await readFile(f.archive));
  broken[broken.length-1]^=4;
  await writeFile(f.archive,broken);
  assert.equal(cli(['review',f.archive,f.report],1).reason,'invalid');
  assert.equal(JSON.parse(await readFile(f.report,'utf8')).matches[0].events[1].score[0],8);
});

test('live preview, technical output and group qualification distinguish match status',async t=>{
  const f=await workspace(t);
  cli(['archive',f.schedule,f.archive,f.preview,f.second]);
  const board=cli(['group',f.archive,'a']);
  assert.deepEqual(board.coverage.ongoing,['creek-bay']);
  assert.deepEqual(board.coverage.final,['pine-creek']);
  assert.equal(board.rows.find((r:{team:string})=>r.team==='creek').played,1);
  const view=cli(['score-at',f.archive,'creek-bay','310']);
  assert.equal(view.phase,'interval');
  assert.deepEqual(view.score,[1,0]);
  assert.equal(cli(['qualify',f.archive,'a','1']).complete,false);
  const players=cli(['players',f.archive,'creek-bay']);
  assert.equal(players.players.find((r:{player:string})=>r.player==='creek-1').minutesOnSeconds,310);
  assert.equal(cli(['score-at',f.archive,'creek-bay','440'],1).reason,'invalid');
  assert.equal(cli(['group',f.archive,'unknown'],1).reason,'not-found');
});

test('timeline and rank comparison are usable after the last scheduled fixture closes',async t=>{
  const f=await workspace(t);
  cli(['archive',f.schedule,f.draft,f.preview,f.second]);
  cli(['archive',f.schedule,f.archive,f.first,f.second,f.third]);
  const changes=cli(['compare',f.draft,f.archive]);
  assert.equal(changes.sources.length,2);
  const qualifiers=cli(['qualify',f.archive,'a','1']);
  assert.equal(qualifiers.complete,true);
  assert.deepEqual(qualifiers.definite,['creek']);
  const timeline=cli(['timeline',f.archive,'creek-bay','7','9']);
  assert.deepEqual(timeline.entryScore,[1,0]);
  assert.deepEqual(timeline.exitScore,[2,1]);
  assert.equal(timeline.events.length,3);
  assert.equal(cli(['discipline',f.archive,'a']).records[0].player,'bay-2');
  assert.equal(cli(['lead',f.archive,'creek-bay']).totals.home,576);
  assert.equal(cli(['bench',f.archive,'creek']).fixtures[0].exchanges[0].sequence,5);
  assert.equal(cli(['team',f.archive,'creek']).fixtures.length,2);
});

test('editable log pack is byte stable and carries malformed inputs to the correct exit code',async t=>{
  const f=await workspace(t);
  const source=structuredClone(first);
  const body={...source,actions:source.actions.map(({sequence,...row})=>row)};
  await writeFile(f.draft,JSON.stringify(body));
  const created=cli(['pack',f.draft,f.edit]);
  assert.equal(created.bytes,packet().length);
  assert.deepEqual(await readFile(f.edit),packet());
  assert.equal(cli(['inspect',f.edit]).match,'creek-bay');
  await writeFile(f.draft,'{"parse": bad}');
  assert.equal(cli(['pack',f.draft,f.edit],1).reason,'invalid');
  assert.deepEqual(await readFile(f.edit),packet());
});

test('file helpers bound reads and finish or clean a staged replacement',async t=>{
  const f=await workspace(t);
  const initial=await boundedFile(f.first,packet().length);
  assert.deepEqual(initial,packet());
  await assert.rejects(boundedFile(f.first,initial.length-1),/exceeds its byte allowance/);
  await assert.rejects(boundedFile(f.folder,100),/regular file/);
  const directory=join(f.folder,'data-dir');
  await mkdir(directory);
  await assert.rejects(saveResult(directory,'new'));
  assert.ok((await readdir(f.folder)).every(name=>!name.endsWith('.tmp')));
  const archive=encodeArchive(league,[initial,packet(second)]);
  await saveResult(f.edit,archive);
  const verified=decodeArchive(await boundedFile(f.edit,archive.length));
  assert.equal(verified.packets.length,2);
  assert.equal(verified.fingerprint,archive.subarray(-32).toString('hex'));
});

test('quarantine classifies damaged segments and the briefing keeps provenance without confirmed points',async t=>{
  const f=await workspace(t);
  const help=cli(['--help']);
  assert.ok(help.commands.includes('quarantine ARCHIVE'));
  const damaged=corruptRecordAt(first,2,6);
  await writeFile(f.third,damaged);
  cli(['archive',f.schedule,f.archive,f.second,f.third]);
  const held=cli(['quarantine',f.archive]);
  assert.equal(held.quarantine.length,1);
  assert.equal(held.quarantine[0].fixture,'creek-bay');
  assert.equal(held.quarantine[0].defects[0].impact,'score');
  assert.equal(held.quarantine[0].repairedBy,null);
  const board=cli(['group',f.archive,'a']);
  assert.deepEqual(board.coverage.blocked,['creek-bay']);
  assert.equal(board.matches[0].scoreConfirmed,false);
  const briefing=cli(['players',f.archive,'creek-bay']);
  assert.equal(briefing.scoreConfirmed,false);
  assert.equal(briefing.defects[0].sequence,2);
  // Verified cards stay available even while the score is unconfirmed.
  const cards=cli(['discipline',f.archive,'a']);
  assert.equal(cards.records[0].player,'bay-2');
  assert.equal(cards.unconfirmed.length,0);
  // A repair packet on another device serial supersedes the quarantined data.
  await writeFile(f.edit,packet({...first,serial:33}));
  cli(['archive',f.schedule,f.archive,f.second,f.third,f.edit]);
  const repaired=cli(['quarantine',f.archive]);
  assert.notEqual(repaired.quarantine[0].repairedBy,null);
  const score=cli(['score-at',f.archive,'creek-bay','481']);
  assert.equal(score.scoreConfirmed,true);
  assert.deepEqual(score.score,[2,1]);
});

test('remark-only damage still admits the confirmed result and marks the optional gap',async t=>{
  const f=await workspace(t);
  const withRemark:MatchBundle={...first,actions:[
    ...first.actions.slice(0,3),
    {sequence:4,second:200,kind:'remark',text:'裁判附注'},
    ...first.actions.slice(3).map(a=>({...a,sequence:a.sequence+1})),
  ]};
  await writeFile(f.third,corruptRecordAt(withRemark,4,6));
  cli(['archive',f.schedule,f.archive,f.second,f.third]);
  const held=cli(['quarantine',f.archive]);
  assert.equal(held.quarantine[0].defects[0].impact,'remark');
  const board=cli(['group',f.archive,'a']);
  assert.equal(board.rows.find((r:{team:string})=>r.team==='creek').points,4);
  assert.deepEqual(board.coverage.final,['creek-bay','pine-creek']);
  const briefing=cli(['players',f.archive,'creek-bay']);
  assert.equal(briefing.remarkOnlyDamage,true);
  assert.equal(briefing.scoreConfirmed,true);
});
