"""Checks a layout against the shared cases, whichever implementation made it. The format is in README.md.

``python cases/check.py <command> [argument ...]`` runs another implementation: once per case, with the request
as JSON on its standard input and the answer as JSON on its standard output.
"""

from __future__ import annotations

import json
import math
import subprocess
import sys
from collections import Counter
from pathlib import Path

import numpy as np
import shapes
from shapely import Polygon, affinity, box, union_all

GAP = 0.01  # mm an implementation may round away
AREA = 0.01  # mm2 of overlap that is still rounding
TIMEOUT = 60  # seconds for one case
SHAPES = ("box", "frame", "u_shape", "ring", "sliver", "chevron", "bracket")


def load() -> list[dict]:
    """Every case of every file, with ``id`` as ``"<file>: <name>"``."""
    files = sorted(Path(__file__).parent.glob("*.json"))
    return [
        {**case, "id": f"{file.stem}: {case['name']}"} for file in files for case in json.loads(file.read_text("utf-8"))
    ]


def request(case: dict) -> dict:
    """What an implementation is given: meshes in place of shapes, and every field present."""
    parts = []
    for part in case["parts"]:
        ((kind, value),) = part["shape"].items()
        if kind == "mesh":
            vertices, triangles = value["vertices"], value["triangles"]
        elif kind in SHAPES:
            vertices, triangles = (array.tolist() for array in getattr(shapes, kind)(*value))
        else:
            raise ValueError(f"unknown shape {kind!r}")
        if "turn" in part:
            vertices = shapes.turned(np.array(vertices), part["turn"]).tolist()
        parts.append(
            {
                "vertices": vertices,
                "triangles": triangles,
                "quantity": part.get("quantity", 1),
                "fill": part.get("fill", False),
            }
        )
    zone = {"allowed": [], "excluded": [], "max_height": None, **case["zone"]}
    options = {
        "spacing": 2.0,
        "rotations": [0, 90, 180, 270],
        "centre": True,
        "resolution": 0.5,
        "fill_limit": 1000,
        "compact": False,
        **case.get("options", {}),
    }
    return {"parts": parts, "zone": zone, "options": options}


def problems(case: dict, answer: object) -> list[str]:
    """What is wrong with ``answer``; empty when it holds."""
    if not isinstance(answer, dict):
        return ["the answer is not an object"]
    expect = case["expect"]
    if expect.get("refused"):
        return [] if "error" in answer else ["the request should have been refused"]
    if "error" in answer:
        return [f"the request was refused: {answer['error']}"]
    given = request(case)
    malformed = _malformed(answer, given)
    if malformed:
        return malformed
    return [*_counts(expect, answer, given), *_layout(answer, given), *_centre(expect, answer, given)]


def _whole(value: object, below: float = math.inf) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and 0 <= value < below


