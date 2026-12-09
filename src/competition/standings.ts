import type { Fixture, League } from './register.js';
import type { MatchView } from './play.js';

export interface Ranking {
  team: string;
  name: string;
  group: string;
  rank: number;
  played: number;
  won: number;
  drawn: number;
  lost: number;
  for: number;
  against: number;
  difference: number;
  points: number;
  sources: string[];
}

interface FixtureResult {
  fixture: Fixture;
  report: MatchView;
}

function gain(own: number, opposing: number): number {
  return own === opposing ? 1 : own > opposing ? 3 : 0;
}

function update(row: Ranking, own: number, opposing: number, match: string): void {
  row.played += 1;
  row.won += Number(own > opposing);
  row.drawn += Number(own === opposing);
  row.lost += Number(own < opposing);
  row.for += own;
  row.against += opposing;
  row.difference = row.for - row.against;
  row.points += gain(own,opposing);
  row.sources.push(match);
}

function results(league: League, matchReports: Map<string,MatchView>): FixtureResult[] {
  const complete: FixtureResult[] = [];
  for (const fixture of league.fixtures) {
    const report = matchReports.get(fixture.id);
    // A finished match whose scoring evidence is damaged stays visible in the
    // technical briefing but cannot award confirmed group points.
    if (report?.phase === 'finished' && report.scoreConfirmed) {
      complete.push({ fixture,report });
    }
  }
  return complete;
}

export function standings(league: League, matchReports: Map<string,MatchView>): Ranking[] {
  const rankings: Ranking[] = league.teams.map(team=>({
    team:team.id,name:team.name,group:team.group,rank:0,played:0,won:0,drawn:0,lost:0,
    for:0,against:0,difference:0,points:0,sources:[],
  }));
  const rows = new Map(rankings.map(r=>[r.team,r]));
  for (const {fixture,report} of results(league,matchReports)) {
    const [home,away] = report.score;
    update(rows.get(fixture.home)!,home,away,fixture.id);
    update(rows.get(fixture.away)!,away,home,fixture.id);
  }
  rankings.sort((left,right) => left.group.localeCompare(right.group) || right.points-left.points ||
    right.difference-left.difference || right.for-left.for || left.team.localeCompare(right.team));
  const positions = new Map<string,number>();
  for (const row of rankings) {
    row.rank = (positions.get(row.group) ?? 0) + 1;
    positions.set(row.group,row.rank);
  }
  return rankings;
}

export function groupCoverage(league: League, reports: Map<string,MatchView>) {
  const groups = new Map<string,{ group:string; total:number; pending:string[]; ongoing:string[]; final:string[]; blocked:string[] }>();
  const identifiers = new Map(league.teams.map(t=>[t.id,t.group]));
  for (const team of league.teams) {
    if (!groups.has(team.group)) {
      groups.set(team.group,{group:team.group,total:0,pending:[],ongoing:[],final:[],blocked:[]});
    }
  }
  for (const fixture of league.fixtures) {
    const info = groups.get(identifiers.get(fixture.home)!)!;
    const view = reports.get(fixture.id);
    info.total += 1;
    if (view?.phase === 'finished' && view.scoreConfirmed) {
      info.final.push(fixture.id);
    } else if (view?.phase === 'finished') {
      info.blocked.push(fixture.id);
    } else if (view) {
      info.ongoing.push(fixture.id);
    } else {
      info.pending.push(fixture.id);
    }
  }
  return [...groups.values()].sort((a,b)=>a.group.localeCompare(b.group))
    .map(info=>({...info,allFinal:info.final.length===info.total && info.total>0}));
}
