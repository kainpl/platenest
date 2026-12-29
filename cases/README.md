# Shared cases

What a nesting library must do, written as data, so that this library and its ports to other languages are held to the
same results. The cases describe results only. Coordinates, order and speed are each implementation's own business, and
a denser layout than the one here is welcome.

| File | About |
|---|---|
| `pack.json` | quantities, nesting, rotation, rejections, spacing |
| `fill.json` | plates filled with one part |
| `compact.json` | parts drawn at an angle, with the option `compact` |
| `centre.json` | the group in the middle of the work zone |
| `zone.json` | plates of an odd size, allowed and excluded areas |
| `refused.json` | requests that make no sense |
| `shapes.py` | builds the meshes the cases name |
| `check.py` | checks an answer, and runs another implementation |

## Running another implementation

Write a small program that reads one request as JSON from its standard input and writes one answer as JSON to its
standard output. Then, with Python 3.12, `numpy` and `shapely`:

```
python cases/check.py node my-port/run-case.mjs
```

The program is started once per case and has 60 seconds. The command prints what does not hold and ends with a line such
as `33 of 33 cases hold, 0 fail`; its exit code is 0 only when none fails.

A port that is not complete answers `{ "unsupported": "round beds" }` for what it cannot do yet. Such cases are listed
apart and never count as held.

## A request

```json
{
  "parts": [{ "vertices": [[0, 0, 0], "…"], "triangles": [[0, 1, 2], "…"], "quantity": 2, "fill": false }],
  "zone": { "width": 100, "depth": 100, "allowed": [], "excluded": [], "max_height": null },
  "options": { "spacing": 2.0, "rotations": [0, 90, 180, 270], "centre": true, "resolution": 0.5, "fill_limit": 1000,
               "compact": false }
}
```

Every field is always there and means what it means in `Part`, `Zone` and `Options`. `resolution` is the size of a pixel;
an implementation without a bitmap ignores it.

## An answer

```json
{
  "plate_count": 1,
  "placements": [{ "part": 0, "plate": 0, "x": 1.0, "y": 1.0, "angle": 90 }],
  "rejected": [{ "part": 1, "reason": "too_large" }],
  "fill_limited": []
}
```

A placed copy is the part's own vertices turned by `angle` degrees counter-clockwise around (0, 0) and then moved by
`x`, `y`. Reasons are `too_large`, `too_tall` and `empty_mesh`. A request that must be refused is answered with
`{ "error": "why" }` and exit code 0.

## A case

```json
{
  "name": "a box goes into the hole of a frame",
  "parts": [{ "shape": { "frame": [130, 110, 6, 6] } }, { "shape": { "box": [40, 40, 6] } }],
  "zone": { "width": 150, "depth": 130 },
  "expect": { "placed": [1, 1], "plates": 1 }
}
```

A shape is a function of `shapes.py` with its arguments, or `{ "mesh": { "vertices", "triangles" } }`. A `turn`
next to the shape is an angle the part was drawn at; the implementation gets the turned mesh. Fields left out of
`parts`, `zone` and `options` take the values of the request above, with a quantity of 1.

| In `expect` | Holds when |
|---|---|
| `placed` | each part has this many copies; a `fill` part at least this many |
| `plates` | no more plates than this |
| `rejected` | exactly these `[part, reason]`; none when left out |
| `fill_limited` | exactly these parts stopped at `fill_limit`; none when left out |
| `centre` | `[x, y, within]`: the middle of the group on every plate; `null` for a direction that does not matter |
| `refused` | the request is answered with an error; nothing else is looked at |

These hold for every answer and are measured on the exact outlines, with 0.01 mm for rounding:

- copies on one plate keep the spacing between them and do not overlap;
- a copy stays inside the plate and the allowed area, outside the excluded ones, and half the spacing from their edges;
- every angle is one of `rotations`, or with `compact` one of them counted from the turn that gives the part the smallest
  rectangle around it;
- a `fill` part has its plate to itself, after the plates of the counted parts;
- no plate is empty.
