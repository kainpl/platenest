import { bitmap, overBeds } from './bitmap.ts';
import { regionOf } from './bed.ts';
import { faults } from './check.ts';
import { attempt, type Clock } from './module.ts';
import { areaOf, boundsOf, compactTurn, place } from './outline.ts';
import { rows } from './rows.ts';
import type { Bed, Item, Outline, Placement } from './types.ts';

export interface SearchOptions {
  /** Millimetres between two copies; half of it is kept to the edges of the bed. */
  spacing: number;
  /** Allowed angles in degrees. */
  rotations: readonly number[];
  /** Tries every part from the turn that gives it the smallest rectangle too, and `rotations` from there. */
  compact?: boolean;
  /** Moves the finished group to the middle of the bed. */
  centre: boolean;
  /** How many sets to look for. The same number twice asks for exactly that many. */
  sets: { from: number; to: number };
  /** The search ends this long after the last better layout, and after `seconds` in any case. */
  idleSeconds: number;
  seconds: number;
  seed: number;
}

export const DEFAULTS: SearchOptions = {
  spacing: 2,
  rotations: [0, 90, 180, 270],
  compact: false,
  centre: true,
  sets: { from: 1, to: 1000 },
  idleSeconds: 30,
  seconds: 120,
  seed: 1,
};

export interface Layout {
  sets: number;
  way: 'rows' | 'bitmap' | 'sparrow';
  placements: Placement[];
}

/** The module counts in single precision; this much more spacing keeps the asked one. */
const SPARE = 0.002;
/** No attempt is longer, so that another seed gets its chance. */
const ATTEMPT_SECONDS = 15;

export type Refusal = 'empty_mesh' | 'too_tall' | 'too_large';

/** Why a part cannot be printed on an empty bed; `null` when it can. */
export function refusal(
  outline: Outline,
  height: number,
  bed: Bed,
  options: Pick<SearchOptions, 'spacing' | 'rotations' | 'compact'>,
): Refusal | null {
  const { spacing, rotations, compact } = options;
  checkBed(bed, spacing, rotations);
  if (outline.length === 0) return 'empty_mesh';
  if (bed.height !== undefined && height > bed.height + 1e-6) return 'too_tall';
  if (compact) {
    const turns = new Set([0, compactTurn(outline)]);
    const reasons = [...turns].map((angle) => refusal(turned(outline, angle), height, bed, { spacing, rotations }));
    return reasons.includes(null) ? null : reasons[0]!;
  }
  const item = { outline, count: 1 };
  if (isPlain(bed) && rows([item], bed, spacing, rotations)) return null; // exact, where the bitmap has pixels
  return bitmap([item], bed, { spacing, rotations, sets: { from: 1, to: 1 } }).next().value ? null : 'too_large';
}

const turned = (outline: Outline, angle: number) => place(outline, { item: 0, x: 0, y: 0, angle });

/** The parts, each turned by so many degrees before `rotations` turn it further. */
interface Pose {
  items: Item[];
  turns: number[];
}

/**
 * The parts as they lie; with `compact` the parts in their smallest rectangles before that. The two are searched one
 * after the other, because with the angles of both at once a search finds fewer. A part that fits the bed one way only
 * is that way in both.
 */
function posesOf(items: readonly Item[], bed: Bed, { spacing, rotations, compact }: SearchOptions): Pose[] {
  const own: Pose = { items: [...items], turns: items.map(() => 0) };
  if (!compact) return [own];
  const small: Pose = { items: [...items], turns: [...own.turns] };
  items.forEach((item, i) => {
    const angle = compactTurn(item.outline);
    if (angle === 0) return;
    const fits = ({ outline }: Item) => refusal(outline, 0, bed, { spacing, rotations }) === null;
    const other = { ...item, outline: turned(item.outline, angle) };
    if (!fits(other)) return;
    for (const pose of fits(item) ? [small] : [small, own]) [pose.items[i], pose.turns[i]] = [other, angle];
  });
  return small.turns.some((angle, i) => angle !== own.turns[i]) ? [small, own] : [own];
}

/** Placements of the turned parts as placements of the parts as they were given. */
const given = ({ turns }: Pose, placements: Placement[]) =>
  placements.map((p) => (turns[p.item] === 0 ? p : { ...p, angle: (p.angle + turns[p.item]! + 360) % 360 }));

/**
 * Looks for a layout with as many sets as fit. Yields every better layout, and `null` after an attempt without one, so
 * the caller can stop between any two. It blocks while an attempt runs and belongs in a worker.
 *
 * Straight rows come first, because they are easier to clear. The bitmap continues with one set more, and Sparrow after
 * it. Rows and Sparrow need a bed that is a plain rectangle, and Sparrow the module and parts in one piece.
 *
 * With `compact` all of it runs a second time for the parts as they lie, from one set more than was found. Each of the
 * two ends after `idleSeconds`, both together after `seconds`.
 */
export function* search(
  module: WebAssembly.Module | null,
  items: readonly Item[],
  bed: Bed,
  options: SearchOptions,
  clock: Clock,
): Generator<Layout | null, void> {
  check(items, bed, options);
  const start = clock();
  let { from, to } = options.sets;
  for (const pose of posesOf(items, bed, options)) {
    if (from > to || clock() - start > options.seconds * 1000) return;
    for (const layout of searched(module, pose.items, bed, { ...options, sets: { from, to } }, clock, start)) {
      if (layout) from = layout.sets + 1;
      yield layout && { ...layout, placements: given(pose, layout.placements) };
    }
  }
}

