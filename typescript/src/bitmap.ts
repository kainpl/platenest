/**
 * Lays parts out on a bitmap: any bed, excluded areas, parts on several feet and parts inside the holes of others.
 *
 * The rules are those of `packing.py` and `plate.py` of platenest by Valeriy V. Pushkar: copies go one at a time to the
 * free position with the least gravity, over all rotations; a run is an order and a gravity, and the best run counts.
 * Changed: where a part cannot be is a bitmap of its own that grows with every copy laid, in place of correlating the
 * whole bed for each copy; and the distance between two pixels is exact, so no extra pixel is needed.
 */
import { regionOf } from './bed.ts';
import { areaOf, boundsOf, place } from './outline.ts';
import type { Bed, Item, Outline, Placement, Point } from './types.ts';

/** Millimetres a pixel. */
const PIXEL = 0.5;
/** Pixels that are rounding: an edge this close to the grid is on it. */
const ROUNDING = 1e-3;

/** A bitmap, 32 pixels a word. */
export class Bits {
  readonly width: number;
  readonly height: number;
  readonly stride: number;
  readonly words: Uint32Array;

  constructor(width: number, height: number, words?: Uint32Array) {
    this.width = width;
    this.height = height;
    this.stride = Math.ceil(width / 32);
    this.words = words ?? new Uint32Array(this.stride * height);
  }

  copy(): Bits {
    return new Bits(this.width, this.height, this.words.slice());
  }

  has(x: number, y: number): boolean {
    return ((this.words[y * this.stride + (x >> 5)]! >>> (x & 31)) & 1) === 1;
  }

  /** Sets the pixels of row `y` from `from` up to, not including, `to`. */
  fill(from: number, to: number, y: number) {
    for (let x = Math.max(0, from), end = Math.min(this.width, to); x < end; ) {
      const bits = Math.min(32 - (x & 31), end - x);
      this.words[y * this.stride + (x >> 5)]! |= (bits === 32 ? -1 : (1 << bits) - 1) << (x & 31);
      x += bits;
    }
  }

  /** Adds another bitmap, its corner at `dx`, `dy`. What reaches over an edge is left out. */
  add(other: Bits, dx: number, dy: number) {
    const [shift, move] = [dx & 31, dx >> 5];
    for (let y = Math.max(0, -dy); y < Math.min(other.height, this.height - dy); y++) {
      const to = (y + dy) * this.stride;
      for (let i = 0; i < other.stride; i++) {
        const word = other.words[y * other.stride + i]!;
        if (word === 0) continue;
        const at = i + move;
        if (at >= 0 && at < this.stride) this.words[to + at]! |= word << shift;
        if (shift > 0 && at + 1 >= 0 && at + 1 < this.stride) this.words[to + at + 1]! |= word >>> (32 - shift);
      }
    }
  }

  /** The first pixel of a row that is not set, or -1. */
  firstFree(y: number): number {
    for (let i = 0; i < this.stride; i++) {
      const free = ~this.words[y * this.stride + i]!;
      if (free === 0) continue;
      const x = 32 * i + 31 - Math.clz32(free & -free);
      return x < this.width ? x : -1;
    }
    return -1;
  }
}

type Run = readonly [y: number, from: number, to: number];

export function runsOf(bits: Bits): Run[] {
  const runs: Run[] = [];
  for (let y = 0; y < bits.height; y++) {
    for (let x = 0; x < bits.width; x++) {
      if (!bits.has(x, y)) continue;
      const from = x;
      while (x < bits.width && bits.has(x, y)) x++;
      runs.push([y, from, x]);
    }
  }
  return runs;
}

/** Adds to `target` every sum of a pixel of `bits` and a pixel of `runs`, moved by `dx`, `dy`. */
export function dilate(target: Bits, bits: Bits, runs: readonly Run[], dx: number, dy: number) {
  // the bitmap drawn out to the right by 1, 2, 4, … pixels; two of those make a run of any length
  const drawn = [bits];
  const longest = Math.max(0, ...runs.map(([, from, to]) => to - from));
  for (let length = 1; 2 * length <= longest; length *= 2) {
    const last = drawn.at(-1)!;
    const next = new Bits(bits.width + 2 * length - 1, bits.height);
    next.add(last, 0, 0);
    next.add(last, length, 0);
    drawn.push(next);
  }
  for (const [y, from, to] of runs) {
    const power = 31 - Math.clz32(to - from);
    target.add(drawn[power]!, from + dx, y + dy);
    if (2 ** power < to - from) target.add(drawn[power]!, to - 2 ** power + dx, y + dy);
  }
}

