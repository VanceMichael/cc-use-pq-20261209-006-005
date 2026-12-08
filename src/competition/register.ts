import { int, key, MatchError, name } from '../bundle/wire.js';
import { MAX_SECOND, type DecodedMatch } from '../bundle/match.js';

export interface Player {
  id: string;
  jersey: number;
  name: string;
  eligible: boolean;
}

export interface Team {
  id: string;
  group: string;
  name: string;
  sheet: Player[];
}

export interface Fixture {
  id: string;
  home: string;
  away: string;
  recorder: string;
  half: number;
  maximum: number;
  substitutions: number;
  selections: [number[],number[]];
}

export interface League {
  title: string;
  teams: Team[];
  fixtures: Fixture[];
}

export type RecordFields = Record<string,unknown>;

export function object(value: unknown,label: string): RecordFields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new MatchError('invalid', `${label} must be an object`);
  }
  return value as RecordFields;
}

export function list(value: unknown,label: string,min: number,max: number): unknown[] {
  if (!Array.isArray(value)) {
    throw new MatchError('invalid',`${label} must be an array`);
  }
  int(value.length,label + ' count',min,max);
  return value;
}

function unique<T extends string | number>(values: T[],label: string): void {
  if (new Set(values).size !== values.length) {
    throw new MatchError('invalid',`duplicate ${label}`);
  }
}

function player(value: unknown): Player {
  const p = object(value,'player');
  if (typeof p.eligible !== 'boolean') {
    throw new MatchError('invalid','player eligibility is not a boolean');
  }
  return {id:key(p.id,'player ID'), jersey:int(p.jersey,'jersey',1,99),
    name:name(p.name,'player name',100),eligible:p.eligible};
}

function team(value: unknown): Team {
  const t = object(value,'team');
  const sheet = list(t.sheet,'roster',3,36).map(player);
  unique(sheet.map(p=>p.jersey),'jersey in roster');
  unique(sheet.map(p=>p.id),'player in roster');
  return { id:key(t.id,'team ID'),name:name(t.name,'team name',100),group:key(t.group,'group ID'),
    sheet:sheet.sort((a,b)=>a.jersey-b.jersey) };
}

function starters(value: unknown, squad: Team, label: string): number[] {
  const selections = list(value,label,3,11).map(n=>int(n,'starter jersey',1,99));
  unique(selections,'starter jersey');
  for (const number of selections) {
    if (!squad.sheet.some(p=>p.jersey===number && p.eligible)) {
      throw new MatchError('rules',`starter ${number} is unavailable for ${squad.id}`);
    }
  }
  return selections.sort((a,b)=>a-b);
}

function fixture(value: unknown, registry: Map<string,Team>): Fixture {
  const f = object(value,'fixture');
  const home = key(f.home,'home team');
  const away = key(f.away,'away team');
  const left = registry.get(home);
  const right = registry.get(away);
  if (!left || !right || left.group !== right.group || left === right) {
    throw new MatchError('rules','fixture must join two teams from the same group');
  }
  const half = int(f.half,'nominal half',60,4500);
  const maximum = int(f.maximum,'maximum match time',half*2,MAX_SECOND);
  const [a,b] = list(f.selections,'starter lists',2,2);
  const l = starters(a,left,'home starters');
  const r = starters(b,right,'away starters');
  if (l.length !== r.length) {
    throw new MatchError('rules','teams must start with equal numbers');
  }
  return { id:key(f.id,'fixture ID'),home,away,half,maximum,recorder:key(f.recorder,'recorder ID'),
    substitutions:int(f.substitutions,'available substitutions',0,12),selections:[l,r] };
}

export function parseLeague(value: unknown): League {
  const data = object(value,'league');
  const teams = list(data.teams,'team',2,64).map(team);
  unique(teams.map(t=>t.id),'team identifier');
  unique(teams.flatMap(t=>t.sheet.map(p=>p.id)),'player identifier across teams');
  const table = new Map(teams.map(t=>[t.id,t]));
  const fixtures = list(data.fixtures,'fixture',1,512).map(value=>fixture(value,table));
  unique(fixtures.map(f=>f.id),'fixture identifier');
  unique(fixtures.map(f=>[f.home,f.away].sort().join('/')),'two-team fixture pair');
  return { title:name(data.title,'league title',140),teams:teams.sort((a,b)=>a.id.localeCompare(b.id)),
    fixtures:fixtures.sort((a,b)=>a.id.localeCompare(b.id)) };
}

export function roster(league: League, id: string): Team {
  const result = league.teams.find(t=>t.id===id);
  if (!result) {
    throw new MatchError('not-found',`team ${id} is outside the registered league`);
  }
  return result;
}

export function fixtureFor(league: League, id: string): Fixture {
  const fixture = league.fixtures.find(f=>f.id===id);
  if (!fixture) {
    throw new MatchError('not-found',`fixture ${id} is not scheduled`);
  }
  return fixture;
}

export function admission(league: League, packet: DecodedMatch): Fixture {
  const fixture = fixtureFor(league,packet.match);
  if (fixture.recorder !== packet.recorder) {
    throw new MatchError('rules',`device ${packet.recorder} cannot deliver ${packet.match}`);
  }
  return fixture;
}
