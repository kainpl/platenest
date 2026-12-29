import { booleanOpWithPolyTree, ClipType, FillRule, type PolyPath64, PolyTree64 } from 'clipper2-ts';
import type { Mesh, Outline, Placement, Point } from './types.ts';

/** Millimetres between two points of the grid outlines are computed on. */
const GRID = 1e-4;
/** Grid numbers stay below this, so that two of them fit one exact number. */
const SPAN = 2 ** 25;

/**
 * What a mesh covers seen from above.
 *
 * Every triangle is turned counter-clockwise, so the number of triangles over a point is its winding number. An edge
 * two triangles share runs both ways and cancels; what is left are closed loops around the silhouette, and the
 * non-zero rule gives their union. The work of the union depends on the silhouette and not on the size of the mesh.
 */
export function outlineOf(mesh: Mesh): Outline {
  const { vertices, triangles } = mesh;
  if (vertices.length === 0 || vertices.length % 3 !== 0) throw new RangeError('mesh: vertices need x, y and z each');
  if (triangles.length === 0 || triangles.length % 3 !== 0) throw new RangeError('mesh: triangles need three numbers');
  for (let i = 0; i < triangles.length; i++) {
    if (!(triangles[i]! >= 0 && triangles[i]! < vertices.length / 3)) {
      throw new RangeError(`mesh: triangle ${Math.floor(i / 3)} names a vertex that does not exist`);
    }
  }
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < vertices.length; i += 3) {
    if (!Number.isFinite(vertices[i]! + vertices[i + 1]! + vertices[i + 2]!)) {
      throw new RangeError(`mesh: vertex ${i / 3} is not finite`);
    }
    x0 = Math.min(x0, vertices[i]!);
    x1 = Math.max(x1, vertices[i]!);
    y0 = Math.min(y0, vertices[i + 1]!);
    y1 = Math.max(y1, vertices[i + 1]!);
  }
  if (!(x1 > x0 && y1 > y0)) return [];
  const grid = Math.max(GRID, Math.max(x1 - x0, y1 - y0) / (SPAN - 1)); // coarser only for parts over three metres

  const points: { x: number; y: number }[] = [];
  const ids = new Map<number, number>();
  const idOf = new Uint32Array(vertices.length / 3);
  for (let v = 0; v < idOf.length; v++) {
    const x = Math.round((vertices[3 * v]! - x0) / grid);
    const y = Math.round((vertices[3 * v + 1]! - y0) / grid);
    const key = x * SPAN + y;
    let id = ids.get(key);
    if (id === undefined) {
      id = points.length;
      ids.set(key, id);
      points.push({ x, y });
    }
    idOf[v] = id;
  }

  const n = points.length;
  const runs = new Map<number, number>(); // edge from a to b, as a * n + b, and how often it runs that way
  const run = (a: number, b: number) => {
    const back = runs.get(b * n + a);
    if (back === undefined) runs.set(a * n + b, (runs.get(a * n + b) ?? 0) + 1);
    else if (back === 1) runs.delete(b * n + a);
    else runs.set(b * n + a, back - 1);
  };
  for (let t = 0; t < triangles.length; t += 3) {
    const [a, b, c] = [idOf[triangles[t]!]!, idOf[triangles[t + 1]!]!, idOf[triangles[t + 2]!]!];
    const [p, q, r] = [points[a]!, points[b]!, points[c]!];
    const twice = (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
    if (twice === 0) continue;
    const [second, third] = twice > 0 ? [b, c] : [c, b];
    run(a, second);
    run(second, third);
    run(third, a);
  }

  const next = new Map<number, number[]>();
  for (const [edge, times] of runs) {
    const from = Math.floor(edge / n);
    const ends = next.get(from) ?? [];
    for (let i = 0; i < times; i++) ends.push(edge % n);
    next.set(from, ends);
  }
  const loops: { x: number; y: number }[][] = [];
  for (const [start, ends] of next) {
    while (ends.length > 0) {
      // as many edges leave a point as arrive at it, so a walk can only end where it began
      const loop = [];
      let at = start;
      do {
        loop.push(points[at]!);
        at = next.get(at)!.pop()!;
      } while (at !== start);
      loops.push(loop);
    }
  }

  const tree = new PolyTree64();
  booleanOpWithPolyTree(ClipType.Union, loops, null, tree, FillRule.NonZero);
  const outline: Outline = [];
  const path = (node: PolyPath64): Point[] => {
    const ring = node.poly!;
    const corners = ring.filter((p, i) => {
      const [before, after] = [ring.at(i - 1)!, ring[(i + 1) % ring.length]!];
      return (p.x - before.x) * (after.y - p.y) !== (p.y - before.y) * (after.x - p.x);
    });
    return corners.map(({ x, y }) => [x * grid + x0, y * grid + y0]);
  };
  const collect = (parent: PolyPath64) => {
    for (let i = 0; i < parent.count; i++) {
      const outer = parent.child(i);
      const holes = Array.from({ length: outer.count }, (_, h) => outer.child(h));
      outline.push({ outer: path(outer), holes: holes.map(path) });
      holes.forEach(collect);
    }
  };
  collect(tree);
  return outline;
}

