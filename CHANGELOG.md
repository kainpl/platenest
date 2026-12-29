# Changelog

## [Unreleased]

## [0.5.0] - 2026-12-30

- **`pack()` is much faster, with the same placements.** It correlated the whole plate anew for every copy and rotation.
  Now it keeps where each shape still fits and takes away what a new copy covers, as the TypeScript library does. On one
  core, 90 copies of 15 real parts take 4 s instead of 44 s, and a 350 x 320 mm plate fills with small brackets in
  under 2 s instead of 57 s.
- **Fixed:** a quarter turn of a part changed how many copies fill a plate. Between positions alike the first of
  `rotations` wins, so an L-shaped bracket filled the same plate 6, 5, 4 or 5 times. A fill part now tries each of up to
  four rotations as the first, in both libraries. `every_start=False` of `pack()` brings the old behaviour back.
- **`compact`, an option of both libraries,** also packs every part turned into its smallest rectangle and keeps the better
  result. Without it a part drawn at an angle never lies straight, and fewer copies may fit. `pack()`, `optimize()`,
  `search`, `spread` and `refusal` know it; it is off by default, because the angles of the result are then not only
  those of `rotations`.

## [0.4.0] - 2026-12-28

- **The TypeScript library is an npm package,** `platenest`, with the same version as the Python one. It holds compiled
  JavaScript with types, and the Sparrow module as `platenest/sparrow.wasm`.

## [0.3.0] - 2026-12-28

- **Fixed:** `optimize()` crashed and lost its layout on a part whose outline has points that coincide only in
  Sparrow's single precision, such as a ring with a seam open by a rounding error. The solver now gets a snapped
  outline, while results are still checked on the original one.
- **Fixed:** a crash inside the solver no longer ends `optimize()`: the last validated layout stays, the reason is in
  the diagnostic, and the parts that caused it are not tried again. An outline refused five times in a row is given up too.
- **Fixed:** with `free_rotation=True`, a part of several separate pieces that is too large for the zone comes back in
  `rejected` instead of raising `AttributeError`.
- **`optimize()` runs Sparrow as a WebAssembly module** through `wasmtime` in place of `spyrrow`. A filling attempt ends
  as soon as one copy more fits, so more attempts fit into the same time, and half the spacing is kept to the edges, not
  more. The `optimize` extra is now `shapely` and `wasmtime`; the module is in the wheel. Its source is in `rust/`, and
  the same file runs in a browser and in Node.
- **A TypeScript library** in `typescript/` for browsers and Node, not published yet. It turns a mesh into its outline
  and fills a bed: straight rows first, then a bitmap with the rules of `pack()`, then the Sparrow module. It knows round
  beds, excluded areas, parts in the holes of others and several plates, and checks every layout on the exact outlines.
- **Projects in the TypeScript library:** it reads the parts of a plate from a Bambu Studio or OrcaSlicer project and
  writes a project with copies of them on new plates. Objects are copied with painting, modifiers and settings, and the
  printer may come from another project.
- **Shared cases:** what the packer must do is now also written as data, in `cases/`, with a checker that measures any
  layout on the exact outlines. A port to another language runs the same cases with `python cases/check.py <command>`.

## [0.2.0] - 2026-11-24

- **Cancellation:** a one-shot operator cancellation in either raster recovery or bitmap restarts
  now propagates as `Cancelled`. Finish and budget expiry still return the best known result;
  their observed outcome is retained instead of polling the cancellation callback again.
- **Long-search recovery:** a failed finite-angle seed can try additional rigid and native free-angle seeds.
  A recoverable native trial error retains the last validated layout and reports a diagnostic; cancellation
  and resource failures still propagate. Each active group receives its own restricted/free rotation cycle.
- **Optional longer search:** `optimize()` keeps a checked initial bitmap layout, tries rotation preferences
  and the ready-made Sparrow solver, and returns the best valid result. Continuous Z rotations, original
  contour/keep-out checks, full fixed demands, independent fill plates and cooperative finish/cancel are
  supported. Install the `optimize` extra; the ordinary packer and stdlib 3MF module stay unchanged.

## [0.1.1] - 2026-11-13

- **Fixed:** `from platenest import pack` returned a module instead of the function whenever `Cancelled` or
  `Progress` had been imported first — the function shared its name with the submodule that defined it. The
  submodule is now `platenest.packing`; import `pack`, `Cancelled` and `Progress` from `platenest` itself.

## [0.1.0] - 2026-11-13

The first release.

- **The packer** (`from platenest import pack`). Parts are placed by their real top-down outline, so a small part
  goes into the hole of a frame, the mouth of a U or between the arms of a bracket. You give meshes, quantities, a
  work zone (plate size, areas parts may or may not be in, a maximum height) and a spacing; you get a plate index,
  an offset and a rotation for every copy. Six combinations of ordering and direction are tried and the one with the
  fewest plates is kept.
- **The spacing you ask for is the least you get** between any two parts, measured on the real outlines; half of it
  is kept to the edge of the work zone and to excluded areas.
- **Fill mode**: a part marked `fill` gets a plate of its own with as many copies as fit, and the result says how
  many that was.
- **Nothing is dropped silently.** A part with no top-down area, one taller than the zone allows or one too large
  for an empty plate comes back in `rejected` with its reason, and the rest is still packed. A mesh in the wrong
  units is refused at once instead of being rasterised first.
- The group on each plate can be centred in the work zone; a callback reports progress, another cancels a run;
  `render_plate` draws a top view of a plate.
- **`platenest.bambu3mf`**, a separate module that needs only the standard library: `write_project` turns meshes,
  placements and your own project settings into a multi-plate Bambu Studio / OrcaSlicer project 3MF that slices
  without anything being re-arranged, and `read_project` reads such a file back. A file that is not one of ours,
  is damaged, or unpacks larger than a limit you set is a `ValueError`.
- The same input gives the same placements and a byte-identical 3MF.
- No printer or slicer data is bundled: the work zone and the settings are always yours.