/** The pixels the paths cover any part of, by the even-odd rule. One unit is one pixel. */
export function raster(paths: readonly (readonly Point[])[], width: number, height: number): Bits {
  const bits = new Bits(width, height);
  const middles: number[][] = Array.from({ length: height }, () => []);
  for (const path of paths) {
    path.forEach((a, i) => {
      const b = path[(i + 1) % path.length]!;
      const [[x0, y0], [x1, y1]] = a[1] <= b[1] ? [a, b] : [b, a];
      const at = (y: number) => (y1 === y0 ? x0 : x0 + ((y - y0) / (y1 - y0)) * (x1 - x0));
      for (let y = Math.max(0, Math.floor(y0 + ROUNDING)); y < height && y + ROUNDING < y1; y++) {
        if (y0 <= y + 0.5 && y + 0.5 < y1) middles[y]!.push(at(y + 0.5));
        const ends = [at(Math.max(y0, y + ROUNDING)), at(Math.min(y1, y + 1 - ROUNDING))];
        bits.fill(Math.floor(Math.min(...ends) + ROUNDING), Math.ceil(Math.max(...ends) - ROUNDING), y);
      }
      if (y1 - y0 <= ROUNDING) {
        const [y, from, to] = [Math.floor(y0), Math.min(x0, x1), Math.max(x0, x1)];
        const onGrid = Math.abs(y0 - Math.round(y0)) <= ROUNDING;
        if (!onGrid && y >= 0 && y < height) bits.fill(Math.floor(from + ROUNDING), Math.ceil(to - ROUNDING), y);
      }
    });
  }
  middles.forEach((crossings, y) => {
    crossings.sort((a, b) => a - b);
    // from the middle of one pixel to the middle of another; the pixels under the edges are set already
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      bits.fill(Math.ceil(crossings[i]! - 0.5), Math.floor(crossings[i + 1]! - 0.5) + 1, y);
    }
  });
  return bits;
}

/** A part turned one way. */
interface Shape {
  item: number;
  angle: number;
  bits: Bits;
  /** Runs of the part turned by half a turn: `runs` of -pixel. */
  mirrored: Run[];
  /** Where pixels of another part are too near, its corner at -`reach`. */
  grown: Bits;
  /** From the bitmap's corner to the part's (0, 0), millimetres. */
  x: number;
  y: number;
  /** Positions on an empty bed that are not free. */
  taken: Bits;
}

type Gravity = 'y' | 'x' | 'xy';
const GRAVITIES: readonly Gravity[] = ['y', 'x', 'xy'];

/** The pixels closer to a pixel than `spacing`, as runs around it. */
function nearby(spacing: number): { reach: number; runs: Run[] } {
  const far = spacing / PIXEL - ROUNDING;
  if (far <= 0) return { reach: 0, runs: [[0, 0, 1]] };
  const reach = Math.ceil(far);
  const runs: Run[] = [];
  for (let y = -reach; y <= reach; y++) {
    let x = 0;
    while (Math.hypot(x, Math.max(0, Math.abs(y) - 1)) < far) x++; // pixels x + 1 apart have x between them
    if (x > 0) runs.push([y, -x, x + 1]);
  }
  return { reach, runs };
}

function mirror(bits: Bits): Run[] {
  return runsOf(bits).map(([y, from, to]) => [-y, 1 - to, 1 - from] as const);
}

interface Grid {
  width: number;
  height: number;
  blocked: Bits;
}

function bedBits(bed: Bed, spacing: number): Grid {
  const [width, height] = [bed.width, bed.depth].map((size) => Math.ceil(size / PIXEL - ROUNDING)) as [number, number];
  const half = spacing / 2;
  const inner: Point[][] = [[
    [half, half], [bed.width - half, half], [bed.width - half, bed.depth - half], [half, bed.depth - half],
  ]];
  const region = regionOf(bed, half) ?? inner;
  const [far, back] = [bed.width + 9, bed.depth + 9];
  // a rectangle around everything with the free region cut out of it
  const around: Point[][] = [[[-9, -9], [far, -9], [far, back], [-9, back]], ...region];
  const pixels = around.map((path) => path.map(([x, y]): Point => [x / PIXEL, y / PIXEL]));
  const nothing = bed.width <= spacing || bed.depth <= spacing;
  return { width, height, blocked: raster(nothing ? pixels.slice(0, 1) : pixels, width, height) };
}

