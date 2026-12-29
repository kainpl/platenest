/** One shared case on this package: `python cases/check.py node typescript/cases/run-case.ts`, see `cases/README.md`. */
import { readFileSync } from 'node:fs';
import { json } from 'node:stream/consumers';
import {
  type Bed, DEFAULTS, heightOf, type Item, type Layout, outlineOf, type Placement, type Point, refusal, search, spread,
} from '../src/index.ts';

interface Case {
  parts: { vertices: number[][]; triangles: number[][]; quantity: number; fill: boolean }[];
  zone: { width: number; depth: number; allowed: Point[][]; excluded: Point[][]; max_height: number | null };
  options: { spacing: number; rotations: number[]; centre: boolean; fill_limit: number; compact: boolean };
}

const module = new WebAssembly.Module(readFileSync(new URL('../../rust/sparrow.wasm', import.meta.url)));

function answer({ parts, zone, options }: Case) {
  const bed: Bed = { width: zone.width, depth: zone.depth, height: zone.max_height ?? undefined, allowed: zone.allowed, excluded: zone.excluded };
  const { spacing, rotations, centre, compact } = options;
  const best = (items: Item[], from: number, to: number) => {
    const limits = { spacing, rotations, centre, compact, sets: { from, to }, idleSeconds: 2, seconds: 20 };
    let last: Layout | null = null;
    for (const layout of search(module, items, bed, { ...DEFAULTS, ...limits }, () => performance.now())) last = layout ?? last;
    return last;
  };

  const meshes = parts.map((part) => ({ vertices: part.vertices.flat(), triangles: part.triangles.flat() }));
  const outlines = meshes.map(outlineOf);
  const rejected = outlines.flatMap((outline, part) => {
    const reason = refusal(outline, heightOf(meshes[part]!), bed, options);
    return reason ? [{ part, reason }] : [];
  });
  const left = parts.map((part, index) => ({ ...part, index })).filter(({ index }) => !rejected.some((r) => r.part === index));

  const plates: { of: number[]; placements: Placement[] }[] = [];
  const counted = left.filter(({ fill }) => !fill);
  if (counted.length > 0) {
    const items = counted.map(({ index, quantity }) => ({ outline: outlines[index]!, count: quantity }));
    const layout = best(items, 1, 1);
    const beds = layout ? [layout.placements] : spread(items, bed, { ...DEFAULTS, spacing, rotations, centre, compact })!;
    for (const placements of beds) plates.push({ of: counted.map(({ index }) => index), placements });
  }
  const limited: number[] = [];
  for (const { index } of left.filter(({ fill }) => fill)) {
    const layout = best([{ outline: outlines[index]!, count: 1 }], 1, options.fill_limit)!;
    plates.push({ of: [index], placements: layout.placements });
    if (layout.sets === options.fill_limit) limited.push(index);
  }
  const placements = plates.flatMap(({ of, placements }, plate) =>
    placements.map(({ item, x, y, angle }) => ({ part: of[item]!, plate, x, y, angle })),
  );
  return { plate_count: plates.length, placements, rejected, fill_limited: limited };
}

let result: object;
try {
  result = answer((await json(process.stdin)) as Case);
} catch (error) {
  if (!(error instanceof RangeError)) throw error;
  result = { error: error.message };
}
console.log(JSON.stringify(result));
