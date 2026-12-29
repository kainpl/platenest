"""``Options.compact``: the angle a part was drawn at must not decide how many fit. Layouts: ``cases/compact.json``."""

import pytest
import shapes
from shapes import box, chevron, ring, turned

from platenest import Options, Part, Progress, Zone, optimize, pack
from platenest.raster import compact_turn

COMPACT = Options(compact=True)


def bracket(angle: float) -> Part:
    vertices, triangles = shapes.bracket(60, 45, 15, 5)
    return Part(turned(vertices, angle), triangles, fill=True)


@pytest.mark.parametrize("angle", [-40, -10, 5, 30, 44])
def test_the_turn_undoes_the_angle_of_a_box(angle):
    vertices, triangles = box(60, 20, 5)
    assert compact_turn(Part(turned(vertices, angle), triangles)) == pytest.approx(-angle, abs=1e-3)


def test_a_part_that_is_compact_already_is_not_turned():
    assert compact_turn(Part(*box(60, 20, 5))) == 0
    assert compact_turn(Part(*ring(40, 20, 5))) == 0


def test_pack_finds_as_many_however_the_part_was_turned():
    vertices, triangles = chevron(20, 18, 30, 8, 8, 5)
    parts = [Part(turned(vertices, angle), triangles, fill=True) for angle in range(0, 90, 15)]
    assert set(pack(parts, Zone(100, 100), COMPACT).fill_counts.values()) == {10}
    assert len(set(pack(parts, Zone(100, 100)).fill_counts.values())) > 1  # the reason for the option


def test_the_progress_counts_the_runs_of_both_ways():
    seen: list[Progress] = []
    pack([bracket(30)], Zone(120, 120), COMPACT, progress=seen.append)
    assert {event.runs for event in seen} == {24} and seen[-1].run == 24


@pytest.mark.parametrize("free_rotation", [False, True])
@pytest.mark.parametrize("angle", [0, 30])
def test_optimize_finds_as_many_however_the_part_was_turned(angle, free_rotation):
    best = []
    result = optimize(
        [bracket(angle)],
        Zone(120, 120),
        COMPACT,
        seconds=120,  # ``finish`` ends it with the eighth copy; a busy machine needs longer for the same attempts
        attempt_seconds=3,  # an attempt in the way that holds fewer is not worth more
        free_rotation=free_rotation,
        progress=lambda event: best.append(event.best.fill_counts[0]),
        finish=lambda: bool(best) and best[-1] >= 8,
    )
    assert result.fill_counts[0] >= 8


def test_optimize_does_not_turn_a_part_unless_asked():
    result = optimize([bracket(30)], Zone(120, 120), seconds=3)
    assert {placement.angle % 90 for placement in result.placements} == {0}
