"""The WebAssembly module on its own (``rust/README.md``): one request in, one answer out."""

import json
from collections import Counter
from pathlib import Path

import numpy as np
import pytest
import shapes
from check import load, problems, request
from shapely import affinity, set_precision, union_all
from wasmtime import Engine, Linker, Module, Store, WasiConfig

ENGINE = Engine()
WASM = Path(__file__).parents[1] / "rust" / "sparrow.wasm"


@pytest.fixture(scope="session")
def module():
    return Module.from_file(ENGINE, str(WASM))


@pytest.fixture
def lay(module, tmp_path):
    def run(text: str | None = None, **changes) -> dict:
        given = {"height": 100, "width": 100, "spacing": 2, "rotations": [0, 90, 180, 270], "seconds": 10, "seed": 1}
        source, target = tmp_path / "in.json", tmp_path / "out.json"
        source.write_text(json.dumps(given | changes) if text is None else text, "utf-8")
        wasi = WasiConfig()
        wasi.stdin_file, wasi.stdout_file = str(source), str(target)
        store, linker = Store(ENGINE), Linker(ENGINE)
        linker.define_wasi()
        store.set_wasi(wasi)
        linker.instantiate(store, module).exports(store)["_start"](store)
        del store, wasi  # closes the output file
        return json.loads(target.read_text("utf-8"))

    return run


def rect(w, d, count=1):
    return {"outline": [[0, 0], [w, 0], [w, d], [0, d]], "count": count}


NOTHING = {"width": None, "placements": []}


def test_copies_fit_the_bed(lay):
    answer = lay(items=[rect(40, 40, 4)])
    assert answer["width"] <= 100 and len(answer["placements"]) == 4


def test_too_many_copies_are_no_layout(lay):
    assert lay(items=[rect(40, 40, 5)], seconds=1) == NOTHING


@pytest.mark.parametrize("item", [rect(120, 120), rect(10, 120)])
def test_a_part_the_bed_cannot_hold_is_no_layout(lay, item):
    assert lay(items=[item], seconds=1) == NOTHING


def test_a_long_part_is_turned(lay):
    answer = lay(items=[rect(10, 90)], height=50)
    assert answer["placements"][0]["angle"] in (90, 270)


def test_without_a_width_the_strip_gets_as_narrow_as_it_can(lay):
    answer = lay(items=[rect(20, 10, 3)], width=None, height=40, rotations=[0], seconds=3)
    assert 22 <= answer["width"] <= 23  # one column, half the spacing at both sides


def test_half_the_spacing_is_kept_to_the_edges(lay):
    # two rows and two columns of 47 with 2 between them and 1 at each edge take 98; the bed leaves a little to spare
    placed = lay(items=[rect(47, 47, 4)], width=98.1, height=98.1, rotations=[0])["placements"]
    assert len(placed) == 4
    assert min(p[axis] for p in placed for axis in "xy") >= 1 - 1e-3
    assert max(p[axis] + 47 for p in placed for axis in "xy") <= 97.1 + 1e-3


def test_a_seed_gives_the_same_answer(lay):
    items = [rect(20, 10, 6), rect(15, 15, 4)]
    assert lay(items=items, seed=7) == lay(items=items, seed=7)


def test_every_item_keeps_its_count(lay):
    answer = lay(items=[rect(20, 10, 6), rect(15, 15, 4)])
    assert Counter(p["item"] for p in answer["placements"]) == {0: 6, 1: 4}


def test_any_angle_lets_a_bar_lie_across(lay):
    assert lay(items=[rect(125, 5)], seconds=1) == NOTHING
    assert len(lay(items=[rect(125, 5)], rotations=None)["placements"]) == 1


def test_angles_are_exactly_the_requested_ones(lay):
    answer = lay(items=[rect(30, 12, 8)], rotations=[30.1, 120.1])
    assert {p["angle"] for p in answer["placements"]} <= {30.1, 120.1}


BOX = [rect(10, 10)]


@pytest.mark.parametrize(
    "changes",
    [
        {"items": []},
        {"items": [rect(10, 10, 0)]},
        {"items": [{"outline": [[0, 0], [1, 1]], "count": 1}]},
        {"items": [{"outline": [[0, 0], [10, 10], [10, 0], [0, 10]], "count": 1}]},
        {"items": BOX, "spacing": -1},
        {"items": BOX, "height": 0},
        {"items": BOX, "width": -5},
        {"items": BOX, "seconds": 0},
        {"items": BOX, "rotations": []},
        {"text": "hello"},
        {"text": "{}"},
        {"text": ""},
    ],
)
def test_a_request_that_makes_no_sense_is_an_error(lay, changes):
    answer = lay(**changes)
    assert answer.keys() == {"error"} and answer["error"]


NEEDS_MORE = {
    "pack: a box goes into the hole of a frame",  # an outline has no holes
    "pack: with no spacing parts touch and do not overlap",  # an exact fit, see Limits in the README
}


def answerable(case: dict) -> bool:
    """What the module does without a library around it: one plate, the whole of it, nothing refused."""
    expect, zone = case["expect"], case["zone"]
    return (
        expect.get("plates") == 1
        and not expect.keys() & {"refused", "rejected", "fill_limited"}
        and not zone.keys() & {"allowed", "excluded"}
        and not case.get("options", {}).get("compact")
        and case["id"] not in NEEDS_MORE
    )


CASES = [case for case in load() if answerable(case)]


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["id"])
def test_shared_case(lay, case):
    given = request(case)
    zone, options = given["zone"], given["options"]
    outlines = [shapes._outline(np.array(p["vertices"]), np.array(p["triangles"])) for p in given["parts"]]
    items = [
        # snapped to a grid: the ends of the ring miss each other by less than single precision can tell
        {"outline": list(set_precision(outline, 1e-4).exterior.coords), "count": count}
        for outline, count in zip(outlines, case["expect"]["placed"], strict=True)
    ]
    answer = lay(
        items=items, width=zone["width"], height=zone["depth"], spacing=options["spacing"],
        rotations=options["rotations"], seconds=20,
    )  # fmt: skip
    placed = answer["placements"]
    assert placed, "no layout in time"

    group = union_all(
        [affinity.translate(affinity.rotate(outlines[p["item"]], p["angle"], (0, 0)), p["x"], p["y"]) for p in placed]
    )
    x0, y0, x1, y1 = group.bounds
    dx, dy = ((zone["width"] - x0 - x1) / 2, (zone["depth"] - y0 - y1) / 2) if options["centre"] else (0, 0)
    placements = [
        {"part": p["item"], "plate": 0, "x": p["x"] + dx, "y": p["y"] + dy, "angle": p["angle"]} for p in placed
    ]
    assert problems(case, {"plate_count": 1, "placements": placements, "rejected": [], "fill_limited": []}) == []


def test_enough_shared_cases_reach_the_module():
    assert len(CASES) >= 9
