# platenest for TypeScript

Fills a 3D printer's bed with copies of a part, or with sets of several parts, in a browser or in Node 24.
See it at work on [platenest.bamdude.top](https://platenest.bamdude.top/)
([source](https://github.com/kainpl/platenest.bamdude.top)).

```
npm install platenest
```

```ts
import { DEFAULTS, heightOf, outlineOf, refusal, search } from 'platenest';
import sparrow from 'platenest/sparrow.wasm?url'; // Vite; any other way to serve that file will do

const module = await WebAssembly.compileStreaming(fetch(sparrow));
const outline = outlineOf(mesh); // { vertices: [x, y, z, …], triangles: [a, b, c, …] }
const bed = { width: 230, depth: 230, height: 250 };

const reason = refusal(outline, heightOf(mesh), bed, DEFAULTS); // 'too_tall', 'too_large', 'empty_mesh' or null
for (const layout of search(module, [{ outline, count: 1 }], bed, DEFAULTS, () => performance.now())) {
  if (layout) console.log(layout.sets, layout.placements);
}
```

`search` yields every better layout, and `null` after an attempt that found none. Stop by leaving the loop. It blocks
while an attempt runs, up to 15 seconds, so run it in a worker. In Node the module is
`new WebAssembly.Module(readFileSync(fileURLToPath(import.meta.resolve('platenest/sparrow.wasm'))))`.

- **Rows first.** Straight rows are easier to clear from a bed. A bitmap then pushes parts into each other, in well
  under a second. Sparrow tries one set more until nothing better comes for 30 seconds, or 2 minutes have passed.
- **Any bed:** `allowed: [polygon]` makes it round, `excluded: [polygon]` keeps an area free. Only the bitmap works
  there. It also puts small parts into the holes of large ones.
- **Several beds:** `spread` lays one set on as few beds as it can.
- **`compact: true`** also searches with every part turned into its smallest rectangle. `rotations` start from the part as
  it lies, so without it a part that was drawn slanted never lies straight, and fewer may fit. The search may take twice
  as long, `seconds` stay the limit. `refusal` and `spread` know the option too.
- **One count:** `sets: { from: 5, to: 5 }` ends at the first layout with five.
- **Sets:** each item has a `count`, and a layout holds whole sets only.
- **Every layout is checked** on the exact outlines before you get it. `faults` does the same for a layout of your own.
- A placement is the contract of the Python library: turn by `angle` counter-clockwise around (0, 0), then move.

## Projects of Bambu Studio and OrcaSlicer

```ts
import { bedOf, DEFAULTS, obstacle, openProject, outlineOf, search, writeProject } from 'platenest';

const project = openProject(new Uint8Array(await file.arrayBuffer()));
const [plate] = project.plates;
const reason = obstacle(project.settings, plate.parts); // 'filaments', 'prime_tower', 'spiral' or null

const items = plate.parts.map(({ mesh, copies }) => ({ outline: outlineOf(mesh), count: copies }));
let best;
for (const layout of search(module, items, bedOf(project.settings), DEFAULTS, () => performance.now())) {
  if (layout) best = layout;
}
const bytes = writeProject(project, plate, plate.parts, [{ name: 'Full bed', placements: best.placements }]);
```

- **A part** is an object as it lies on the plate. Copies count as one part when mesh, settings and tilt are equal.
- **Objects are copied, not rebuilt.** Painting, modifiers, height ranges and settings of an object stay. Pauses of the
  plate are on every new plate.
- **Another printer:** pass its project as the last argument of `writeProject` and its bed to `search`. Printer,
  filament and process then come from there. Walls, top and bottom, infill, supports and brim stay the part's own.
- The project prints by layer. Pictures and G-code of the old plates are left out.
- `openProject` throws a `ProjectError` with a `code`: `not_3mf`, `too_large`, `damaged` or `no_plates`.
- `brimOf` tells how far a brim of a fixed width reaches. An automatic brim and supports are not counted in a layout.

A page that uses it needs `'wasm-unsafe-eval'` in the `script-src` of its content security policy, if it has one.
`clipper2-ts` (Boost Software License 1.0) unites the outlines. `fflate` (MIT) packs and unpacks projects.
