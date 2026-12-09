import { int, key, MatchError } from '../bundle/wire.js';
import type { Ranking } from '../competition/standings.js';
import type { LedgerReport } from './ledger.js';

function equal(left:Ranking,right:Ranking):boolean {
  return left.points===right.points && left.difference===right.difference && left.for===right.for;
}

function bracket(rows:Ranking[],count:number) {
  if (count===0 || !rows.length) {
    return { definite:[],tied:[],open:0 };
  }
  const edge=rows[count-1];
  if (!edge) {
    return { definite:rows.map(row=>row.team),tied:[],open:0 };
  }
  const first=rows.findIndex(row=>equal(row,edge));
  const tied=rows.filter(row=>equal(row,edge));
  if (first+tied.length<=count) {
    return { definite:rows.slice(0,count).map(row=>row.team),tied:[],open:0 };
  }
  return { definite:rows.slice(0,first).map(row=>row.team),
    tied:tied.map(row=>row.team),open:count-first };
}

export function qualification(report:LedgerReport,groupValue:string,slotsValue:number) {
  const group=key(groupValue,'group');
  const coverage=report.coverage.find(row=>row.group===group);
  if (!coverage) {
    throw new MatchError('not-found','qualification group was not scheduled');
  }
  const rows=report.standings.filter(row=>row.group===group);
  const slots=int(slotsValue,'qualification slots',0,rows.length);
  const prospective=bracket(rows,slots);
  return { group,slots,source:report.fingerprint,complete:coverage.allFinal,
    definite:coverage.allFinal ? prospective.definite : [],
    projected:coverage.allFinal ? [] : prospective.definite,
    tied:prospective.tied,open:prospective.open,
    pending:[...coverage.ongoing,...coverage.pending,...coverage.blocked] };
}