function shapesOf(outline: Outline, item: number, bed: Grid, spacing: number, rotations: readonly number[]): Shape[] {
  const near = nearby(spacing);
  const shapes: Shape[] = [];
  for (const angle of rotations) {
    const turned = place(outline, { item, x: 0, y: 0, angle });
    const [x0, y0, x1, y1] = boundsOf(turned);
    const [width, height] = [x1 - x0, y1 - y0].map((size) => Math.max(1, Math.ceil(size / PIXEL - ROUNDING))) as [number, number];
    if (width > bed.width || height > bed.height) continue;
    const paths = turned.flatMap(({ outer, holes }) => [outer, ...holes]);
    const bits = raster(paths.map((path) => path.map(([x, y]): Point => [(x - x0) / PIXEL, (y - y0) / PIXEL])), width, height);
    if (shapes.some((s) => s.bits.width === width && s.bits.height === height && s.bits.words.every((w, i) => w === bits.words[i]))) {
      continue;
    }
    const mirrored = mirror(bits);
    const grown = new Bits(width + 2 * near.reach, height + 2 * near.reach);
    dilate(grown, bits, near.runs, near.reach, near.reach);
    const taken = new Bits(bed.width - width + 1, bed.height - height + 1);
    dilate(taken, bed.blocked, mirrored, 0, 0);
    shapes.push({ item, angle, bits, mirrored, grown, x: -x0, y: -y0, taken });
  }
  return shapes;
}

interface Copy {
  shape: Shape;
  col: number;
  row: number;
}

/** One run's work: the parts in all rotations, and what each keeps from the others. */
export class Packer {
  readonly #items: readonly Item[];
  readonly #bed: Grid;
  readonly #shapes: Shape[][];
  readonly #reach: number;
  readonly #apart = new Map<Shape, Map<Shape, Bits>>();

  constructor(items: readonly Item[], bed: Bed, spacing: number, rotations: readonly number[]) {
    this.#items = items;
    this.#bed = bedBits(bed, spacing);
    this.#reach = nearby(spacing).reach;
    this.#shapes = items.map(({ outline }, item) => shapesOf(outline, item, this.#bed, spacing, rotations));
  }

  /** Whether an empty bed has a place for every part. */
  get possible(): boolean {
    return this.#shapes.every((turned) => turned.some(({ taken }) => find(taken, 'y')));
  }

  /** Positions of `shape` too near to `laid`, whose corner is at (0, 0). */
  #near(shape: Shape, laid: Shape): { bits: Bits; dx: number; dy: number } {
    const [dx, dy] = [1 - shape.bits.width - this.#reach, 1 - shape.bits.height - this.#reach];
    let known = this.#apart.get(shape);
    if (!known) this.#apart.set(shape, (known = new Map()));
    let bits = known.get(laid);
    if (!bits) {
      bits = new Bits(laid.grown.width + shape.bits.width - 1, laid.grown.height + shape.bits.height - 1);
      dilate(bits, laid.grown, shape.mirrored, shape.bits.width - 1, shape.bits.height - 1);
      known.set(laid, bits);
    }
    return { bits, dx, dy };
  }

  /**
   * Lays `order`, a list of items, on as many beds as it takes, at most `beds`. Ends at the first copy without a place;
   * the copies laid until then are returned. Of positions alike the turn numbered `first` wins, then those after it.
   */
  run(order: Iterable<number>, gravity: Gravity, beds: number, first = 0): Placement[][] {
    const turned = this.#shapes.map((shapes) => [...shapes.slice(first), ...shapes.slice(0, first)]);
    const plates: { taken: Map<Shape, Bits>; copies: Copy[] }[] = [];
    const open = new Map<number, number>(); // beds only ever get fuller
    place: for (const item of order) {
      for (let index = open.get(item) ?? 0; index < beds; index++) {
        if (index === plates.length) plates.push({ taken: new Map(), copies: [] });
        const plate = plates[index]!;
        let best: (Copy & { score: number }) | null = null;
        for (const shape of turned[item]!) {
          let taken = plate.taken.get(shape);
          if (!taken) {
            taken = shape.taken.copy();
            for (const copy of plate.copies) this.#block(taken, shape, copy);
            plate.taken.set(shape, taken);
          }
          const found = find(taken, gravity);
          if (!found) continue;
          const score = this.#score(found, gravity);
          if (!best || score < best.score) best = { shape, ...found, score };
        }
        if (best) {
          open.set(item, index);
          plate.copies.push(best);
          for (const [shape, taken] of plate.taken) this.#block(taken, shape, best);
          continue place;
        }
        if (plate.copies.length === 0) plates.pop();
      }
      break;
    }
    return plates.map(({ copies }) =>
      copies.map(({ shape, col, row }) => ({
        item: shape.item, x: col * PIXEL + shape.x, y: row * PIXEL + shape.y, angle: shape.angle,
      })),
    );
  }

