"""The checker of the shared cases must refuse every kind of bad answer, or a port could pass by accident."""

import copy
import json
import math
import sys

import pytest
from check import load, main, problems, request

CASE = {
    "name": "two boxes",
    "parts": [{"shape": {"box": [20, 10, 5]}, "quantity": 2}],
    "zone": {"width": 100, "depth": 100, "excluded": [[[50, 0], [100, 0], [100, 100], [50, 100]]]},
    "options": {"spacing": 2, "rotations": [0, 90]},
    "expect": {"placed": [2], "plates": 1},
}
GOOD = {
    "plate_count": 1,
    "placements": [
        {"part": 0, "plate": 0, "x": 1, "y": 1, "angle": 0},
        {"part": 0, "plate": 0, "x": 1, "y": 13, "angle": 0},
    ],
    "rejected": [],
    "fill_limited": [],
}


def bad(**second):
    """The good answer with its second copy changed."""
    answer = copy.deepcopy(GOOD)
    answer["placements"][1].update(second)
    return answer


def test_a_good_answer_has_no_problems():
    assert problems(CASE, GOOD) == []


@pytest.mark.parametrize(
    "answer, says",
    [
        (bad(y=12.5), "gap 1.500"),
        (bad(y=5), "overlap"),
        (bad(y=95), "outside"),
        (bad(x=60, y=40), "outside"),
        (bad(x=29.5, y=40), "outside"),  # half a millimetre from the excluded area, one is asked for
        (bad(y=0.5, x=25), "outside"),  # the same from the edge of the plate
        (bad(angle=45, x=30, y=40), "angle 45"),
        (bad(plate=1), "plate 1"),
        (bad(part=3), "part 3"),
        (bad(x=math.nan), "not finite"),
        (bad(x="1"), "not finite"),
        ({**GOOD, "placements": GOOD["placements"][:1]}, "part 0: 1 placed, 2 expected"),
        ({**GOOD, "rejected": [{"part": 0, "reason": "too_tall"}]}, "rejected"),
        ({**GOOD, "fill_limited": [0]}, "fill_limited"),
        ({**GOOD, "plate_count": 2}, "2 plates"),
        ({"error": "no"}, "refused"),
        ({}, "plate_count"),
        ([], "not an object"),
    ],
)
def test_a_bad_answer_is_named(answer, says):
    found = problems(CASE, answer)
    assert any(says in line for line in found), found


def fill_case(**expect):
    parts = [{"shape": {"box": [20, 10, 5]}, "fill": True}, {"shape": {"box": [10, 10, 5]}, "fill": True}]
    return {"name": "fills", "parts": parts, "zone": {"width": 100, "depth": 100}, "expect": expect}


def test_fill_parts_may_give_more_than_asked_but_never_share_a_plate():
    case = fill_case(placed=[1, 1], plates=2)
    two = {
        **GOOD,
        "plate_count": 2,
        "placements": [*GOOD["placements"], {**GOOD["placements"][0], "part": 1, "plate": 1}],
    }
    assert problems(case, two) == []
    shared = copy.deepcopy(two)
    shared["placements"][2].update(plate=0, x=40)
    assert any("shares plate 0" in line for line in problems(case, shared))


def test_fill_plates_come_after_the_counted_ones():
    case = fill_case(placed=[1, 1])
    case["parts"][1].pop("fill")
    first = {"part": 1, "plate": 1, "x": 1, "y": 1, "angle": 0}
    answer = {**GOOD, "plate_count": 2, "placements": [GOOD["placements"][0], first]}
    assert any("after" in line for line in problems(case, answer))


def test_the_group_must_be_centred_when_the_case_says_so():
    case = {**CASE, "expect": {**CASE["expect"], "centre": [50, 50, 1]}}
    assert any("centre" in line for line in problems(case, GOOD))
    assert problems({**CASE, "expect": {**CASE["expect"], "centre": [11, 12, 1]}}, GOOD) == []


def test_a_case_that_must_be_refused():
    case = {**CASE, "expect": {"refused": True}}
    assert problems(case, {"error": "options: spacing"}) == []
    assert problems(case, GOOD) == ["the request should have been refused"]


def test_a_request_has_every_field():
    r = request({"name": "x", "parts": [{"shape": {"box": [1, 2, 3]}}], "zone": {"width": 5, "depth": 6}, "expect": {}})
    assert len(r["parts"][0].pop("vertices")) == 8 and len(r["parts"][0].pop("triangles")) == 12
    assert r["parts"] == [{"quantity": 1, "fill": False}]
    assert r["zone"] == {"width": 5, "depth": 6, "allowed": [], "excluded": [], "max_height": None}
    assert r["options"] == {
        "spacing": 2.0, "rotations": [0, 90, 180, 270], "centre": True, "resolution": 0.5, "fill_limit": 1000,
        "compact": False,
    }  # fmt: skip
    json.dumps(r)


def test_a_turned_part_is_the_same_shape():
    part = {"shape": {"box": [20, 10, 5]}, "turn": 90}
    ((x, y, z), *_) = request(CASE | {"parts": [part]})["parts"][0]["vertices"][1:]
    assert (x, y, z) == pytest.approx((0, 20, 0))


def test_an_angle_may_start_from_the_smallest_rectangle_when_asked():
    case = CASE | {"parts": [{"shape": {"box": [20, 10, 5]}, "turn": -30}], "expect": {"placed": [1]}}
    answer = GOOD | {"placements": [{"part": 0, "plate": 0, "x": 5, "y": 5, "angle": 30}]}
    assert "angle 30 is not one of" in problems(case, answer)[0]
    compact = case | {"options": case["options"] | {"compact": True}}
    assert problems(compact, answer) == []
    answer["placements"][0]["angle"] = 31
    assert "angle 31 is not one of" in problems(compact, answer)[0]


def test_cases_have_unique_ids():
    ids = [case["id"] for case in load()]
    assert len(ids) == len(set(ids)) > 20


RUNNER = """
import json, sys
from platenest import Options, Part, Zone, pack
r = json.load(sys.stdin)
parts = [Part(**p) for p in r["parts"]]
try:
    a = pack(parts, Zone(**r["zone"]), Options(**r["options"]))
except ValueError as e:
    print(json.dumps({"error": str(e)})); sys.exit()
print(json.dumps({"plate_count": a.plate_count, "placements": [vars(p) for p in a.placements],
                  "rejected": [vars(x) for x in a.rejected], "fill_limited": sorted(a.fill_limited)}))
"""


@pytest.mark.parametrize(
    "code, status, says",
    [
        (RUNNER, 0, "1 of 1 cases hold, 0 fail"),
        ('print(\'{"unsupported": "round beds"}\')', 0, "not supported yet: round beds (1)\n0 of 1 cases hold, 0 fail"),
        ("", 1, "no JSON"),
        ("print('hello')", 1, "no JSON"),
        ("import sys; sys.exit(3)", 1, "exit code 3"),
    ],
)
def test_another_implementation_runs_as_a_command(tmp_path, capsys, code, status, says):
    script = tmp_path / "runner.py"
    script.write_text(code)
    case = {**CASE, "id": "here: two boxes"}
    assert main([sys.executable, str(script)], [case]) == status
    out = capsys.readouterr().out
    assert says in out and (status == 0 or "here: two boxes" in out)


def test_a_command_that_does_not_exist_is_a_plain_message(capsys):
    assert main(["no-such-program-here"], [{**CASE, "id": "a: b"}]) == 1
    assert "no-such-program-here" in capsys.readouterr().out
