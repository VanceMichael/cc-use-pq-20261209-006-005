import assert from 'node:assert/strict';
import { test } from 'node:test';
import { first, league, packet, reviewed, second, starting, third } from '../examples/sample.js';
import { type Action } from '../src/bundle/match.js';
import { parseLeague } from '../src/competition/register.js';
import { audit, compareGroups, matchTimeline } from '../src/desk/ledger.js';
import { benchEvidence, discipline, leadWindows, teamReview } from '../src/desk/summary.js';
import { qualification } from '../src/desk/qualification.js';
import { scoreAt, technical } from '../src/desk/technical.js';
import { checkReport, groupEvidence, manifest } from '../src/desk/provenance.js';

test('league validation catches conflicting player identity, invalid roster and ineligible starter',()=>{
  const roster=structuredClone(league);
  roster.teams[1].sheet[0].id=roster.teams[0].sheet[0].id;
  assert.throws(()=>parseLeague(roster),/identifier across teams/);
  const duplicate=structuredClone(league);
  duplicate.teams[1].sheet[1].jersey=1;
  assert.throws(()=>parseLeague(duplicate),/duplicate jersey/);
  const starter=structuredClone(league);
  starter.fixtures[0].selections[0]=[1,2,6];
  assert.throws(()=>parseLeague(starter),/starter 6 is unavailable/);
  const shape=structuredClone(league);
  shape.fixtures[0].selections[0]=[1,2,3,4];
  assert.throws(()=>parseLeague(shape),/equal numbers/);
});

test('only scheduled same-group fixtures and their registered devices contribute',()=>{
  const different=structuredClone(league);
  different.teams[0].group='b';
  assert.throws(()=>audit(different,[]),/same group/);
  const repeated=structuredClone(league);
  repeated.fixtures[1]={...repeated.fixtures[0],id:'duplicate'};
  assert.throws(()=>audit(repeated,[]),/fixture pair/);
  assert.throws(()=>audit(league,[packet({...first,recorder:'unregistered'})]),/cannot deliver/);
  assert.throws(()=>audit(league,[packet({...first,match:'unscheduled'})]),/not scheduled/);
  assert.equal(audit(league,[packet()]).matches[0].fixture,first.match);
});

test('a valid first half does not affect the group standings until finish',()=>{
  const progress=audit(league,[packet(starting())]);
  const final=audit(league,[packet()]);
  assert.equal(progress.matches[0].phase,'interval');
  assert.deepEqual(progress.matches[0].halfScore,[1,0]);
  assert.ok(progress.standings.every(row=>row.played===0));
  assert.deepEqual(progress.coverage[0].ongoing,['creek-bay']);
  assert.deepEqual(final.coverage[0].final,['creek-bay']);
  const row=final.standings.find(team=>team.team==='creek');
  assert.equal(row?.played,1);
  assert.equal(row?.points,3);
  assert.deepEqual(row?.sources,['creek-bay']);
});

test('record time, start, half, resume and finish are checked against the declared fixture',()=>{
  const modified=structuredClone(first);
  modified.actions[1].sequence=9;
  assert.throws(()=>audit(league,[packet(modified)]),/sequence must continue at 2/);
  modified.actions[1].sequence=2;
  modified.actions[0].second=1;
  assert.throws(()=>audit(league,[packet(modified)]),/start once at zero/);
  modified.actions[0].second=0;
  modified.actions[3].second=299;
  assert.throws(()=>audit(league,[packet(modified)]),/half-time is out of sequence/);
  modified.actions[3].second=310;
  modified.actions[5].second=311;
  assert.throws(()=>audit(league,[packet(modified)]),/resume at interval clock/);
  modified.actions[5].second=310;
  modified.actions[9].second=609;
  assert.throws(()=>audit(league,[packet(modified)]),/completion is out of sequence/);
});

