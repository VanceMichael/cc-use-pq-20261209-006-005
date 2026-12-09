import assert from 'node:assert/strict';
import { test } from 'node:test';
import { league, packet, first, second } from '../examples/sample.js';
import { encodeMatch, decodeMatch, type Action, type MatchBundle } from '../src/bundle/match.js';
import { digest, MatchError } from '../src/bundle/wire.js';
import { recoverMatch, blocksScore, blocksDiscipline } from '../src/bundle/recover.js';
import { audit } from '../src/desk/ledger.js';
import { discipline } from '../src/desk/summary.js';
import { technical } from '../src/desk/technical.js';
import { groupEvidence } from '../src/desk/provenance.js';
import { qualification } from '../src/desk/qualification.js';

function recheck(data: Buffer): Buffer {
  const body = data.subarray(0, -32);
  return Buffer.concat([body, digest(body)]);
}

/** Walk the framing to locate the byte range of a chosen record. */
function recordRange(bundle: MatchBundle, sequence: number): { start: number; end: number } {
  const bytes = encodeMatch(bundle);
  let offset = 10 + bundle.match.length + 1 + bundle.recorder.length + 1 + 4 + 2;
  for (const action of bundle.actions) {
    const size = bytes.readUInt16LE(offset);
    const start = offset + 2;
    const end = start + size;
    if (action.sequence === sequence) {
      return { start, end };
    }
    offset = end;
  }
  throw new Error(`sequence ${sequence} not found`);
}

function corruptRecord(bundle: MatchBundle, sequence: number, delta: number, fixChecksum = true): Buffer {
  const original = encodeMatch(bundle);
  const { start, end } = recordRange(bundle, sequence);
  const target = Math.min(start + delta, end - 1);
  original[target] ^= 0xff;
  return fixChecksum ? recheck(original) : original;
}

/** Flip the review target's high byte so the value leaves the legal range while
 *  the tag and sequence header stay readable. */
function corruptReviewTarget(bundle: MatchBundle, sequence: number): Buffer {
  const original = encodeMatch(bundle);
  const { end } = recordRange(bundle, sequence);
  original[end - 2] = 0xff;
  return recheck(original);
}

function reviewed(overturnGoal: boolean, overturnCard = false): MatchBundle {
  const actions: Action[] = [
    { sequence: 1, second: 0, kind: 'start' },
    { sequence: 2, second: 34, kind: 'goal', side: 'home', actor: 1, own: false },
    { sequence: 3, second: 80, kind: 'card', side: 'away', actor: 2, card: 'red' },
    { sequence: 4, second: 120, kind: 'review', target: 2, outcome: overturnGoal ? 'overturned' : 'upheld' },
  ];
  if (overturnCard) {
    actions.push({ sequence: 5, second: 140, kind: 'review', target: 3, outcome: 'overturned' });
  }
  actions.push(
    { sequence: actions.length + 1, second: 310, kind: 'half' },
    { sequence: actions.length + 2, second: 310, kind: 'resume' },
    { sequence: actions.length + 3, second: 610, kind: 'finish' },
  );
  return { match: 'creek-bay', recorder: 'field-one', serial: 7, actions };
}

test('review records round trip through the binary format and editable compiler path', () => {
  const bundle = reviewed(false);
  const bytes = encodeMatch(bundle);
  const decoded = decodeMatch(bytes);
  assert.equal(decoded.actions[3].kind, 'review');
  assert.deepEqual(decoded.actions[3], { sequence: 4, second: 120, kind: 'review', target: 2, outcome: 'upheld' });
  assert.equal(encodeMatch(decoded).equals(bytes), true);
});

test('an upheld review keeps the goal while an overturned review removes it with provenance', () => {
  const kept = audit(league, [packet(reviewed(false))]);
  const keptMatch = kept.matches[0];
  assert.deepEqual(keptMatch.score, [1, 0]);
  assert.deepEqual(keptMatch.annulled, []);
  assert.equal(kept.standings.find(r => r.team === 'creek')?.points, 3);

  const overturned = audit(league, [packet(reviewed(true))]);
  const match = overturned.matches[0];
  assert.deepEqual(match.score, [0, 0]);
  assert.deepEqual(match.annulled, [2]);
  assert.equal(match.events[1].annulled, true);
  assert.equal(match.events[3].reviewOutcome, 'overturned');
  // The overturned goal cannot award points even though the match finished.
  assert.equal(overturned.standings.find(r => r.team === 'creek')?.points, 1);
  const board = groupEvidence(overturned, 'a');
  assert.deepEqual(board.matches[0].scoringEvents.map(e => e.annulled), [true]);
});

