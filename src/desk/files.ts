import { constants } from 'node:fs';
import { open, rename, unlink } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { dirname, basename, join } from 'node:path';
import { MatchError } from '../bundle/wire.js';

export async function boundedFile(path: string, max: number): Promise<Buffer> {
  const file = await open(path,constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const initial = await file.stat();
    if (!initial.isFile()) {
      throw new MatchError('io','input path does not identify a regular file');
    }
    if (initial.size>max) {
      throw new MatchError('capacity','file exceeds its byte allowance');
    }
    const bytes = Buffer.alloc(initial.size);
    let position=0;
    while (position<bytes.length) {
      const response=await file.read(bytes,position,bytes.length-position,position);
      if (!response.bytesRead) {
        throw new MatchError('conflict','file size changed during review');
      }
      position+=response.bytesRead;
    }
    const next=await file.read(Buffer.alloc(1),0,1,position);
    const final=await file.stat();
    if (next.bytesRead || final.ctimeMs!==initial.ctimeMs || final.mtimeMs!==initial.mtimeMs) {
      throw new MatchError('conflict','file contents changed during review');
    }
    return bytes;
  } finally {
    await file.close();
  }
}

export async function saveResult(path:string,data:Buffer|string):Promise<void> {
  const destination=dirname(path);
  const temp=join(destination,`.${basename(path)}.${randomBytes(8).toString('hex')}.tmp`);
  const file=await open(temp,'wx',0o600);
  try {
    try {
      await file.writeFile(data);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temp,path);
    const directory=await open(destination,'r');
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } catch (error) {
    await unlink(temp).catch((other:NodeJS.ErrnoException)=>{
      if (other.code!=='ENOENT') {
        throw new AggregateError([error,other],'output and temporary cleanup failed');
      }
    });
    throw error;
  }
}