function* searched(
  module: WebAssembly.Module | null,
  items: readonly Item[],
  bed: Bed,
  options: SearchOptions,
  clock: Clock,
  start: number,
): Generator<Layout | null, void> {
  const { spacing, rotations, sets, idleSeconds, seconds } = options;
  let better = clock();
  const times = (count: number) => items.map((item) => ({ ...item, count: item.count * count }));
  const accept = (count: number, way: Layout['way'], placements: Placement[]): Layout | null => {
    const moved = options.centre ? centred(items, bed, placements, spacing) : placements;
    return faults(items, bed, spacing, moved).length === 0 ? { sets: count, way, placements: moved } : null;
  };

  let next = sets.from;
  let straight: Placement[] | null = null;
  for (; isPlain(bed) && next <= sets.to; next++) {
    const placements = rows(times(next), bed, spacing, rotations);
    if (!placements) break;
    straight = placements;
  }
  if (straight) yield accept(next - 1, 'rows', straight);

  for (const { sets: count, placements } of bitmap(items, bed, { spacing, rotations, sets: { from: next, to: sets.to } })) {
    const layout = accept(count, 'bitmap', placements);
    if (layout) {
      better = clock();
      next = count + 1;
    }
    yield layout;
    if (clock() - better > idleSeconds * 1000 || clock() - start > seconds * 1000) return;
  }

  // Sparrow knows one closed outline a part
  if (!module || !isPlain(bed) || items.some(({ outline }) => outline.length !== 1)) return;
  const covered = items.reduce((sum, { outline, count }) => {
    return sum + count * areaOf([{ outer: outline[0]!.outer, holes: [] }]);
  }, 0);
  for (let seed = options.seed; next <= sets.to && next * covered <= bed.width * bed.depth; seed++) {
    const now = clock();
    const left = Math.min(better / 1000 + idleSeconds, start / 1000 + seconds) - now / 1000;
    if (left <= 0) return;
    const request = {
      items: times(next).map(({ outline, count }) => ({ outline: outline[0]!.outer, count })),
      width: bed.width,
      height: bed.depth,
      spacing: spacing + SPARE,
      rotations,
      seconds: Math.min(ATTEMPT_SECONDS, left),
      seed,
    };
    const { placements } = attempt(module, request, clock);
    const layout = placements.length > 0 ? accept(next, 'sparrow', placements) : null;
    if (layout) {
      better = clock();
      next++;
    }
    yield layout;
  }
}

/** One set on as few beds as it takes, as the placements of each bed. Null when a part does not fit an empty one. */
export function spread(items: readonly Item[], bed: Bed, options: SearchOptions): Placement[][] | null {
  check(items, bed, options);
  let best: { size: number; beds: Placement[][] } | null = null;
  for (const pose of posesOf(items, bed, options)) {
    const found = overBeds(pose.items, bed, options);
    if (!found || (best && best.size <= found.size)) continue;
    const beds = found.beds.map((placements) =>
      given(pose, options.centre ? centred(pose.items, bed, placements, options.spacing) : placements),
    );
    best = { size: found.size, beds };
  }
  return best && best.beds;
}

const isPlain = ({ allowed = [], excluded = [] }: Bed) => allowed.length + excluded.length === 0;

function demand(holds: boolean, what: string) {
  if (!holds) throw new RangeError(what);
}

function checkBed(bed: Bed, spacing: number, rotations: readonly number[]) {
  demand(bed.width > 0 && bed.depth > 0 && Number.isFinite(bed.width + bed.depth), 'the bed needs a width and a depth');
  demand(spacing >= 0 && Number.isFinite(spacing), 'spacing must be a number from 0');
  demand(rotations.length > 0 && rotations.every(Number.isFinite), 'rotations need at least one angle');
}

function check(items: readonly Item[], bed: Bed, { spacing, rotations, sets, idleSeconds, seconds }: SearchOptions) {
  const whole = (value: number) => Number.isInteger(value) && value >= 1;
  checkBed(bed, spacing, rotations);
  demand(items.length > 0 && items.every(({ outline }) => outline.length > 0), 'every item needs an outline');
  demand(items.every(({ count }) => whole(count)), 'every count must be a whole number from 1');
  demand(whole(sets.from) && whole(sets.to) && sets.from <= sets.to, 'sets must be whole numbers from 1 in order');
  demand(idleSeconds > 0 && seconds > 0, 'idleSeconds and seconds must be positive');
}

function centred(items: readonly Item[], bed: Bed, placements: Placement[], spacing: number): Placement[] {
  const all = placements.map((placement) => boundsOf(place(items[placement.item]!.outline, placement)));
  const middle = (low: 0 | 1, high: 2 | 3) =>
    (Math.min(...all.map((bounds) => bounds[low])) + Math.max(...all.map((bounds) => bounds[high]))) / 2;
  const region = regionOf(bed, 0);
  const [x0, y0, x1, y1] = region ? boundsOf(region.map((outer) => ({ outer, holes: [] }))) : [0, 0, bed.width, bed.depth];
  const [dx, dy] = [(x0 + x1) / 2 - middle(0, 2), (y0 + y1) / 2 - middle(1, 3)];
  // all the way on a plain bed; else as far as an excluded corner or a round edge lets the group go
  for (let step = 16; step > 0; step--) {
    const moved = placements.map((p) => ({ ...p, x: p.x + (dx * step) / 16, y: p.y + (dy * step) / 16 }));
    if (!region || moved.every((placement) => faults(items, bed, spacing, [placement]).length === 0)) return moved;
  }
  return placements;
}