test('overturning a red card reinstates the player and clears the disciplinary record', () => {
  const report = audit(league, [packet(reviewed(true, true))]);
  const match = report.matches[0];
  assert.deepEqual(match.lineups[1].released, []);
  assert.ok(match.lineups[1].active.includes(2));
  const cards = discipline(report, 'a');
  assert.deepEqual(cards.records, []);
  const briefing = technical(league, match);
  const player = briefing.players.find(p => p.player === 'bay-2');
  assert.equal(player?.red, 0);
  assert.equal(player?.yellow, 0);
});

test('overturning the second yellow reinstates the player while the first caution stands', () => {
  const bundle: MatchBundle = {
    match: 'creek-bay', recorder: 'field-one', serial: 12,
    actions: [
      { sequence: 1, second: 0, kind: 'start' },
      { sequence: 2, second: 60, kind: 'card', side: 'away', actor: 2, card: 'yellow' },
      { sequence: 3, second: 180, kind: 'card', side: 'away', actor: 2, card: 'yellow' },
      { sequence: 4, second: 220, kind: 'review', target: 3, outcome: 'overturned' },
      { sequence: 5, second: 310, kind: 'half' },
      { sequence: 6, second: 310, kind: 'resume' },
      { sequence: 7, second: 610, kind: 'finish' },
    ],
  };
  const match = audit(league, [packet(bundle)]).matches[0];
  assert.ok(match.lineups[1].active.includes(2));
  assert.deepEqual(match.lineups[1].released, []);
  const record = discipline(audit(league, [packet(bundle)]), 'a').records[0];
  assert.equal(record.warnings.length, 1);
  assert.equal(record.dismissals.length, 0);
});

test('overturning the first of two yellows leaves the still-valid dismissal in place', () => {
  const bundle: MatchBundle = {
    match: 'creek-bay', recorder: 'field-one', serial: 13,
    actions: [
      { sequence: 1, second: 0, kind: 'start' },
      { sequence: 2, second: 60, kind: 'card', side: 'away', actor: 2, card: 'yellow' },
      { sequence: 3, second: 180, kind: 'card', side: 'away', actor: 2, card: 'yellow' },
      { sequence: 4, second: 220, kind: 'review', target: 2, outcome: 'overturned' },
      { sequence: 5, second: 310, kind: 'half' },
      { sequence: 6, second: 310, kind: 'resume' },
      { sequence: 7, second: 610, kind: 'finish' },
    ],
  };
  const match = audit(league, [packet(bundle)]).matches[0];
  assert.ok(!match.lineups[1].active.includes(2));
  assert.deepEqual(match.lineups[1].released, [2]);
  const record = discipline(audit(league, [packet(bundle)]), 'a').records[0];
  assert.equal(record.warnings.length, 1);
  assert.equal(record.dismissals[0].cause, 'second-yellow');
});

test('a review must target an existing goal or card and cannot review the same target twice', () => {
  const base = reviewed(false).actions;
  const duplicate: MatchBundle = {
    ...reviewed(false),
    actions: [
      ...base.slice(0, 4),
      { sequence: 5, second: 130, kind: 'review', target: 2, outcome: 'upheld' },
      ...base.slice(4).map(a => ({ ...a, sequence: a.sequence + 1 })),
    ],
  };
  assert.throws(() => audit(league, [packet(duplicate)]), /already reviewed/);
  const stray: MatchBundle = {
    ...reviewed(false),
    actions: reviewed(false).actions.map(a =>
      a.kind === 'review' ? { ...a, target: 40 } : a),
  };
  const strayReport = audit(league, [packet(stray)]);
  assert.equal(strayReport.matches[0].defects[0].kind, 'review-target');
  assert.equal(strayReport.quarantine.length, 1);
});

