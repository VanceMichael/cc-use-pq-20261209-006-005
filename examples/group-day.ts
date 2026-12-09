import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { league, packet, second, starting, first } from './sample.js';
import { encodeMatch, type MatchBundle } from '../src/bundle/match.js';
import { digest } from '../src/bundle/wire.js';

const folder=await mkdtemp(join(tmpdir(),'pitch-day-'));
const paths=Object.fromEntries(['schedule','first','second','partial','broken','archive','report',
  'remarkDamage','goalDamage','repair'].map(x=>[x,join(folder,x)]));
function run(args:string[],expected=0) {
  const result=spawnSync(process.execPath,['dist/src/main.js',...args],{encoding:'utf8',timeout:8000});
  if (result.error) {
    throw result.error;
  }
  assert.equal(result.status,expected,result.stdout+'\n'+result.stderr);
  return JSON.parse(result.status===1 ? result.stderr : result.stdout);
}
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

try {
  await writeFile(paths.schedule,JSON.stringify(league));
  await writeFile(paths.first,packet());
  await writeFile(paths.second,packet(second));
  await writeFile(paths.partial,packet(starting()));
  await writeFile(paths.broken,packet().subarray(0,-1));
  run(['archive',paths.schedule,paths.archive,paths.broken],1);
  run(['archive',paths.schedule,paths.archive,paths.first,paths.second]);
  run(['review',paths.archive,paths.report]);
  const saved=JSON.parse(await readFile(paths.report,'utf8'));
  const approved=run(['check',paths.archive,paths.report]);
  const replay=run(['score-at',paths.archive,'creek-bay','481']);
  assert.deepEqual(replay.score,[2,1]);
  assert.equal(approved.matches,true);
  assert.deepEqual(saved.standings.map((row:{team:string;points:number})=>[row.team,row.points]),
    [['creek',4],['pine',1],['bay',0]]);
  assert.equal(saved.coverage[0].allFinal,false);
  const proof=run(['bench',paths.archive,'creek']);
  assert.equal(proof.fixtures[0].exchanges[0].into,'creek-4');

  // Fault isolation, case 1: only an optional referee remark is damaged. The
  // confirmed result still goes through; quarantine classifies the impact.
  const withRemark:MatchBundle={...first,actions:[
    ...first.actions.slice(0,3),
    {sequence:4,second:200,kind:'remark',text:'裁判附注：现场确认无误'},
    ...first.actions.slice(3).map(a=>({...a,sequence:a.sequence+1})),
  ]};
  await writeFile(paths.remarkDamage,corruptRecordAt(withRemark,4,6));
  run(['archive',paths.schedule,paths.archive,paths.second,paths.remarkDamage]);
  const quarantineAfterRemark=run(['quarantine',paths.archive]);
  assert.equal(quarantineAfterRemark.quarantine[0].defects[0].impact,'remark');
  const board=run(['group',paths.archive,'a']);
  const creek=board.rows.find((r:{team:string})=>r.team==='creek');
  assert.equal(creek.points,4);
  assert.deepEqual(board.coverage.final,['creek-bay','pine-creek']);

  // Fault isolation, case 2: a scoring segment is damaged. The technical
  // briefing still comes out, but confirmed points cannot be displayed.
  await writeFile(paths.goalDamage,corruptRecordAt(first,2,6));
  run(['archive',paths.schedule,paths.archive,paths.second,paths.goalDamage]);
  const blocked=run(['quarantine',paths.archive]);
  const goalDefect=blocked.quarantine.flatMap((q:{defects:{impact:string}[]})=>q.defects)
    .find((d:{impact:string})=>d.impact==='score');
  assert.ok(goalDefect);
  const briefing=run(['players',paths.archive,'creek-bay']);
  assert.equal(briefing.scoreConfirmed,false);
  assert.equal(briefing.defects[0].impact,'score');
  // Cards in the same match were verified and remain queryable.
  const discipline=run(['discipline',paths.archive,'a']);
  assert.equal(discipline.records[0].player,'bay-2');

  // A correct later packet repairs the quarantined fixture; the damaged bytes
  // stay on record as a quarantine entry marked repairedBy the new source.
  await writeFile(paths.repair,packet({...first,serial:41}));
  run(['archive',paths.schedule,paths.archive,paths.second,paths.goalDamage,paths.repair]);
  const repaired=run(['quarantine',paths.archive]);
  assert.ok(repaired.quarantine.some((q:{repairedBy:string|null})=>q.repairedBy!==null));
  const restored=run(['score-at',paths.archive,'creek-bay','481']);
  assert.equal(restored.scoreConfirmed,true);
  assert.deepEqual(restored.score,[2,1]);

  console.log(JSON.stringify({
    validation:approved.matches,score:replay.score,leader:saved.standings[0].team,
    stillScheduled:saved.coverage[0].pending,
    remarkImpact:quarantineAfterRemark.quarantine[0].defects[0].impact,
    scoreBlocked:goalDefect.impact,
    repaired:repaired.quarantine.filter((q:{repairedBy:string|null})=>q.repairedBy).length,
  }));
} finally {
  await rm(folder,{recursive:true,force:true});
}
