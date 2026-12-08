import type { Action, DecodedMatch } from '../bundle/match.js';
import { MatchError } from '../bundle/wire.js';
import { roster, type Fixture, type League, type Player, type Team } from './register.js';

type MatchPhase = 'scheduled' | 'first' | 'interval' | 'second' | 'finished';
type Pair<T> = [T,T];

interface Squad {
  team: Team;
  active: Set<number>;
  used: Set<number>;
  cautions: Map<number,number>;
  released: Set<number>;
  substitutions: number;
}

export interface Lineup {
  team: string;
  active: number[];
  used: number[];
  released: number[];
  substitutions: number;
}

export interface EventView {
  action: Action;
  phase: MatchPhase;
  score: Pair<number>;
  team?: string;
  player?: string;
  outgoing?: string;
  incoming?: string;
  awarded?: string;
}

export interface MatchView {
  fixture: string;
  fingerprint: string;
  device: string;
  serial: number;
  phase: MatchPhase;
  lastSecond: number;
  halfScore: Pair<number> | null;
  score: Pair<number>;
  lineups: Pair<Lineup>;
  events: EventView[];
}

function squad(team: Team, starters: number[]): Squad {
  return { team,active:new Set(starters),used:new Set(starters),cautions:new Map(),released:new Set(),
    substitutions:0 };
}

function active(squad: Squad, number: number): Player {
  const player = squad.team.sheet.find(p=>p.jersey===number);
  if (!player || !squad.active.has(number)) {
    throw new MatchError('rules',`jersey ${number} is not active for ${squad.team.id}`);
  }
  return player;
}

function switchPlayers(squad: Squad, out: number, into: number, limit: number) {
  const outgoing = active(squad,out);
  const incoming = squad.team.sheet.find(p=>p.jersey===into && p.eligible);
  if (!incoming || squad.used.has(into)) {
    throw new MatchError('rules',`jersey ${into} cannot enter for ${squad.team.id}`);
  }
  if (squad.substitutions >= limit) {
    throw new MatchError('rules',`substitution limit reached for ${squad.team.id}`);
  }
  squad.active.delete(out);
  squad.active.add(into);
  squad.used.add(into);
  squad.substitutions += 1;
  return { team:squad.team.id, outgoing:outgoing.id, incoming:incoming.id };
}

function penalize(squad: Squad, actor: number, penalty: 'yellow' | 'red'): Player {
  const player = active(squad,actor);
  const count = (squad.cautions.get(actor) ?? 0) + 1;
  if (penalty === 'yellow') {
    squad.cautions.set(actor,count);
  }
  if (penalty === 'red' || count === 2) {
    squad.active.delete(actor);
    squad.released.add(actor);
  }
  return player;
}

function lineup(team: Squad): Lineup {
  const order = (items: Set<number>) => [...items].sort((a,b)=>a-b);
  return { team:team.team.id,active:order(team.active),used:order(team.used),
    released:order(team.released),substitutions:team.substitutions };
}

function playPhase(phase: MatchPhase): void {
  if (phase !== 'first' && phase !== 'second') {
    throw new MatchError('rules','action requires an active half');
  }
}

export function play(league: League, fixture: Fixture, packet: DecodedMatch): MatchView {
  if (fixture.id !== packet.match) {
    throw new MatchError('rules','bundle is for another fixture');
  }
  const squads: Pair<Squad> = [
    squad(roster(league,fixture.home),fixture.selections[0]),
    squad(roster(league,fixture.away),fixture.selections[1]),
  ];
  let phase: MatchPhase = 'scheduled';
  let halfScore: Pair<number> | null = null;
  const score: Pair<number> = [0,0];
  let lastSecond = 0;
  let resumeAt = 0;
  const events: EventView[] = [];
  for (const action of packet.actions) {
    if (action.sequence !== events.length + 1) {
      throw new MatchError('rules',`sequence must continue at ${events.length + 1}`);
    }
    if (action.second < lastSecond || action.second > fixture.maximum) {
      throw new MatchError('rules',`invalid clock at event ${action.sequence}`);
    }
    let facts: Partial<EventView> = {};
    switch (action.kind) {
      case 'start':
        if (phase !== 'scheduled' || action.second !== 0) {
          throw new MatchError('rules','match must start once at zero');
        }
        phase = 'first';
        break;
      case 'half':
        if (phase !== 'first' || action.second < fixture.half) {
          throw new MatchError('rules','half-time is out of sequence');
        }
        halfScore = [...score];
        phase = 'interval';
        break;
      case 'resume':
        if (phase !== 'interval' || lastSecond !== action.second) {
          throw new MatchError('rules','second half must resume at interval clock');
        }
        resumeAt = action.second;
        phase = 'second';
        break;
      case 'finish':
        if (phase !== 'second' || action.second < resumeAt + fixture.half) {
          throw new MatchError('rules','completion is out of sequence');
        }
        phase = 'finished';
        break;
      case 'goal': {
        playPhase(phase);
        const origin = action.side === 'home' ? 0 : 1;
        const player = active(squads[origin],action.actor);
        const credited = action.own ? 1 - origin : origin;
        score[credited] += 1;
        facts = { team:squads[origin].team.id,player:player.id,awarded:squads[credited].team.id };
        break;
      }
      case 'substitute':
        if (phase !== 'interval') {
          playPhase(phase);
        }
        facts = switchPlayers(squads[action.side === 'home' ? 0 : 1],action.out,action.into,fixture.substitutions);
        break;
      case 'card': {
        playPhase(phase);
        const team = squads[action.side === 'home' ? 0 : 1];
        const player = penalize(team,action.actor,action.card);
        facts = { team:team.team.id,player:player.id };
        break;
      }
      case 'remark':
        if (phase === 'scheduled' || phase === 'finished') {
          throw new MatchError('rules','remark requires an open match');
        }
        break;
    }
    if (phase === 'interval' && action.second !== lastSecond && action.kind !== 'half') {
      throw new MatchError('rules','interval actions must keep the match clock stopped');
    }
    lastSecond = action.second;
    events.push({ action,phase,score:[...score],...facts });
  }
  if (phase === 'scheduled') {
    throw new MatchError('rules','match bundle is missing its start event');
  }
  return { fixture:fixture.id,device:packet.recorder,serial:packet.serial,fingerprint:packet.fingerprint,
    phase,lastSecond,halfScore,score,lineups:[lineup(squads[0]),lineup(squads[1])],events };
}
