import { MAX_PACKETS } from '../bundle/archive.js';
import { digest, int, key, MatchError } from '../bundle/wire.js';
import { parseLeague } from '../competition/register.js';
import { recoverMatch } from '../bundle/recover.js';
import { audit, type LedgerReport } from './ledger.js';

interface MatchCopy {
  fixture:string;
  recorder:string;
  serial:number;
  checksum:string;
  bytes:number;
  appearances:number;
  verified:boolean;
  defects:number;
  impacts:string[];
}

export function manifest(catalogue:unknown, files:Buffer[]): { catalogueFingerprint:string; packets:MatchCopy[] } {
  int(files.length,'archive member files',0,MAX_PACKETS);
  const league=parseLeague(catalogue);
  const packets=new Map<string,MatchCopy>();
  for (const data of files) {
    const source=recoverMatch(data);
    const entry=packets.get(source.fingerprint);
    if (entry) {
      entry.appearances+=1;
    } else {
      packets.set(source.fingerprint,{fixture:source.match,recorder:source.recorder,serial:source.serial,
        checksum:source.fingerprint,bytes:data.length,appearances:1,verified:source.verified,
        defects:source.defects.length,impacts:[...new Set(source.defects.map(d=>d.impact))].sort()});
    }
  }
  return {catalogueFingerprint:digest(JSON.stringify(league)).toString('hex'),
    packets:[...packets.values()].sort((a,b)=>a.fixture.localeCompare(b.fixture)||a.checksum.localeCompare(b.checksum))};
}

export function groupEvidence(report:LedgerReport, groupValue:string) {
  const group=key(groupValue,'group');
  const coverage=report.coverage.find(row=>row.group===group);
  if (!coverage) {
    throw new MatchError('not-found',`group ${group} does not occur in the league`);
  }
  const rows=report.standings.filter(row=>row.group===group);
  const selected=new Set([...coverage.ongoing,...coverage.final,...coverage.blocked]);
  const matches=report.matches.filter(row=>selected.has(row.fixture)).map(match=>({
    fixture:match.fixture,phase:match.phase,recordedBy:match.device,serial:match.serial,
    checksum:match.fingerprint,score:match.score,scoreConfirmed:match.scoreConfirmed,
    disciplineConfirmed:match.disciplineConfirmed,remarkOnlyDamage:match.remarkOnlyDamage,
    defects:match.defects,
    scoringEvents:match.events.filter(event=>event.action.kind==='goal').map(event=>({
      sequence:event.action.sequence,second:event.action.second,credited:event.awarded,score:event.score,
      annulled:event.annulled === true,
    })),
  }));
  return {group,source:report.fingerprint,rows,coverage,matches,quarantine:report.quarantine};
}

function firstDifference(left:unknown,right:unknown,path:string):string|null {
  if (left===right) {
    return null;
  }
  if (left===null || right===null || typeof left!=='object' || typeof right!=='object') {
    return path;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length!==right.length) {
      return path;
    }
    for (const [index,value] of left.entries()) {
      const result=firstDifference(value,right[index],`${path}[${index}]`);
      if (result) {
        return result;
      }
    }
    return null;
  }
  const a=left as Record<string,unknown>;
  const b=right as Record<string,unknown>;
  const keys=new Set([...Object.keys(a),...Object.keys(b)]);
  for (const field of [...keys].sort()) {
    const nested=`${path}.${field}`;
    if (!Object.hasOwn(a,field) || !Object.hasOwn(b,field)) {
      return nested;
    }
    const result=firstDifference(a[field],b[field],nested);
    if (result) {
      return result;
    }
  }
  return null;
}

export function checkReport(report:unknown,catalogue:unknown,packets:Buffer[]) {
  const expected=audit(catalogue,packets);
  const first=firstDifference(expected,report,'report');
  return { matches:first===null,firstDifference:first,expectedFingerprint:expected.fingerprint };
}