def _number(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _malformed(answer: dict, given: dict) -> list[str]:
    """Problems that leave nothing to measure."""
    if not _whole(answer.get("plate_count")):
        return ["plate_count is missing or not a whole number"]
    for field in ("placements", "rejected", "fill_limited"):
        if not isinstance(answer.get(field), list):
            return [f"{field} is missing or not a list"]
    found = []
    for index, copy in enumerate(answer["placements"]):
        if not isinstance(copy, dict):
            found.append(f"copy {index} is not an object")
        elif not _whole(copy.get("part"), len(given["parts"])):
            found.append(f"copy {index}: there is no part {copy.get('part')}")
        elif not _whole(copy.get("plate"), answer["plate_count"]):
            found.append(f"copy {index}: there is no plate {copy.get('plate')}")
        elif not all(_number(copy.get(axis)) for axis in ("x", "y", "angle")):
            found.append(f"copy {index}: x, y or angle is not finite")
    if not all(isinstance(entry, dict) and {"part", "reason"} <= entry.keys() for entry in answer["rejected"]):
        found.append("rejected: every entry needs a part and a reason")
    return found


def _counts(expect: dict, answer: dict, given: dict) -> list[str]:
    found = []
    placed = [0] * len(given["parts"])
    on_plate: dict[int, set[int]] = {}
    for copy in answer["placements"]:
        placed[copy["part"]] += 1
        on_plate.setdefault(copy["plate"], set()).add(copy["part"])
    for index, (part, count, wanted) in enumerate(zip(given["parts"], placed, expect["placed"], strict=True)):
        if count < wanted or (count > wanted and not part["fill"]):
            found.append(f"part {index}: {count} placed, {'at least ' if part['fill'] else ''}{wanted} expected")

    if "plates" in expect and answer["plate_count"] > expect["plates"]:
        found.append(f"{answer['plate_count']} plates, at most {expect['plates']} expected")
    empty = sorted(set(range(answer["plate_count"])) - on_plate.keys())
    if empty:
        found.append(f"plates without a copy: {empty}")

    rejected = sorted([entry["part"], entry["reason"]] for entry in answer["rejected"])
    if rejected != sorted(expect.get("rejected", [])):
        found.append(f"rejected {rejected}, expected {expect.get('rejected', [])}")
    if sorted(answer["fill_limited"]) != expect.get("fill_limited", []):
        found.append(f"fill_limited {answer['fill_limited']}, expected {expect.get('fill_limited', [])}")

    fills = {index for index, part in enumerate(given["parts"]) if part["fill"]}
    for plate, parts in sorted(on_plate.items()):
        if parts & fills and len(parts) > 1:
            found.append(f"a fill part shares plate {plate}")
    counted = [plate for plate, parts in on_plate.items() if parts - fills]
    if counted and any(parts & fills and plate < max(counted) for plate, parts in on_plate.items()):
        found.append("fill plates must come after the counted ones")
    return found


def _layout(answer: dict, given: dict) -> list[str]:
    zone, options = given["zone"], given["options"]
    region = box(0, 0, zone["width"], zone["depth"])
    if zone["allowed"]:
        region = region.intersection(union_all([Polygon(p) for p in zone["allowed"]]))
    region = region.difference(union_all([Polygon(p) for p in zone["excluded"]]))

    found = []
    plates: dict[int, list] = {}
    for index, (copy, shape) in enumerate(zip(answer["placements"], _outlines(answer, given), strict=True)):
        if not any(math.isclose(copy["angle"], angle) for angle in options["rotations"]) and not (
            options["compact"] and any(_is_compact(affinity.rotate(shape, -angle)) for angle in options["rotations"])
        ):
            found.append(f"copy {index}: angle {copy['angle']} is not one of {options['rotations']}")
        margin = options["spacing"] / 2 - GAP
        if shape.difference(region).area > AREA or shape.distance(region.boundary) < margin:
            found.append(f"copy {index} is outside the allowed area or too close to its edge")
        for other, before in plates.setdefault(copy["plate"], []):
            area, gap = shape.intersection(before).area, shape.distance(before)
            if area > AREA:
                found.append(f"copies {other} and {index} overlap by {area:.3f} mm2")
            elif gap < options["spacing"] - GAP:
                found.append(f"copies {other} and {index}: gap {gap:.3f}, at least {options['spacing']} expected")
        plates[copy["plate"]].append((index, shape))
    return found


def _is_compact(shape) -> bool:
    """Whether the rectangle around it, along the axes, is the smallest there is."""
    return shape.envelope.area <= shape.minimum_rotated_rectangle.area * (1 + 1e-4)


def _outlines(answer: dict, given: dict) -> list:
    base = {}
    for index in {copy["part"] for copy in answer["placements"]}:
        part = given["parts"][index]
        base[index] = shapes._outline(np.array(part["vertices"], dtype=np.float64), np.array(part["triangles"]))
    return [
        affinity.translate(affinity.rotate(base[c["part"]], c["angle"], origin=(0, 0)), c["x"], c["y"])
        for c in answer["placements"]
    ]


def _centre(expect: dict, answer: dict, given: dict) -> list[str]:
    """The middle of the group on every plate."""
    if "centre" not in expect:
        return []
    x, y, within = expect["centre"]
    plates: dict[int, list] = {}
    for copy, shape in zip(answer["placements"], _outlines(answer, given), strict=True):
        plates.setdefault(copy["plate"], []).append(shape)
    found = []
    for plate, group in sorted(plates.items()):
        x0, y0, x1, y1 = union_all(group).bounds
        middle = ((x0 + x1) / 2, (y0 + y1) / 2)
        if any(want is not None and abs(is_ - want) > within for is_, want in zip(middle, (x, y), strict=True)):
            found.append(f"plate {plate}: the centre is {middle}, expected {x}, {y} within {within}")
    return found


def _ask(command: list[str], case: dict) -> list[str] | str:
    """Runs ``command`` on one case: the problems, or what the implementation says it does not support."""
    try:
        run = subprocess.run(
            command, input=json.dumps(request(case)), capture_output=True, text=True, encoding="utf-8", timeout=TIMEOUT
        )
    except OSError as error:
        return [f"{command[0]} did not start: {error}"]
    except subprocess.TimeoutExpired:
        return [f"no answer in {TIMEOUT} seconds"]
    if run.returncode != 0:
        return [f"exit code {run.returncode}: {run.stderr.strip()[-500:]}"]
    try:
        answer = json.loads(run.stdout)
    except json.JSONDecodeError:
        return [f"no JSON on the standard output: {run.stdout[:80]!r}"]
    if isinstance(answer, dict) and answer.get("unsupported"):
        return str(answer["unsupported"])
    return problems(case, answer)


def main(command: list[str], cases: list[dict] | None = None) -> int:
    """Runs ``command`` over the cases and prints what failed; 0 when nothing did."""
    cases = load() if cases is None else cases
    held = failed = 0
    unsupported = Counter()
    for case in cases:
        found = _ask(command, case)
        if isinstance(found, str):
            unsupported[found] += 1
            continue
        held += not found
        failed += bool(found)
        for line in found:
            print(f"{case['id']}: {line}")
    for what, count in sorted(unsupported.items()):
        print(f"not supported yet: {what} ({count})")
    print(f"{held} of {len(cases)} cases hold, {failed} fail")
    return 1 if failed else 0


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit("usage: python cases/check.py <command> [argument ...]")
    sys.exit(main(sys.argv[1:]))
