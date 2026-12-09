import { digest, MatchError } from '../bundle/wire.js';
import { admission, parseLeague } from '../competition/register.js';
import { play, type MatchView } from '../competition/play.js';
import { recoverMatch, type RecoveredMatch } from '../bundle/recover.js';
import { groupCoverage, standings } from '../competition/standings.js';

export interface QuarantinedPacket {
  fixture: string;
  device: string;
  serial: number;
  fingerprint: string;
  defects: RecoveredMatch['defects'];
  repairedBy: string | null;
}

export function audit(catalogue: unknown, packets: Buffer[]) {
  const league = parseLeague(catalogue);
  if (packets.length > league.fixtures.length * 2) {
    throw new MatchError('capacity','too many match bundle files for schedule');
  }
  const reports = new Map<string,MatchView>();
  const identifiers = new Map<string,string>();
  const quarantined = new Map<string,QuarantinedPacket>();
  let duplicates = 0;
  let admittedEvents = 0;
  for (const bytes of packets) {
    // Every member gets fault-isolated recovery: intact bundles verify exactly
    // as before, while one damaged record no longer discards the other records.
    const decoded = recoverMatch(bytes);
    const fixture = admission(league,decoded);
    const identifier = decoded.recorder + ':' + decoded.serial;
    const seen = identifiers.get(identifier);
    if (seen) {
      if (seen !== decoded.fingerprint) {
        throw new MatchError('conflict',`device serial ${identifier} refers to different data`);
      }
      duplicates += 1;
      continue;
    }
    const existing = reports.get(fixture.id);
    const held = quarantined.get(fixture.id);
    if (decoded.defects.length === 0) {
      if (existing && !held) {
        throw new MatchError('conflict',`fixture ${fixture.id} has multiple distinct match logs`);
      }
      if (held) {
        // A correct later packet repairs a quarantined fixture. The damaged
        // bytes stay on record instead of being silently treated as empty.
        held.repairedBy = decoded.fingerprint;
      }
      identifiers.set(identifier,decoded.fingerprint);
      admittedEvents += decoded.actions.length;
      if (admittedEvents > 30_000) {
        throw new MatchError('capacity','league review exceeds the supported event count');
      }
      const evaluated = play(league,fixture,decoded);
      reports.set(fixture.id,evaluated);
      continue;
    }
    if (existing || held) {
      throw new MatchError('conflict',`fixture ${fixture.id} already has accepted evidence; damaged duplicate needs manual review`);
    }
    identifiers.set(identifier,decoded.fingerprint);
    admittedEvents += decoded.actions.length;
    if (admittedEvents > 30_000) {
      throw new MatchError('capacity','league review exceeds the supported event count');
    }
    const evaluated = play(league,fixture,decoded);
    reports.set(fixture.id,evaluated);
    quarantined.set(fixture.id,{
      fixture:fixture.id,device:decoded.recorder,serial:decoded.serial,
      fingerprint:decoded.fingerprint,defects:decoded.defects,repairedBy:null,
    });
  }
  const matches = [...reports.values()].sort((a,b)=>a.fixture.localeCompare(b.fixture));
  const fingerprint = digest(JSON.stringify([league,matches.map(m=>[m.fingerprint,m.defects,m.annulled])])).toString('hex');
  return { title:league.title,fingerprint,duplicates,matches,
    quarantine:[...quarantined.values()].sort((a,b)=>a.fixture.localeCompare(b.fixture)),
    standings:standings(league,reports),coverage:groupCoverage(league,reports) };
}

export type LedgerReport = ReturnType<typeof audit>;

export function matchTimeline(report: LedgerReport, id: string, after: number, upto: number) {
  const match = report.matches.find(m=>m.fixture===id);
  if (!match) {
    throw new MatchError('not-found',`match ${id} has no admitted bundle`);
  }
  const events = match.events.filter(e=>after <= e.action.sequence && e.action.sequence <= upto);
  const entryScore = match.events.findLast(e=>e.action.sequence < after)?.score ?? [0,0];
  const exitScore = events.at(-1)?.score ?? entryScore;
  return { fixture:match.fixture,source:match.fingerprint,phase:match.phase,after,upto,entryScore,exitScore,
    scoreConfirmed:match.scoreConfirmed,defects:match.defects,events };
}

export function compareGroups(before: LedgerReport, after: LedgerReport) {
  const teams = (report: LedgerReport) => report.standings.map(r=>r.group+'/'+r.team).sort().join('|');
  if (before.title!==after.title || teams(before)!==teams(after)) {
    throw new MatchError('conflict','reports refer to different competition teams');
  }
  const old = new Map(before.standings.map(row=>[row.team,row]));
  const changes = after.standings.flatMap(row=>{
    const previous = old.get(row.team)!;
    if (previous.rank === row.rank && previous.points === row.points && previous.played === row.played &&
        previous.for === row.for && previous.against === row.against &&
        previous.sources.join('|') === row.sources.join('|')) {
      return [];
    }
    return [{ team:row.team,group:row.group,oldRank:previous.rank,newRank:row.rank,
      pointsDelta:row.points-previous.points,playedDelta:row.played-previous.played,
      scoreDelta:[row.for-previous.for,row.against-previous.against],
      addedSources:row.sources.filter(s=>!previous.sources.includes(s)),
      removedSources:previous.sources.filter(s=>!row.sources.includes(s)) }];
  });
  const prior = new Map(before.matches.map(m=>[m.fixture,m.fingerprint]));
  const current = new Map(after.matches.map(m=>[m.fixture,m.fingerprint]));
  const sources = [...new Set([...prior.keys(),...current.keys()])].sort().flatMap(fixture=>{
    const previous = prior.get(fixture);
    const next = current.get(fixture);
    return previous===next ? [] : [{fixture,before:previous ?? null,after:next ?? null}];
  });
  return { old:before.fingerprint,new:after.fingerprint,changes,sources };
}