test('wrong active jersey in a goal or substitution is rejected without a derived result',()=>{
  const changed=structuredClone(first);
  changed.actions[6]={ sequence:7,second:354,kind:'goal',side:'home',actor:1,own:false };
  assert.throws(()=>audit(league,[packet(changed)]),/jersey 1 is not active/);
  changed.actions[6]=first.actions[6];
  changed.actions[4]={ sequence:5,second:310,kind:'substitute',side:'home',out:1,into:6 };
  assert.throws(()=>audit(league,[packet(changed)]),/jersey 6 cannot enter/);
  changed.actions[4]={ sequence:5,second:310,kind:'substitute',side:'home',out:1,into:2 };
  assert.throws(()=>audit(league,[packet(changed)]),/jersey 2 cannot enter/);
  const restricted=structuredClone(league);
  restricted.fixtures[0].substitutions=0;
  assert.throws(()=>audit(restricted,[packet()]),/substitution limit/);
});

test('half-time substitutions, own goal attribution and dismissal share one admitted timeline',()=>{
  const result=audit(league,[packet()]);
  const played=result.matches[0];
  assert.deepEqual(played.score,[2,1]);
  assert.deepEqual(played.lineups[0].active,[2,3,4]);
  assert.deepEqual(played.lineups[1].released,[2]);
  assert.equal(played.events[4].incoming,'creek-4');
  assert.equal(played.events[7].awarded,'bay');
  const bench=benchEvidence(result,'creek');
  assert.equal(bench.fixtures[0].exchanges[0].phase,'interval');
  assert.equal(bench.fixtures[0].exchanges[0].out,'creek-1');
  const points=technical(league,played).players.find(p=>p.player==='creek-4');
  assert.equal(points?.minutesOnSeconds,300);
  assert.equal(points?.goals,1);
  assert.equal(points?.starts,false);
});

test('a sent-off player cannot re-enter or score after disciplinary action',()=>{
  const changed=structuredClone(first);
  changed.actions[9]={ kind:'goal',side:'away',actor:2,own:false,sequence:10,second:589 };
  assert.throws(()=>audit(league,[packet(changed)]),/jersey 2 is not active/);
  const progress=structuredClone(first);
  progress.actions[2]={ kind:'card',side:'away',actor:2,card:'red',sequence:3,second:155 };
  progress.actions.splice(8,1);
  progress.actions[8].sequence=9;
  const valid=audit(league,[packet(progress)]);
  const row=discipline(valid,'a').records[0];
  assert.equal(row.dismissals[0].cause,'red');
  assert.equal(row.dismissals[0].sequence,3);
});

test('identical copies are idempotent, while matching serial or fixture with other bytes is not',()=>{
  const valid=packet();
  const duplicated=audit(league,[valid,valid]);
  assert.equal(duplicated.duplicates,1);
  assert.equal(duplicated.matches.length,1);
  assert.equal(duplicated.standings[0].points,3);
  assert.throws(()=>audit(league,[valid,packet(starting())]),/device serial/);
  assert.throws(()=>audit(league,[valid,packet({...first,serial:5})]),/multiple distinct match logs/);
  assert.equal(duplicated.fingerprint,audit(league,[valid]).fingerprint);
});

test('field order cannot move the fingerprint, report or ranking source',()=>{
  const left=audit(league,[packet(),packet(second),packet(third)]);
  const other=structuredClone(league);
  other.teams.reverse();
  other.fixtures.reverse();
  other.teams[0].sheet.reverse();
  const right=audit(other,[packet(third),packet(second),packet()]);
  assert.deepEqual(right,left);
  assert.deepEqual(left.standings.map(row=>[row.team,row.points,row.played]),
    [['creek',4,2],['pine',4,2],['bay',0,2]]);
  const qualifiers=qualification(right,'a',1);
  assert.deepEqual(qualifiers.definite,['creek']);
  assert.equal(qualifiers.complete,true);
});

test('zero-score matches preserve qualification ties without alphabetical promotion',()=>{
  const full = [first,second,third].map(data=>packet({...data,actions:second.actions}));
  const result=audit(league,full);
  assert.deepEqual(result.standings.map(row=>row.points),[2,2,2]);
  assert.deepEqual(qualification(result,'a',1).definite,[]);
  assert.deepEqual(qualification(result,'a',1).tied,['bay','creek','pine']);
  assert.equal(qualification(result,'a',1).open,1);
  assert.deepEqual(qualification(result,'a',0).tied,[]);
  assert.throws(()=>qualification(result,'a',4),/qualification slots/);
});

