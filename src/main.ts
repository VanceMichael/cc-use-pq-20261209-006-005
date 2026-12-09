import { decodeArchive, encodeArchive, MAX_ARCHIVE, MAX_PACKETS, MAX_SCHEDULE, readJson } from './bundle/archive.js';
import { compileBundle } from './bundle/import.js';
import { decodeMatch, MAX_BUNDLE, MAX_EVENTS, MAX_SECOND } from './bundle/match.js';
import { int, key, MatchError } from './bundle/wire.js';
import { parseLeague } from './competition/register.js';
import { boundedFile, saveResult } from './desk/files.js';
import { audit, compareGroups, matchTimeline } from './desk/ledger.js';
import { checkReport, groupEvidence, manifest } from './desk/provenance.js';
import { benchEvidence, discipline, leadWindows, teamReview } from './desk/summary.js';
import { qualification } from './desk/qualification.js';
import { scoreAt, technical } from './desk/technical.js';

const commands = [
  'pack MATCH-JSON BUNDLE',
  'inspect BUNDLE',
  'archive SCHEDULE ARCHIVE [BUNDLE...]',
  'inventory ARCHIVE',
  'review ARCHIVE REPORT',
  'check ARCHIVE REPORT',
  'group ARCHIVE GROUP',
  'timeline ARCHIVE MATCH FIRST LAST',
  'score-at ARCHIVE MATCH SECOND',
  'players ARCHIVE MATCH',
  'compare BEFORE-ARCHIVE AFTER-ARCHIVE',
  'discipline ARCHIVE [GROUP]',
  'team ARCHIVE TEAM',
  'bench ARCHIVE TEAM',
  'lead ARCHIVE MATCH',
  'qualify ARCHIVE GROUP SLOTS',
  'quarantine ARCHIVE',
];

function print(response: unknown): void {
  console.log(JSON.stringify(response,null,2));
}

function sized(value: string, max: number): number {
  if (!/^\d+$/.test(value)) {
    throw new MatchError('invalid','numeric arguments need decimal digits');
  }
  return int(Number(value),'numeric argument',0,max);
}

async function loadArchive(path:string) {
  return decodeArchive(await boundedFile(path,MAX_ARCHIVE));
}

async function collect(paths:string[]):Promise<Buffer[]> {
  int(paths.length,'directory input files',0,MAX_PACKETS);
  let remaining = MAX_ARCHIVE;
  const files: Buffer[] = [];
  for (const path of paths) {
    const packet=await boundedFile(path,Math.min(remaining,MAX_BUNDLE));
    remaining-=packet.length + 4;
    if (remaining<0) {
      throw new MatchError('capacity','match inputs exceed archive capacity');
    }
    files.push(packet);
  }
  return files;
}

async function evaluate(path:string) {
  const source=await loadArchive(path);
  return { source, report:audit(source.catalogue,source.packets) };
}

async function prepare(command:string,args:string[]):Promise<boolean> {
  if (command==='pack' && args.length===2) {
    const raw=readJson(await boundedFile(args[0],MAX_SCHEDULE),'editable bundle');
    const bytes=compileBundle(raw);
    await saveResult(args[1],bytes);
    print({ path:args[1],bytes:bytes.length });
    return true;
  }
  if (command==='inspect' && args.length===1) {
    print(decodeMatch(await boundedFile(args[0],MAX_BUNDLE)));
    return true;
  }
  if (command==='archive' && args.length>=2) {
    const document=parseLeague(readJson(await boundedFile(args[0],MAX_SCHEDULE),'schedule'));
    const packets=await collect(args.slice(2));
    const report=audit(document,packets);
    const output=encodeArchive(document,packets);
    await saveResult(args[1],output);
    print({ path:args[1],bytes:output.length,fixtures:report.matches.length });
    return true;
  }
  return false;
}

async function review(command:string,args:string[]):Promise<boolean> {
  if (command==='inventory' && args.length===1) {
    const {catalogue,packets,fingerprint}=await loadArchive(args[0]);
    print({ archive:fingerprint,...manifest(catalogue,packets) });
    return true;
  }
  if (command==='review' && args.length===2) {
    const {report}=await evaluate(args[0]);
    await saveResult(args[1],JSON.stringify(report,null,2)+'\n');
    print({ path:args[1],fingerprint:report.fingerprint,fixtures:report.matches.length });
    return true;
  }
  if (command==='check' && args.length===2) {
    const source=await loadArchive(args[0]);
    const report=readJson(await boundedFile(args[1],MAX_ARCHIVE*4),'saved report');
    const verified=checkReport(report,source.catalogue,source.packets);
    print(verified);
    if (!verified.matches) {
      process.exitCode=2;
    }
    return true;
  }
  return false;
}

async function query(command:string,args:string[]):Promise<boolean> {
  if (command==='group' && args.length===2) {
    print(groupEvidence((await evaluate(args[0])).report,args[1]));
    return true;
  }
  if (command==='timeline' && args.length===4) {
    const first=int(sized(args[2],MAX_EVENTS),'first event',1,MAX_EVENTS);
    const last=int(sized(args[3],MAX_EVENTS),'last event',first,MAX_EVENTS);
    print(matchTimeline((await evaluate(args[0])).report,key(args[1],'match'),first,last));
    return true;
  }
  if (command==='score-at' && args.length===3) {
    print(scoreAt((await evaluate(args[0])).report,key(args[1],'match'),sized(args[2],MAX_SECOND)));
    return true;
  }
  if (command==='players' && args.length===2) {
    const { source,report }=await evaluate(args[0]);
    const match=report.matches.find(item=>item.fixture===key(args[1],'match'));
    if (!match) {
      throw new MatchError('not-found','fixture has no admitted bundle');
    }
    print(technical(source.catalogue,match));
    return true;
  }
  if (command==='discipline' && (args.length===1 || args.length===2)) {
    print(discipline((await evaluate(args[0])).report,args[1]));
    return true;
  }
  if (command==='bench' && args.length===2) {
    print(benchEvidence((await evaluate(args[0])).report,args[1]));
    return true;
  }
  if (command==='team' && args.length===2) {
    const { source,report }=await evaluate(args[0]);
    print(teamReview(report,source.catalogue,args[1]));
    return true;
  }
  if (command==='lead' && args.length===2) {
    const { source,report }=await evaluate(args[0]);
    print(leadWindows(report,source.catalogue,args[1]));
    return true;
  }
  if (command==='qualify' && args.length===3) {
    print(qualification((await evaluate(args[0])).report,args[1],sized(args[2],64)));
    return true;
  }
  if (command==='compare' && args.length===2) {
    const old=(await evaluate(args[0])).report;
    const update=(await evaluate(args[1])).report;
    print(compareGroups(old,update));
    return true;
  }
  if (command==='quarantine' && args.length===1) {
    const {report}=await evaluate(args[0]);
    print({ source:report.fingerprint,quarantine:report.quarantine });
    return true;
  }
  return false;
}

async function main([command,...args]:string[]):Promise<void> {
  if (!command || command==='--help') {
    print({ usage:'npm start -- COMMAND',commands });
    return;
  }
  if (await prepare(command,args) || await review(command,args) || await query(command,args)) {
    return;
  }
  throw new MatchError('invalid','unknown command or incorrect argument count');
}

void main(process.argv.slice(2)).catch((error:unknown)=>{
  if (error instanceof MatchError) {
    console.error(JSON.stringify({ reason:error.reason,error:error.message,offset:error.offset }));
  } else {
    console.error(JSON.stringify({reason:'io',error:error instanceof Error ? error.message : String(error)}));
  }
  process.exitCode=1;
});
