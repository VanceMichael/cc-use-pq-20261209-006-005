import { timingSafeEqual } from 'node:crypto';
import { MatchError, Reader, Writer, digest, int } from './wire.js';

export const MAX_BUNDLE = 128 * 1024;
export const MAX_EVENTS = 2048;
export const MAX_SECOND = 10_800;
const maxRecord = 640;

type Side = 'home' | 'away';
type Card = 'yellow' | 'red';
type ReviewOutcome = 'upheld' | 'overturned';

interface Stamp {
  sequence: number;
  second: number;
}

export type Action =
  | (Stamp & { kind: 'start' | 'half' | 'resume' | 'finish' })
  | (Stamp & { kind: 'goal'; side: Side; actor: number; own: boolean })
  | (Stamp & { kind: 'substitute'; side: Side; out: number; into: number })
  | (Stamp & { kind: 'card'; side: Side; actor: number; card: Card })
  | (Stamp & { kind: 'remark'; text: string })
  | (Stamp & { kind: 'review'; target: number; outcome: ReviewOutcome });

const codes = ['start','half','resume','finish','goal','substitute','card','remark','review'] as const;
export type DecodedMatch = MatchBundle & { fingerprint: string };

export interface MatchBundle {
  match: string;
  recorder: string;
  serial: number;
  actions: Action[];
}

function side(reader: Reader): Side {
  const raw = reader.u8();
  if (raw > 1) {
    throw new MatchError('invalid','unknown participant side', reader.offset - 1);
  }
  return raw === 0 ? 'home' : 'away';
}

function jersey(reader: Reader): number {
  return int(reader.u8(),'jersey',1,99);
}

export function readActionRecord(record: Reader): Action {
  const tag = record.u8();
  const kind = codes[tag];
  if (!kind) {
    throw new MatchError('invalid','unknown match event',record.offset - 1);
  }
  const base = {
    sequence:int(record.u16(),'sequence',1,MAX_EVENTS),
    second:int(record.u16(),'event time',0,MAX_SECOND),
  };
  let next: Action;
  switch (kind) {
    case 'start':
    case 'half':
    case 'resume':
    case 'finish':
      next = {...base,kind};
      break;
    case 'goal': {
      const team = side(record);
      const actor = jersey(record);
      const flags = record.u8();
      if (flags > 1) {
        throw new MatchError('invalid','unknown goal flags',record.offset - 1);
      }
      next = {...base,kind,side:team,actor,own:flags===1};
      break;
    }
    case 'substitute':
      next = {...base,kind,side:side(record),out:jersey(record),into:jersey(record)};
      break;
    case 'card': {
      const team = side(record);
      const actor = jersey(record);
      const value = record.u8();
      if (value > 1) {
        throw new MatchError('invalid','unknown card type',record.offset - 1);
      }
      next = {...base,kind,side:team,actor,card:value ? 'red' : 'yellow'};
      break;
    }
    case 'remark':
      next = {...base,kind,text:record.note('technical remark')};
      break;
    case 'review': {
      const target = int(record.u16(),'reviewed event sequence',1,MAX_EVENTS);
      const verdict = record.u8();
      if (verdict > 1) {
        throw new MatchError('invalid','unknown review outcome',record.offset - 1);
      }
      next = {...base,kind,target,outcome:verdict ? 'overturned' : 'upheld'};
      break;
    }
  }
  record.finish();
  return next;
}

function writeSide(writer: Writer, value: Side): void {
  if (value !== 'home' && value !== 'away') {
    throw new MatchError('invalid','unknown participant side');
  }
  writer.u8(value === 'home' ? 0 : 1);
}

