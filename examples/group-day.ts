import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { league, packet, second, starting } from './sample.js';

const folder=await mkdtemp(join(tmpdir(),'pitch-day-'));
const paths=Object.fromEntries(['schedule','first','second','partial','broken','archive','report'].map(x=>[x,join(folder,x)]));
function run(args:string[],expected=0) {
  const result=spawnSync(process.execPath,['dist/src/main.js',...args],{encoding:'utf8',timeout:8000});
  if (result.error) {
    throw result.error;
  }
  assert.equal(result.status,expected,result.stdout+'\n'+result.stderr);
  return JSON.parse(result.status===1 ? result.stderr : result.stdout);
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
  console.log(JSON.stringify({ validation:approved.matches,score:replay.score,leader:saved.standings[0].team,
    stillScheduled:saved.coverage[0].pending }));
} finally {
  await rm(folder,{recursive:true,force:true});
}