test('a damaged remark is isolated as remark impact and never converted into an empty remark', () => {
  const withRemark: MatchBundle = {
    ...first,
    actions: [
      ...first.actions.slice(0, 3),
      { sequence: 4, second: 200, kind: 'remark', text: '裁判附注：现场确认无误' },
      ...first.actions.slice(3).map(a => ({ ...a, sequence: a.sequence + 1 })),
    ],
  };
  const damaged = corruptRecord(withRemark, 4, 6);
  const strict = () => decodeMatch(damaged);
  assert.throws(strict, MatchError);
  const recovered = recoverMatch(damaged);
  assert.equal(recovered.verified, true);
  assert.equal(recovered.defects.length, 1);
  assert.equal(recovered.defects[0].impact, 'remark');
  assert.equal(recovered.defects[0].sequence, 4);
  // The damaged bytes are absent, not silently admitted as a blank remark.
  assert.equal(recovered.actions.some(a => a.kind === 'remark' && a.sequence === 4), false);
  assert.equal(blocksScore(recovered.defects), false);
  assert.equal(blocksDiscipline(recovered.defects), false);

  const report = audit(league, [damaged]);
  const match = report.matches[0];
  assert.equal(match.remarkOnlyDamage, true);
  assert.equal(match.scoreConfirmed, true);
  assert.equal(match.disciplineConfirmed, true);
  assert.equal(match.phase, 'finished');
  // Optional-remark damage still allows the confirmed result to be processed.
  assert.equal(report.standings.find(r => r.team === 'creek')?.points, 3);
  assert.deepEqual(report.coverage[0].final, ['creek-bay']);
  assert.equal(report.quarantine[0].defects[0].impact, 'remark');
});

test('a damaged goal record keeps the briefing visible but blocks confirmed points and qualification', () => {
  const damaged = corruptRecord(first, 2, 6);
  const recovered = recoverMatch(damaged);
  assert.equal(recovered.defects[0].impact, 'score');
  assert.equal(blocksScore(recovered.defects), true);

  const report = audit(league, [damaged]);
  const match = report.matches[0];
  assert.equal(match.phase, 'finished');
  assert.equal(match.scoreConfirmed, false);
  assert.equal(match.disciplineConfirmed, true);
  assert.equal(match.events.length, first.actions.length - 1);
  // Provenance-bearing technical briefing still comes out.
  const briefing = technical(league, match);
  assert.equal(briefing.fingerprint, match.fingerprint);
  assert.equal(briefing.scoreConfirmed, false);
  assert.equal(briefing.defects[0].impact, 'score');
  // No confirmed points, and the fixture is blocked rather than final.
  assert.ok(report.standings.every(row => row.played === 0 && row.points === 0));
  assert.deepEqual(report.coverage[0].blocked, ['creek-bay']);
  assert.deepEqual(report.coverage[0].final, []);
  assert.equal(report.coverage[0].allFinal, false);
  assert.equal(qualification(report, 'a', 1).complete, false);
  assert.ok(qualification(report, 'a', 1).pending.includes('creek-bay'));
  const board = groupEvidence(report, 'a');
  assert.equal(board.matches[0].scoreConfirmed, false);
  assert.equal(board.quarantine.length, 1);
});

test('a damaged card leaves points intact but moves discipline to an explicit unconfirmed list', () => {
  const damaged = corruptRecord(first, 3, 5);
  const recovered = recoverMatch(damaged);
  assert.equal(recovered.defects[0].impact, 'discipline');
  const report = audit(league, [damaged]);
  const match = report.matches[0];
  assert.equal(match.scoreConfirmed, true);
  assert.equal(match.disciplineConfirmed, false);
  // Goals survived: standings still count the finished result.
  assert.equal(report.standings.find(r => r.team === 'creek')?.points, 3);
  const cards = discipline(report, 'a');
  assert.deepEqual(cards.records, []);
  assert.deepEqual(cards.unconfirmed.map(u => u.fixture), ['creek-bay']);
  assert.match(cards.unconfirmed[0].reasons[0], /^discipline:/);
});

test('verified discipline from a score-damaged match remains queryable', () => {
  // Only the goal segment is damaged; the two yellow cards are intact.
  const damaged = corruptRecord(first, 2, 6);
  const report = audit(league, [damaged]);
  const cards = discipline(report, 'a');
  assert.equal(cards.unconfirmed.length, 0);
  const record = cards.records.find(r => r.player === 'bay-2');
  assert.ok(record);
  assert.equal(record.warnings.length, 2);
  assert.equal(record.dismissals[0].cause, 'second-yellow');
  assert.equal(record.dismissals[0].digest, report.matches[0].fingerprint);
});

test('a damaged review blocks both score and discipline confirmation', () => {
  const bundle = reviewed(true);
  const damaged = corruptReviewTarget(bundle, 4);
  const recovered = recoverMatch(damaged);
  assert.equal(recovered.defects[0].impact, 'review');
  assert.equal(blocksScore(recovered.defects), true);
  assert.equal(blocksDiscipline(recovered.defects), true);
  const report = audit(league, [damaged]);
  assert.equal(report.matches[0].scoreConfirmed, false);
  assert.equal(report.matches[0].disciplineConfirmed, false);
});

