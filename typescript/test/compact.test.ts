import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { faults } from '../src/check.ts';
import { DEFAULTS, type Layout, refusal, type SearchOptions, search, spread } from '../src/fill.ts';
import { compactTurn, outlineOf, place } from '../src/outline.ts';
import type { Outline } from '../src/types.ts';
import { box, bracket, ring } from './shapes.ts';

const module = new WebAssembly.Module(readFileSync(new URL('../../rust/sparrow.wasm', import.meta.url)));
const bed = { width: 120, depth: 120 };
const turned = (outline: Outline, angle: number) => place(outline, { item: 0, x: 0, y: 0, angle });
const lBracket = outlineOf(bracket(60, 45, 15));

function best(outline: Outline, options: Partial<SearchOptions>, using: WebAssembly.Module | null = null) {
  const items = [{ outline, count: 1 }];
  let last: Layout | null = null;
  for (const layout of search(using, items, bed, { ...DEFAULTS, ...options }, () => performance.now())) {
    if (!layout) continue;
    assert.deepEqual(faults(items, bed, 2, layout.placements), [], 'the angles are those of the part as it was given');
    assert.ok(layout.sets > (last?.sets ?? 0));
    last = layout;
  }
  return last;
}

test('the turn undoes the angle of a box', () => {
  for (const angle of [-40, -10, 5, 30, 44]) {
    assert.ok(Math.abs(compactTurn(turned(outlineOf(box(60, 20)), angle)) + angle) < 1e-3);
  }
});

test('a part that is compact already is not turned', () => {
  assert.equal(compactTurn(outlineOf(box(60, 20))), 0);
  assert.equal(compactTurn(outlineOf(ring(40, 20))), 0);
});

test('as many fit however the part was turned', () => {
  const straight = best(lBracket, {})!.sets;
  assert.ok(best(turned(lBracket, 30), {})!.sets < straight, 'the reason for the option');
  for (const angle of [15, 30, 45, 60, 90, 120, 180, 270]) assert.equal(best(turned(lBracket, angle), { compact: true })!.sets, straight);
});

test('Sparrow finds as many too', () => {
  for (const angle of [0, 30]) {
    const layout = best(turned(lBracket, angle), { compact: true, sets: { from: 1, to: 8 } }, module);
    assert.equal(layout?.sets, 8);
  }
});

test('one count ends at the first way that holds it', () => {
  assert.equal(best(turned(lBracket, 30), { compact: true, sets: { from: 6, to: 6 } })?.sets, 6);
  assert.equal(best(turned(lBracket, 30), { sets: { from: 6, to: 6 } }), null);
});

test('a part that fits one way only is not refused', () => {
  const wide = turned(outlineOf(box(116, 60)), 20);
  const long = turned(outlineOf(box(140, 5)), 45);
  for (const outline of [wide, long]) assert.equal(refusal(outline, 5, bed, { ...DEFAULTS, compact: true }), null);
  assert.equal(refusal(wide, 5, bed, DEFAULTS), 'too_large');
  const items = [wide, long].map((outline) => ({ outline, count: 1 }));
  const beds = spread(items, bed, { ...DEFAULTS, compact: true })!;
  assert.deepEqual(beds.flat().map(({ item }) => item).sort(), [0, 1]);
  for (const placements of beds) assert.deepEqual(faults(items, bed, 2, placements), []);
});

test('the time is for both ways together', () => {
  let now = 0;
  const clock = () => (now += 1000);
  const items = [{ outline: turned(lBracket, 30), count: 1 }];
  for (const _ of search(module, items, bed, { ...DEFAULTS, compact: true, seconds: 40, idleSeconds: 500 }, clock));
  assert.ok(now < 60_000, `${now / 1000} seconds`);
});
