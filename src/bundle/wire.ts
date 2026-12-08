import { createHash } from 'node:crypto';

export type Failure = 'io' | 'invalid' | 'capacity' | 'conflict' | 'rules' | 'not-found';

export class MatchError extends Error {
  constructor(readonly reason: Failure, message: string, readonly offset?: number) {
    super(message);
    this.name = 'MatchError';
  }
}

export function int(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new MatchError('invalid', `${label} must be an integer between ${min} and ${max}`);
  }
  return value;
}

export function key(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(value)) {
    throw new MatchError('invalid', `${label} must be a lower-case reference`);
  }
  return value;
}

export function name(value: unknown, label: string, limit: number): string {
  if (typeof value !== 'string' || value.trim() !== value || !value ||
      Buffer.byteLength(value) > limit || /[\p{Cc}\p{Cs}]/u.test(value)) {
    throw new MatchError('invalid', `${label} is empty, too long or contains unsupported characters`);
  }
  return value;
}

export function digest(bytes: Uint8Array | string): Buffer {
  return createHash('sha256').update(bytes).digest();
}

const strictText = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});

export function utf8(bytes: Buffer, label: string, offset?: number): string {
  try {
    return strictText.decode(bytes);
  } catch {
    throw new MatchError('invalid', `malformed UTF-8 in ${label}`,offset);
  }
}

export class Reader {
  private position = 0;

  constructor(private readonly bytes: Buffer, private readonly origin: number = 0) {}

  get left(): number {
    return this.bytes.length - this.position;
  }

  get offset(): number {
    return this.origin + this.position;
  }

  take(length: number): Buffer {
    if (!Number.isSafeInteger(length) || length < 0 || this.left < length) {
      throw new MatchError('invalid','truncated field',this.offset);
    }
    const start = this.position;
    this.position += length;
    return this.bytes.subarray(start,this.position);
  }

  u8(): number {
    return this.take(1).readUInt8();
  }

  u16(): number {
    return this.take(2).readUInt16LE();
  }

  u32(): number {
    return this.take(4).readUInt32LE();
  }

  reference(label: string): string {
    const start = this.offset;
    const size = this.u8();
    int(size,label + ' length',1,32);
    return key(utf8(this.take(size),label,start),label);
  }

  note(label: string): string {
    const start = this.offset;
    const size = this.u16();
    int(size,label + ' byte count',1,512);
    return name(utf8(this.take(size),label,start),label,512);
  }

  sub(length: number): Reader {
    const start = this.offset;
    return new Reader(this.take(length),start);
  }

  finish(): void {
    if (this.left) {
      throw new MatchError('invalid','unexpected bytes after final field',this.offset);
    }
  }
}

export class Writer {
  private readonly data: Buffer[] = [];

  u8(value: number): void {
    this.data.push(Buffer.of(int(value,'u8',0,255)));
  }

  u16(value: number): void {
    const bytes = Buffer.alloc(2);
    bytes.writeUInt16LE(int(value,'u16',0,65535));
    this.data.push(bytes);
  }

  u32(value: number): void {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32LE(int(value,'u32',0,0xffffffff));
    this.data.push(bytes);
  }

  reference(value: string, label: string): void {
    const bytes = Buffer.from(key(value,label),'utf8');
    this.u8(bytes.length);
    this.data.push(bytes);
  }

  note(value: string, label: string): void {
    const bytes = Buffer.from(name(value,label,512),'utf8');
    this.u16(bytes.length);
    this.data.push(bytes);
  }

  push(bytes: Buffer): void {
    this.data.push(bytes);
  }

  build(): Buffer {
    return Buffer.concat(this.data);
  }
}