  #block(taken: Bits, shape: Shape, { shape: laid, col, row }: Copy) {
    const { bits, dx, dy } = this.#near(shape, laid);
    taken.add(bits, col + dx, row + dy);
  }

  #score({ col, row }: { col: number; row: number }, gravity: Gravity): number {
    const { width, height } = this.#bed;
    if (gravity === 'y') return row * width + col;
    if (gravity === 'x') return col * height + row;
    return (row + col) * (width + height) + row;
  }

  /**
   * The turns to begin with: a quarter turn of the part must not change how many are laid. More than four turns stay in
   * their order, as the work would grow with their square.
   */
  get starts(): number[] {
    const count = Math.max(...this.#shapes.map((shapes) => shapes.length));
    return count > 4 ? [0] : Array.from({ length: count }, (_, first) => first);
  }

  /** Every run: large parts first, by area and by length, towards the front, the left and the corner. */
  *runs(): Generator<{ order: number[]; gravity: Gravity }> {
    const length = this.#items.map(({ outline }) => {
      const [x0, y0, x1, y1] = boundsOf(outline);
      return Math.max(x1 - x0, y1 - y0);
    });
    const area = this.#items.map(({ outline }) => areaOf(outline));
    const orders = [area, length].map((size) => this.#items.map((_, i) => i).sort((a, b) => size[b]! - size[a]!));
    const same = orders[0]!.every((item, i) => item === orders[1]![i]);
    for (const order of same ? orders.slice(0, 1) : orders) for (const gravity of GRAVITIES) yield { order, gravity };
  }
}

/** The free position with the least gravity. */
function find(taken: Bits, gravity: Gravity): { col: number; row: number } | null {
  let best: { col: number; row: number } | null = null;
  for (let row = 0; row < taken.height; row++) {
    if (best && gravity === 'xy' && row > best.row + best.col) break;
    const col = taken.firstFree(row);
    if (col < 0) continue;
    if (gravity === 'y') return { col, row };
    if (!best || (gravity === 'x' ? col < best.col : col + row < best.col + best.row)) best = { col, row };
  }
  return best;
}

const repeat = (items: readonly Item[], order: readonly number[], sets: number) =>
  order.flatMap((item) => Array<number>(items[item]!.count * sets).fill(item));

/** Layouts on one bed with `from` sets and more, each with more than the one before. */
export function* bitmap(
  items: readonly Item[],
  bed: Bed,
  { spacing, rotations, sets }: { spacing: number; rotations: readonly number[]; sets: { from: number; to: number } },
): Generator<{ sets: number; placements: Placement[] }> {
  const packer = new Packer(items, bed, spacing, rotations);
  if (!packer.possible) return;
  const alone = items.length === 1 && items[0]!.count === 1;
  for (let next = sets.from; next <= sets.to; ) {
    let best: Placement[] = [];
    for (const { order, gravity } of packer.runs()) {
      // one kind of part is laid until the bed is full, so a single round finds the most
      for (const first of alone ? packer.starts : [0]) {
        const [placements = []] = packer.run(repeat(items, order, alone ? sets.to : next), gravity, 1, first);
        if (placements.length > best.length) best = placements;
      }
      if (!alone && best.length === repeat(items, order, next).length) break;
    }
    const found = alone ? best.length : best.length === repeat(items, [...items.keys()], next).length ? next : 0;
    if (found < next) return;
    yield { sets: found, placements: best };
    if (alone) return;
    next++;
  }
}

/**
 * One set on as few beds as the runs find; null when a part has no place on an empty bed. `size` is the number of beds
 * and the used share of the last one, to compare two answers.
 */
export function overBeds(
  items: readonly Item[],
  bed: Bed,
  { spacing, rotations }: { spacing: number; rotations: readonly number[] },
): { size: number; beds: Placement[][] } | null {
  const packer = new Packer(items, bed, spacing, rotations);
  if (!packer.possible) return null;
  let best: Placement[][] | null = null;
  let least = Number.POSITIVE_INFINITY;
  for (const { order, gravity } of packer.runs()) {
    const beds = packer.run(repeat(items, order, 1), gravity, Number.POSITIVE_INFINITY);
    const all = beds.at(-1)!.map((placement) => boundsOf(place(items[placement.item]!.outline, placement)));
    const [x0, y0] = [Math.min(...all.map((b) => b[0])), Math.min(...all.map((b) => b[1]))];
    const [x1, y1] = [Math.max(...all.map((b) => b[2])), Math.max(...all.map((b) => b[3]))];
    const size = beds.length + ((x1 - x0) * (y1 - y0)) / (bed.width * bed.depth + 1); // then the emptier last bed
    if (size < least) [best, least] = [beds, size];
  }
  return best && { size: least, beds: best };
}