export function heightOf(mesh: Mesh): number {
  let [low, high] = [Infinity, -Infinity];
  for (let i = 2; i < mesh.vertices.length; i += 3) {
    low = Math.min(low, mesh.vertices[i]!);
    high = Math.max(high, mesh.vertices[i]!);
  }
  return high - low;
}

export function turn(angle: number): (point: Point) => Point {
  const quarter = (((angle % 360) + 360) % 360) / 90;
  const [cos, sin] = Number.isInteger(quarter)
    ? [[1, 0, -1, 0][quarter]!, [0, 1, 0, -1][quarter]!]
    : [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
  return ([x, y]) => [cos * x - sin * y, sin * x + cos * y];
}

/** The outline of a placed copy, on the bed. */
export function place(outline: Outline, { x, y, angle }: Placement): Outline {
  const turned = turn(angle);
  const move = (point: Point): Point => {
    const [a, b] = turned(point);
    return [a + x, b + y];
  };
  return outline.map(({ outer, holes }) => ({ outer: outer.map(move), holes: holes.map((hole) => hole.map(move)) }));
}

/** The corners of the convex hull, counter-clockwise. */
function hullOf(outline: Outline): Point[] {
  const points = outline.flatMap(({ outer }) => outer).sort(([ax, ay], [bx, by]) => ax - bx || ay - by);
  const half = (sorted: Point[]) => {
    const chain: Point[] = [];
    for (const point of sorted) {
      while (chain.length > 1) {
        const [[ax, ay], [bx, by]] = [chain.at(-2)!, chain.at(-1)!];
        if ((bx - ax) * (point[1] - ay) - (by - ay) * (point[0] - ax) > 0) break;
        chain.pop();
      }
      chain.push(point);
    }
    return chain.slice(0, -1);
  };
  return [...half(points), ...half(points.reverse())];
}

/** A rectangle this close to the smallest one is not worth a turn. */
const ALIKE = 0.99;

/**
 * Degrees, from -45 to 45, that give a part the smallest rectangle around it; 0 when it has about the smallest one as it
 * lies. One side of the smallest rectangle runs along the convex hull.
 */
export function compactTurn(outline: Outline): number {
  const hull = hullOf(outline);
  const rectangle = (dx: number, dy: number) => {
    const [x0, y0, x1, y1] = boundsOf([{ outer: hull.map(([x, y]) => [x * dx + y * dy, y * dx - x * dy]), holes: [] }]);
    return (x1 - x0) * (y1 - y0);
  };
  let [least, best] = [ALIKE * rectangle(1, 0), 0];
  hull.forEach(([x, y], i) => {
    const [nextX, nextY] = hull[(i + 1) % hull.length]!;
    const length = Math.hypot(nextX - x, nextY - y);
    const area = rectangle((nextX - x) / length, (nextY - y) / length);
    if (area >= least) return;
    const along = (Math.atan2(nextY - y, nextX - x) * 180) / Math.PI;
    [least, best] = [area, Math.round(along / 90) * 90 - along];
  });
  return best;
}

export type Bounds = [x0: number, y0: number, x1: number, y1: number];

export function boundsOf(outline: Outline): Bounds {
  const bounds: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { outer } of outline) {
    for (const [x, y] of outer) {
      bounds[0] = Math.min(bounds[0], x);
      bounds[1] = Math.min(bounds[1], y);
      bounds[2] = Math.max(bounds[2], x);
      bounds[3] = Math.max(bounds[3], y);
    }
  }
  return bounds;
}

export function areaOf(outline: Outline): number {
  let twice = 0;
  for (const { outer, holes } of outline) {
    for (const path of [outer, ...holes]) {
      path.forEach(([x, y], i) => {
        const [nextX, nextY] = path[(i + 1) % path.length]!;
        twice += x * nextY - nextX * y;
      });
    }
  }
  return twice / 2;
}