test('a correct later packet repairs a quarantined fixture and records the supersession', () => {
  const damaged = corruptRecord(first, 2, 6);
  const repair = packet({ ...first, serial: 9 });
  const report = audit(league, [damaged, repair]);
  const match = report.matches.find(m => m.fixture === 'creek-bay')!;
  assert.equal(match.fingerprint, decodeMatch(repair).fingerprint);
  assert.equal(match.scoreConfirmed, true);
  assert.deepEqual(match.defects, []);
  assert.equal(report.quarantine[0].repairedBy, match.fingerprint);
  assert.equal(report.standings.find(r => r.team === 'creek')?.points, 3);
});

test('a damaged packet cannot overwrite already accepted evidence for the same fixture', () => {
  const valid = packet();
  const damaged = corruptRecord({ ...first, serial: 11 }, 2, 6);
  assert.throws(() => audit(league, [valid, damaged]), /already has accepted evidence/);
});

test('identical damaged copies are idempotent and keep a single quarantine entry', () => {
  const damaged = corruptRecord(first, 2, 6);
  const report = audit(league, [damaged, damaged]);
  assert.equal(report.duplicates, 1);
  assert.equal(report.quarantine.length, 1);
});

test('checksum-only corruption with intact records is reported rather than silently approved', () => {
  const bytes = packet();
  bytes[14] ^= 1; // serial byte; framing and records still parse
  const recovered = recoverMatch(bytes);
  assert.equal(recovered.verified, false);
  assert.equal(recovered.defects[0].kind, 'checksum');
  assert.equal(recovered.defects.length, 1);
  assert.equal(blocksScore(recovered.defects), true);
});

test('a checksum mismatch is always reported even when a record fault explains it', () => {
  // Corrupt a record without recomputing the outer checksum.
  const original = encodeMatch(first);
  const range = (() => {
    let offset = 10 + first.match.length + 1 + first.recorder.length + 1 + 4 + 2;
    for (const action of first.actions) {
      const size = original.readUInt16LE(offset);
      const start = offset + 2;
      const end = start + size;
      if (action.sequence === 2) {
        return { start, end };
      }
      offset = end;
    }
    throw new Error('missing record');
  })();
  original[range.end - 1] ^= 0xff;
  const recovered = recoverMatch(original);
  assert.equal(recovered.verified, false);
  assert.deepEqual([...new Set(recovered.defects.map(d => d.kind))].sort(),
    ['checksum', 'record']);
});

test('unrecoverable framing still fails closed instead of fabricating records', () => {
  const bytes = packet();
  assert.throws(() => recoverMatch(bytes.subarray(0, -1)), /declared size/);
  const badMagic = Buffer.from(bytes);
  badMagic[0] = 0;
  assert.throws(() => recoverMatch(recheck(badMagic)), /magic/);
});

test('an unresolvable review target quarantines the match instead of aborting the audit', () => {
  const bundle: MatchBundle = {
    ...first,
    actions: [
      ...first.actions.slice(0, 9),
      { sequence: 10, second: 580, kind: 'review', target: 40, outcome: 'upheld' },
    ],
  };
  const report = audit(league, [packet(bundle)]);
  const match = report.matches[0];
  assert.equal(match.defects[0].kind, 'review-target');
  assert.equal(match.scoreConfirmed, false);
  assert.equal(match.disciplineConfirmed, false);
  const review = match.events.find(e => e.action.kind === 'review')!;
  assert.equal(review.applied, false);
  assert.equal(report.quarantine.length, 1);
});

test('damage to one packet never hides confirmed decisions from other fixtures', () => {
  const damaged = corruptRecord(first, 2, 6);
  const report = audit(league, [damaged, packet(second)]);
  // The second fixture finished cleanly and still earns its draw point.
  const pineCreek = report.matches.find(m => m.fixture === 'pine-creek')!;
  assert.equal(pineCreek.scoreConfirmed, true);
  assert.equal(report.standings.find(r => r.team === 'pine')?.points, 1);
  // Creek's only confirmed points come from the clean draw, not the blocked match.
  const creek = report.standings.find(r => r.team === 'creek')!;
  assert.equal(creek.points, 1);
  assert.deepEqual(creek.sources, ['pine-creek']);
});