test('comparing published previews exposes changed matches and real point deltas',()=>{
  const before=audit(league,[packet(starting()),packet(second)]);
  const final=audit(league,[packet(),packet(second)]);
  const change=compareGroups(before,final);
  assert.equal(change.sources.length,1);
  assert.equal(change.sources[0].fixture,'creek-bay');
  const winner=change.changes.find(r=>r.team==='creek');
  assert.equal(winner?.pointsDelta,3);
  assert.deepEqual(winner?.addedSources,['creek-bay']);
  assert.equal(qualification(before,'a',1).complete,false);
  assert.deepEqual(qualification(before,'a',1).pending,['creek-bay','bay-pine']);
  assert.deepEqual(compareGroups(before,before).changes,[]);
});

test('timeline keeps entry and exit score for clipped and empty queries',()=>{
  const report=audit(league,[packet()]);
  const subset=matchTimeline(report,'creek-bay',7,8);
  assert.deepEqual(subset.entryScore,[1,0]);
  assert.deepEqual(subset.exitScore,[2,1]);
  assert.deepEqual(subset.events.map(row=>row.action.sequence),[7,8]);
  assert.deepEqual(matchTimeline(report,'creek-bay',20,22).entryScore,[2,1]);
  const edge=scoreAt(report,'creek-bay',310);
  assert.equal(edge.phase,'second');
  assert.equal(edge.events.length,3);
  assert.throws(()=>scoreAt(report,'creek-bay',611),/look-up second/);
});

test('evidence separates temporary results, match-side totals and disciplinary source',()=>{
  const report=audit(league,[packet(),packet(starting(second,3))]);
  const group=groupEvidence(report,'a');
  assert.equal(group.matches.length,2);
  assert.equal(group.matches[0].scoringEvents.length,3);
  assert.equal(group.coverage.ongoing[0],second.match);
  const review=teamReview(report,league,'creek');
  assert.equal(review.goals.length,3);
  assert.equal(review.fixtures[1].result,null);
  assert.equal(discipline(report).records[0].dismissals[0].cause,'second-yellow');
  const intervals=leadWindows(report,league,'creek-bay');
  assert.equal(intervals.totals.level,34);
  assert.equal(intervals.totals.home,576);
  assert.equal(intervals.totals.away,0);
});

test('checking a report catches meaningful changes without rejecting object key order',()=>{
  const packets=[packet(),packet(second),packet()];
  const exact=audit(league,packets);
  const current=Object.fromEntries(Object.entries(exact).reverse());
  assert.equal(checkReport(current,league,packets).matches,true);
  const broken=structuredClone(exact);
  broken.standings[0].points+=1;
  assert.equal(checkReport(broken,league,packets).firstDifference,'report.standings[0].points');
  const list=manifest(league,packets);
  assert.equal(list.packets.length,2);
  assert.equal(list.packets[0].appearances,2);
});

test('cards from a still-open match remain in the preview but do not enter the group record',()=>{
  const report=audit(league,[packet(starting())]);
  const interim=discipline(report,'a');
  assert.deepEqual(interim.omitted,['creek-bay']);
  assert.deepEqual(interim.records,[]);
  assert.equal(report.matches[0].events[2].player,'bay-2');
  const after=discipline(audit(league,[packet()]),'a');
  assert.equal(after.omitted.length,0);
  assert.equal(after.records[0].warnings.length,2);
  assert.throws(()=>discipline(report,'unknown'),/group is unknown/);
});

test('the reviewed sample withdraws the overturned goal and retains the later own goal',()=>{
  const result=audit(league,[packet(reviewed)]);
  const match=result.matches[0];
  assert.deepEqual(match.score,[0,1]);
  assert.deepEqual(match.annulled,[2]);
  assert.equal(match.events[1].annulled,true);
  assert.equal(match.events[3].applied,undefined);
  // The surviving card still enters the disciplinary record.
  const cards=discipline(result,'a');
  assert.equal(cards.records[0].warnings.length,1);
  // Points follow the corrected scoreline: home lost the revised match.
  assert.equal(result.standings.find(r=>r.team==='creek')?.points,0);
  const review=result.matches[0].events.find(e=>e.action.kind==='review')!;
  assert.equal(review.reviewOutcome,'overturned');
  assert.equal(review.target,2);
});
