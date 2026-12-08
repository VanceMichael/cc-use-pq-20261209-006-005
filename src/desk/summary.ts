import { key, MatchError } from '../bundle/wire.js';
import type { MatchView } from '../competition/play.js';
import { fixtureFor, parseLeague, type League } from '../competition/register.js';
import type { LedgerReport } from './ledger.js';

interface MatchEvidence {
  fixture:string;
  sequence:number;
  second:number;
  digest:string;
}

interface CautionRecord {
  team:string;
  player:string;
  warnings:MatchEvidence[];
  dismissals:(MatchEvidence & { cause:'second-yellow'|'red' })[];
}

function evidence(match:MatchView,index:number):MatchEvidence {
  const { action }=match.events[index];
  return {fixture:match.fixture,sequence:action.sequence,second:action.second,digest:match.fingerprint};
}

export function discipline(report:LedgerReport,group?:string) {
  if (group!==undefined && !report.coverage.some(row=>row.group===key(group,'group'))) {
    throw new MatchError('not-found','discipline group is unknown');
  }
  const permitted=new Set(report.standings.filter(row=>group===undefined || row.group===group).map(row=>row.team));
  const recorded=new Map<string,CautionRecord>();
  const omitted:string[]=[];
  for (const match of report.matches) {
    if (match.phase!=='finished') {
      if (match.lineups.some(side=>permitted.has(side.team))) {
        omitted.push(match.fixture);
      }
      continue;
    }
    const cautions=new Set<string>();
    for (const [index,view] of match.events.entries()) {
      if (view.action.kind!=='card' || !view.player || !view.team || !permitted.has(view.team)) {
        continue;
      }
      const id=view.team+'/'+view.player;
      let record=recorded.get(id);
      if (!record) {
        record={ team:view.team,player:view.player,warnings:[],dismissals:[] };
        recorded.set(id,record);
      }
      const detail=evidence(match,index);
      if (view.action.card==='yellow') {
        record.warnings.push(detail);
        if (cautions.has(id)) {
          record.dismissals.push({...detail,cause:'second-yellow'});
        }
        cautions.add(id);
      } else {
        record.dismissals.push({...detail,cause:'red'});
      }
    }
  }
  return { report:report.fingerprint,records:[...recorded.values()].sort((a,b)=>
    a.team.localeCompare(b.team)||a.player.localeCompare(b.player)),omitted };
}

interface GoalDetail {
  fixture:string;
  score:[number,number];
  second:number;
  sequence:number;
  benefited:string;
  own:boolean;
}

function collectGoals(report:LedgerReport,league:League,team:string):GoalDetail[] {
  const fixtures=new Set(league.fixtures.filter(r=>r.home===team||r.away===team).map(r=>r.id));
  return report.matches.filter(match=>fixtures.has(match.fixture) && match.phase==='finished')
    .flatMap(match=>match.events.flatMap(view=>{
      const action=view.action;
      return action.kind==='goal' ? [{ fixture:match.fixture,score:view.score,second:action.second,
        sequence:action.sequence,benefited:view.awarded!,own:action.own }] : [];
    }));
}

export function teamReview(report:LedgerReport,catalogue:unknown,teamValue:string) {
  const league=parseLeague(catalogue);
  const team=key(teamValue,'team');
  const row=report.standings.find(r=>r.team===team);
  if (!row) {
    throw new MatchError('not-found',`team ${team} does not occur in report`);
  }
  const reported=new Map(report.matches.map(m=>[m.fixture,m]));
  const scheduled=league.fixtures.filter(f=>f.home===team||f.away===team);
  const fixtures=scheduled.map(f=>{
    const found=reported.get(f.id);
    const index=f.home===team?0:1;
    return { fixture:f.id,opponent:index===0?f.away:f.home,atHome:index===0,
      result:found?.phase==='finished' ? [found.score[index],found.score[1-index]] : null,
      stage:found?.phase ?? 'scheduled',evidence:found?.fingerprint ?? null };
  });
  return { team,row,source:report.fingerprint,fixtures,goals:collectGoals(report,league,team) };
}

interface Progression {
  start:number;
  ended:number;
  home:[number,number];
  duration:number;
}

export function leadWindows(report:LedgerReport,catalogue:unknown,fixtureValue:string) {
  const league=parseLeague(catalogue);
  const fixture=fixtureFor(league,key(fixtureValue,'fixture'));
  const match=report.matches.find(row=>row.fixture===fixture.id);
  if (!match) {
    throw new MatchError('not-found','match does not yet have accepted evidence');
  }
  const segments:Progression[]=[];
  let cursor=0;
  let active=false;
  let current:[number,number]=[0,0];
  for (const {action,score} of match.events) {
    if (active && action.second>cursor) {
      const prior=segments.at(-1);
      const same=prior && prior.ended===cursor && prior.home[0]===current[0] && prior.home[1]===current[1];
      if (same) {
        prior.ended=action.second;
        prior.duration=action.second-prior.start;
      } else {
        segments.push({start:cursor,ended:action.second,home:current,duration:action.second-cursor});
      }
    }
    cursor=action.second;
    if (action.kind==='start'||action.kind==='resume') {
      active=true;
    } else if (action.kind==='half'||action.kind==='finish') {
      active=false;
    }
    current=score;
  }
  const totals={home:0,away:0,level:0};
  for (const piece of segments) {
    const [a,b]=piece.home;
    totals[a===b?'level':a>b?'home':'away']+=piece.duration;
  }
  return { fixture:fixture.id,source:match.fingerprint,teams:[fixture.home,fixture.away],segments,totals };
}

export function benchEvidence(report:LedgerReport,idValue:string) {
  const id=key(idValue,'team');
  if (!report.standings.some(row=>row.team===id)) {
    throw new MatchError('not-found',`team ${id} does not occur in report`);
  }
  return {
    team:id,
    source:report.fingerprint,
    fixtures:report.matches.flatMap(match=>{
      const selection=match.lineups.find(row=>row.team===id);
      if (!selection) {
        return [];
      }
      const exchanges=match.events.flatMap(view=>{
        const event=view.action;
        if (view.team!==id || event.kind!=='substitute') {
          return [];
        }
        return [{ phase:view.phase,sequence:event.sequence,second:event.second,out:view.outgoing,
          into:view.incoming,score:view.score }];
      });
      return [{ fixture:match.fixture,phase:match.phase,packet:match.fingerprint,remainingOnPitch:selection.active,
        dismissed:selection.released,exchanges }];
    }),
  };
}
