import { MatchError, int } from '../bundle/wire.js';
import type { LedgerReport } from './ledger.js';
import type { EventView, MatchView } from '../competition/play.js';
import { fixtureFor, parseLeague, roster } from '../competition/register.js';

interface PlayerStat {
  player: string;
  team: string;
  minutesOnSeconds: number;
  goals: number;
  ownGoals: number;
  yellow: number;
  red: number;
  starts: boolean;
}

interface TeamView {
  playerStats: Map<string,PlayerStat>;
  active: Map<string,number>;
  cautioned: Set<string>;
}

function enter(side: TeamView, player: string, team: string, second: number, starts: boolean): void {
  side.active.set(player,second);
  side.playerStats.set(player,{ player,team,minutesOnSeconds:0,goals:0,ownGoals:0,yellow:0,red:0,starts });
}

function leave(side: TeamView, player: string, second: number): void {
  const since = side.active.get(player);
  const stat = side.playerStats.get(player);
  if (since === undefined || !stat) {
    throw new Error('admitted action refers to an inactive player');
  }
  stat.minutesOnSeconds += second-since;
  side.active.delete(player);
}

function record(side: TeamView, view: EventView): void {
  const {action} = view;
  const second = action.second;
  if (action.kind === 'substitute') {
    leave(side,view.outgoing!,second);
    enter(side,view.incoming!,view.team!,second,false);
  } else if (action.kind === 'goal') {
    if (view.annulled) {
      return;
    }
    const stat = side.playerStats.get(view.player!)!;
    if (action.own) {
      stat.ownGoals += 1;
    } else {
      stat.goals += 1;
    }
  } else if (action.kind === 'card') {
    const stat = side.playerStats.get(view.player!)!;
    if (view.annulled) {
      // An overturned sanction leaves no yellow/red on the player's record.
      return;
    }
    if (action.card === 'yellow') {
      stat.yellow += 1;
    }
    if (action.card === 'red' || side.cautioned.has(view.player!)) {
      stat.red += 1;
      leave(side,view.player!,second);
    } else {
      side.cautioned.add(view.player!);
    }
  } else if (action.kind === 'review') {
    if (view.annulled && view.reactivated) {
      // Reinstate a player sent off by a card the referee later overturned.
      side.active.set(view.reactivated,second);
      side.cautioned.delete(view.reactivated);
    }
  }
}

export function technical(catalogue: unknown, match: MatchView) {
  const league = parseLeague(catalogue);
  const fixture = fixtureFor(league,match.fixture);
  const views = new Map<string,TeamView>();
  [fixture.home,fixture.away].forEach((id,index)=>{
    const team = roster(league,id);
    const view: TeamView = {playerStats:new Map(),active:new Map(),cautioned:new Set()};
    for (const jersey of fixture.selections[index]) {
      enter(view,team.sheet.find(p=>p.jersey===jersey)!.id,id,0,true);
    }
    views.set(id,view);
  });
  for (const event of match.events) {
    if (event.team) {
      record(views.get(event.team)!,event);
    }
  }
  for (const view of views.values()) {
    for (const player of [...view.active.keys()]) {
      leave(view,player,match.lastSecond);
    }
  }
  return { fixture:fixture.id,fingerprint:match.fingerprint,phase:match.phase,
    verified:match.verified,scoreConfirmed:match.scoreConfirmed,
    disciplineConfirmed:match.disciplineConfirmed,remarkOnlyDamage:match.remarkOnlyDamage,
    annulled:match.annulled,defects:match.defects,
    players:[...views.values()].flatMap(x=>[...x.playerStats.values()]).sort((a,b)=>
      a.team.localeCompare(b.team)||a.player.localeCompare(b.player)) };
}

export function scoreAt(report: LedgerReport, match: string, value: number) {
  const source = report.matches.find(row=>row.fixture===match);
  if (!source) {
    throw new MatchError('not-found',`match ${match} does not have a report`);
  }
  const second = int(value,'look-up second',0,source.lastSecond);
  const current = source.events.findLast(row=>row.action.second<=second);
  return { fixture:source.fixture,source:source.fingerprint,second,
    phase:current?.phase ?? 'scheduled',score:current?.score ?? [0,0],
    scoreConfirmed:source.scoreConfirmed,defects:source.defects,
    events:source.events.filter(row=>row.action.second===second) };
}
