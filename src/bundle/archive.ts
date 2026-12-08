import { timingSafeEqual } from 'node:crypto';
import { digest, int, MatchError, Reader, utf8, Writer } from './wire.js';
import { MAX_BUNDLE } from './match.js';

export const MAX_ARCHIVE = 12 * 1024 * 1024;
export const MAX_SCHEDULE = 512 * 1024;
export const MAX_PACKETS = 512;

export interface EvidenceArchive {
  catalogue: unknown;
  packets: Buffer[];
  fingerprint: string;
}

export function readJson(bytes: Buffer, label: string): unknown {
  const content = utf8(bytes,label);
  try {
    return JSON.parse(content);
  } catch {
    throw new MatchError('invalid',`${label} is not JSON`);
  }
}

export function encodeArchive(catalogue: unknown, packets: Buffer[]): Buffer {
  const count = int(packets.length,'packet files',0,MAX_PACKETS);
  const schedule = Buffer.from(JSON.stringify(catalogue),'utf8');
  int(schedule.length,'schedule bytes',1,MAX_SCHEDULE);
  const total = packets.reduce((size,packet)=>{
    int(packet.length,'individual packet bytes',1,MAX_BUNDLE);
    return size + packet.length + 4;
  },12+32+schedule.length);
  if (total > MAX_ARCHIVE) {
    throw new MatchError('capacity','evidence archive size exceeds limit');
  }
  const writer = new Writer();
  writer.push(Buffer.from('PSAR'));
  writer.u8(1);
  writer.u8(0);
  writer.u16(count);
  writer.u32(schedule.length);
  writer.push(schedule);
  for (const packet of packets) {
    writer.u32(packet.length);
    writer.push(packet);
  }
  const prefix = writer.build();
  return Buffer.concat([prefix,digest(prefix)]);
}

export function decodeArchive(bytes: Buffer): EvidenceArchive {
  if (bytes.length > MAX_ARCHIVE) {
    throw new MatchError('capacity','evidence archive exceeds maximum byte count');
  }
  const framed = new Reader(bytes);
  if (framed.take(4).toString() !== 'PSAR') {
    throw new MatchError('invalid','unrecognized evidence archive',0);
  }
  if (framed.u8()!==1 || framed.u8()!==0) {
    throw new MatchError('invalid','unsupported evidence archive flags',4);
  }
  const count = int(framed.u16(),'packet count',0,MAX_PACKETS);
  const scheduleBytes = int(framed.u32(),'schedule bytes',1,MAX_SCHEDULE);
  const body = framed.sub(framed.left - 32);
  const summary = digest(bytes.subarray(0,-32));
  if (!timingSafeEqual(framed.take(32),summary)) {
    throw new MatchError('invalid','evidence archive checksum mismatch',framed.offset-32);
  }
  framed.finish();
  const catalogue = readJson(body.take(scheduleBytes),'league schedule');
  const packets: Buffer[] = [];
  for (let index=0; index<count; index+=1) {
    const length = int(body.u32(),'match packet byte count',1,MAX_BUNDLE);
    packets.push(body.take(length));
  }
  body.finish();
  return { catalogue,packets,fingerprint:summary.toString('hex') };
}
