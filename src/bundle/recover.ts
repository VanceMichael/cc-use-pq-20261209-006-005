import { timingSafeEqual } from 'node:crypto';
import { MatchError, Reader, digest, int } from './wire.js';
import { readActionRecord, MAX_BUNDLE, MAX_EVENTS, type Action, type MatchBundle } from './match.js';

/**
 * A damaged segment is classified by what it could have changed:
 *  - score:      a goal or phase record, so confirmed points are unavailable
 *  - discipline: a card record, so disciplinary conclusions are unconfirmed
 *  - lineup:     a substitution or phase record, so the on-pitch state is unconfirmed
 *  - remark:     plain referee text only; conclusions do not depend on it
 *  - review:     a referee review that could overturn a goal or card
 */
export type SegmentImpact = 'score' | 'discipline' | 'lineup' | 'remark' | 'review';

export interface SegmentDefect {
  kind: 'record' | 'checksum' | 'missing-sequence' | 'review-target';
  impact: SegmentImpact;
  reason: string;
  offset: number;
  sequence: number | null;
  tag: number | null;
}

export interface RecoveredMatch extends MatchBundle {
  fingerprint: string;
  verified: boolean;
  defects: SegmentDefect[];
}

const tagImpact: SegmentImpact[] = ['lineup', 'lineup', 'lineup', 'lineup', 'score', 'lineup', 'discipline', 'remark', 'review'];

function impactFor(tag: number | null): SegmentImpact {
  if (tag === null) {
    return 'score';
  }
  return tagImpact[tag] ?? 'score';
}

/** Confirmed standings points require every surviving record that could move the score. */
export function blocksScore(defects: SegmentDefect[]): boolean {
  return defects.some(d => d.impact === 'score' || d.impact === 'lineup' || d.impact === 'review');
}

/** Disciplinary conclusions stay available unless a card or an overturn review is missing. */
export function blocksDiscipline(defects: SegmentDefect[]): boolean {
  return defects.some(d => d.impact === 'discipline' || d.impact === 'review');
}

/** Damage confined to plain remarks leaves every confirmed conclusion usable. */
export function remarkOnly(defects: SegmentDefect[]): boolean {
  return defects.length > 0 && defects.every(d => d.impact === 'remark');
}

/**
 * Best-effort recovery of a match bundle. The strict decodeMatch path remains the
 * fail-closed gate for ordinary use; this routine is used by the archive audit so
 * that one damaged segment no longer hides every confirmed decision around it.
 *
 * Framing that cannot locate subsequent records (bad magic, version, declared
 * length or record boundary) still throws. A damaged record body is isolated in
 * its own reader and reported as a SegmentDefect instead of aborting the bundle.
 */
export function recoverMatch(bytes: Buffer): RecoveredMatch {
  if (bytes.length > MAX_BUNDLE) {
    throw new MatchError('capacity', 'bundle exceeds maximum byte count');
  }
  const envelope = new Reader(bytes);
  if (envelope.take(4).toString('ascii') !== 'PSLG') {
    throw new MatchError('invalid', 'unknown match bundle magic', 0);
  }
  if (envelope.u8() !== 1 || envelope.u8() !== 0) {
    throw new MatchError('invalid', 'unsupported bundle version or flags', 4);
  }
  const length = int(envelope.u32(), 'bundle body length', 0, MAX_BUNDLE);
  if (length + 32 !== envelope.left) {
    throw new MatchError('invalid', 'bundle length differs from declared size', 6);
  }
  const bodyStart = envelope.offset;
  const bodyEnd = bodyStart + length;
  const fingerprint = digest(bytes.subarray(0, -32));
  const checksum = bytes.subarray(bodyEnd, bodyEnd + 32);
  const verified = timingSafeEqual(fingerprint, checksum);

  const body = new Reader(bytes.subarray(bodyStart, bodyEnd), bodyStart);
  // The admission header identifies the fixture and device; a damaged header
  // cannot be isolated per record, so framing-level parsing still fails closed.
  const match = body.reference('fixture');
  const recorder = body.reference('device');
  const serial = int(body.u32(), 'device serial', 1, 0xffffffff);
  const count = int(body.u16(), 'event count', 1, MAX_EVENTS);

  const actions: Action[] = [];
  const defects: SegmentDefect[] = [];
  for (let index = 0; index < count; index += 1) {
    const sizeOffset = body.offset;
    const size = int(body.u16(), 'record byte count', 5, 640);
    const recordOffset = body.offset;
    if (body.left < size) {
      // A broken record boundary makes every later byte ambiguous: fail closed.
      throw new MatchError('invalid', 'record boundary runs past the declared bundle', sizeOffset);
    }
    const raw = body.take(size);
    let tag: number | null = null;
    let sequence: number | null = null;
    try {
      const probe = new Reader(raw, recordOffset);
      tag = probe.u8();
      sequence = int(probe.u16(), 'sequence', 1, MAX_EVENTS);
    } catch {
      tag = null;
      sequence = null;
    }
    try {
      const record = new Reader(raw, recordOffset);
      const decoded = readActionRecord(record);
      record.finish();
      actions.push(decoded);
    } catch (error) {
      // The damaged bytes are kept as an explicit gap; they are never turned
      // into an empty remark or any other auto-approved placeholder.
      defects.push({
        kind: 'record',
        impact: impactFor(tag),
        reason: error instanceof MatchError ? error.message : 'unreadable match record',
        offset: recordOffset,
        sequence,
        tag,
      });
    }
  }
  body.finish();

  const present = new Set(actions.map(a => a.sequence));
  const failedSequences = new Set(defects
    .filter(d => d.kind === 'record' && d.sequence !== null)
    .map(d => d.sequence as number));
  for (const action of actions) {
    if (action.kind === 'review' && !present.has(action.target) && !failedSequences.has(action.target)) {
      defects.push({
        kind: 'review-target', impact: 'review',
        reason: `review at sequence ${action.sequence} targets missing sequence ${action.target}`,
        offset: 0, sequence: action.sequence, tag: 8,
      });
    }
  }
  for (let expected = 1; expected <= count; expected += 1) {
    // Gaps only indicate a lost segment when no failed record already accounts
    // for the sequence; an intact stream with a renumbered record is a rule error.
    if (!present.has(expected) && !failedSequences.has(expected) && defects.some(d => d.kind === 'record')) {
      defects.push({
        kind: 'missing-sequence', impact: 'score',
        reason: `sequence ${expected} is absent from the recovered record stream`,
        offset: 0, sequence: expected, tag: null,
      });
    }
  }
  if (!verified) {
    // A checksum mismatch is always surfaced: record-level defects explain the
    // likely location, but a mismatch without any locatable fault is itself the
    // only evidence and must never be silently treated as an intact bundle.
    defects.push({
      kind: 'checksum', impact: 'score',
      reason: defects.some(d => d.kind === 'record')
        ? 'bundle checksum mismatch; damaged records are listed separately'
        : 'bundle checksum mismatch with no record-level fault located',
      offset: bodyEnd, sequence: null, tag: null,
    });
  }
  return {
    match, recorder, serial, actions,
    fingerprint: fingerprint.toString('hex'), verified, defects,
  };
}