function writeAction(event: Action): Buffer {
  const writer = new Writer();
  writer.u8(int(codes.indexOf(event.kind),'record tag',0,codes.length - 1));
  writer.u16(int(event.sequence,'sequence',1,MAX_EVENTS));
  writer.u16(int(event.second,'event time',0,MAX_SECOND));
  switch (event.kind) {
    case 'goal':
      writeSide(writer,event.side);
      writer.u8(int(event.actor,'jersey',1,99));
      if (typeof event.own !== 'boolean') {
        throw new MatchError('invalid','own goal must be a boolean');
      }
      writer.u8(Number(event.own));
      break;
    case 'substitute':
      writeSide(writer,event.side);
      writer.u8(int(event.out,'outgoing jersey',1,99));
      writer.u8(int(event.into,'incoming jersey',1,99));
      break;
    case 'card':
      writeSide(writer,event.side);
      writer.u8(int(event.actor,'jersey',1,99));
      if (event.card !== 'red' && event.card !== 'yellow') {
        throw new MatchError('invalid','unknown card type');
      }
      writer.u8(event.card === 'red' ? 1 : 0);
      break;
    case 'remark':
      writer.note(event.text,'technical remark');
      break;
    case 'review':
      writer.u16(int(event.target,'reviewed event sequence',1,MAX_EVENTS));
      if (event.outcome !== 'upheld' && event.outcome !== 'overturned') {
        throw new MatchError('invalid','unknown review outcome');
      }
      writer.u8(event.outcome === 'overturned' ? 1 : 0);
      break;
  }
  return writer.build();
}

export function encodeMatch(bundle: MatchBundle): Buffer {
  const payload = new Writer();
  payload.reference(bundle.match,'fixture');
  payload.reference(bundle.recorder,'device');
  payload.u32(int(bundle.serial,'device serial',1,0xffffffff));
  payload.u16(int(bundle.actions.length,'event count',1,MAX_EVENTS));
  let remaining = MAX_BUNDLE - 42 - payload.build().length;
  for (const event of bundle.actions) {
    const encoded = writeAction(event);
    remaining -= 2 + encoded.length;
    if (remaining < 0) {
      throw new MatchError('capacity','bundle exceeds the allowed event budget');
    }
    payload.u16(encoded.length);
    payload.push(encoded);
  }
  const body = payload.build();
  const envelope = new Writer();
  envelope.push(Buffer.from('PSLG'));
  envelope.u8(1);
  envelope.u8(0);
  envelope.u32(body.length);
  envelope.push(body);
  const content = envelope.build();
  return Buffer.concat([content,digest(content)]);
}

export function decodeMatch(bytes: Buffer): DecodedMatch {
  if (bytes.length > MAX_BUNDLE) {
    throw new MatchError('capacity','bundle exceeds maximum byte count');
  }
  const envelope = new Reader(bytes);
  if (envelope.take(4).toString('ascii') !== 'PSLG') {
    throw new MatchError('invalid','unknown match bundle magic',0);
  }
  if (envelope.u8() !== 1 || envelope.u8() !== 0) {
    throw new MatchError('invalid','unsupported bundle version or flags',4);
  }
  const length = envelope.u32();
  if (length + 32 !== envelope.left) {
    throw new MatchError('invalid','bundle length differs from declared size',6);
  }
  const body = envelope.sub(length);
  const fingerprint = digest(bytes.subarray(0,-32));
  if (!timingSafeEqual(fingerprint,envelope.take(32))) {
    throw new MatchError('invalid','bundle checksum mismatch',bytes.length - 32);
  }
  envelope.finish();
  const match = body.reference('fixture');
  const recorder = body.reference('device');
  const serial = int(body.u32(),'device serial',1,0xffffffff);
  const count = int(body.u16(),'event count',1,MAX_EVENTS);
  const actions: Action[] = [];
  for (let index = 0; index < count; index += 1) {
    const size = int(body.u16(),'record byte count',5,maxRecord);
    actions.push(readActionRecord(body.sub(size)));
  }
  body.finish();
  return { match, recorder, serial, actions, fingerprint:fingerprint.toString('hex') };
}
