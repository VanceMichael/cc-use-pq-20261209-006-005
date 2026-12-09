import type { Action, DecodedMatch } from '../bundle/match.js';
import type { RecoveredMatch, SegmentDefect } from '../bundle/recover.js';
import { blocksDiscipline, blocksScore, remarkOnly } from '../bundle/recover.js';
import { MatchError } from '../bundle/wire.js';
import { roster, type Fixture, type League, type Player, type Team } from './register.js';

type MatchPhase = 'scheduled' | 'first' | 'interval' | 'second' | 'finished';
type Pair<T> = [T,T];

export type MatchPacket = DecodedMatch | RecoveredMatch;

interface Squad {
  team: Team;
  active: Set<number>;
  used: Set<number>;
  cautions: Map<number,number>;
  released: Set<number>;
  redCarded: Set<number>;
  substitutions: number;
}

export interface Lineup {
  team: string;
  active: number[];
  used: number[];
  released: number[];
  redCarded: number[];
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
  target?: number;
  reviewOutcome?: 'upheld' | 'overturned';
  annulled?: boolean;
  reactivated?: string;
  applied?: boolean;
  dismissing?: boolean;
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
  defects: SegmentDefect[];
  verified: boolean;
  scoreConfirmed: boolean;
  disciplineConfirmed: boolean;
  remarkOnlyDamage: boolean;
  annulled: number[];
}

function squad(team: Team, starters: number[]): Squad {
  return { team,active:new Set(starters),used:new Set(starters),cautions:new Map(),released:new Set(),
    redCarded:new Set(),substitutions:0 };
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
    if (penalty === 'red') {
      squad.redCarded.add(actor);
    }
  }
  return player;
}

function reversePenalty(squad: Squad, actor: number, penalty: 'yellow' | 'red', wasDismissing: boolean): Player {
  const player = squad.team.sheet.find(p=>p.jersey===actor);
  if (!player) {
    throw new MatchError('rules',`jersey ${actor} is not registered for ${squad.team.id}`);
  }
  if (penalty === 'yellow') {
    const count = squad.cautions.get(actor) ?? 0;
    if (count <= 1) {
      squad.cautions.delete(actor);
    } else {
      squad.cautions.set(actor,count - 1);
    }
    if (wasDismissing) {
      // This caution sent the player off; removing it puts them back on pitch.
      squad.active.add(actor);
      squad.released.delete(actor);
    }
  } else {
    // A straight red is fully withdrawn by the overturn.
    squad.active.add(actor);
    squad.released.delete(actor);
    squad.redCarded.delete(actor);
  }
  return player;
}

function lineup(team: Squad): Lineup {
  const order = (items: Set<number>) => [...items].sort((a,b)=>a-b);
  return { team:team.team.id,active:order(team.active),used:order(team.used),
    released:order(team.released),redCarded:order(team.redCarded),substitutions:team.substitutions };
}

function playPhase(phase: MatchPhase): void {
  if (phase !== 'first' && phase !== 'second') {
    throw new MatchError('rules','action requires an active half');
  }
}

export function play(league: League, fixture: Fixture, packet: MatchPacket): MatchView {
  if (fixture.id !== packet.match) {
    throw new MatchError('rules','bundle is for another fixture');
  }
  const defects = 'defects' in packet ? packet.defects : [];
  const tolerant = defects.some(d =>
    d.kind === 'record' || d.kind === 'checksum' || d.kind === 'missing-sequence' || d.kind === 'review-target');
  const squads: Pair<Squad> = [
    squad(roster(league,fixture.home),fixture.selections[0]),
    squad(roster(league,fixture.away),fixture.selections[1]),
  ];
  let phase: MatchPhase = 'scheduled';
  let halfScore: Pair<number> | null = null;
  const score: Pair<number> = [0,0];
  let lastSecond = 0;
  let lastSequence = 0;
  let resumeAt = 0;
  const events: EventView[] = [];
  const annulled: number[] = [];
  const reviewed = new Set<number>();
  const findTarget = (sequence: number) =>
    events.find(view => view.action.sequence === sequence && view.applied !== false);
  for (const action of packet.actions) {
    if (!tolerant && action.sequence !== events.length + 1) {
      throw new MatchError('rules',`sequence must continue at ${events.length + 1}`);
    }
    if (tolerant && action.sequence <= lastSequence) {
      throw new MatchError('rules',`sequence ${action.sequence} is out of written order`);
    }
    lastSequence = action.sequence;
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
        const before = team.released.has(action.actor);
        const player = penalize(team,action.actor,action.card);
        facts = { team:team.team.id,player:player.id,
          dismissing: team.released.has(action.actor) && !before };
        break;
      }
      case 'remark':
        if (phase === 'scheduled' || phase === 'finished') {
          throw new MatchError('rules','remark requires an open match');
        }
        break;
      case 'review': {
        playPhase(phase);
        const target = findTarget(action.target);
        facts = { target:action.target,reviewOutcome:action.outcome };
        if (!target) {
          // In a damaged stream the reviewed record may itself be the missing
          // segment; recoverMatch has already raised a review-target defect.
          if (!tolerant) {
            throw new MatchError('rules',`review at sequence ${action.sequence} has no target record`);
          }
          facts.applied = false;
          break;
        }
        if (reviewed.has(action.target)) {
          throw new MatchError('rules',`sequence ${action.target} was already reviewed`);
        }
        reviewed.add(action.target);
        const original = target.action;
        if (action.outcome === 'overturned') {
          if (original.kind === 'goal') {
            if (!target.team || !target.player) {
              throw new MatchError('rules','overturned goal lacks an attributable player');
            }
            const creditedIndex = original.own
              ? (original.side === 'home' ? 1 : 0)
              : (original.side === 'home' ? 0 : 1);
            if (score[creditedIndex] <= 0) {
              throw new MatchError('rules','overturned goal would drive the score below zero');
            }
            score[creditedIndex] -= 1;
            facts = { ...facts,team:target.team,player:target.player,annulled:true };
          } else if (original.kind === 'card') {
            const team = squads[original.side === 'home' ? 0 : 1];
            // A caution only removed the player when it was the second yellow;
            // target.dismissing was recorded when the card was first applied.
            const restored = reversePenalty(team,original.actor,original.card,
              original.card === 'red' || target.dismissing === true);
            facts = { ...facts,team:team.team.id,player:restored.id,reactivated:restored.id,annulled:true };
          } else {
            throw new MatchError('rules','reviews can only confirm goals or cards');
          }
          annulled.push(original.sequence);
          target.annulled = true;
        } else if (original.kind !== 'goal' && original.kind !== 'card') {
          throw new MatchError('rules','reviews can only confirm goals or cards');
        }
        break;
      }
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
    phase,lastSecond,halfScore,score,lineups:[lineup(squads[0]),lineup(squads[1])],events,
    defects,verified:defects.length === 0,scoreConfirmed:!blocksScore(defects),
    disciplineConfirmed:!blocksDiscipline(defects),remarkOnlyDamage:remarkOnly(defects),annulled };
}
