"""Where a shape fits is kept from copy to copy; it must stay what a look at every single position says."""

import cv2
import numpy as np
import pytest
from shapes import bracket, frame, ring, turned

from platenest import Options, Part, Zone, pack
from platenest.plate import GRAVITIES, Plate, Shared
from platenest.raster import footprints
from platenest.zone import allowed_mask

ZONE = Zone(70, 60, excluded=[[(0, 0), (9, 0), (9, 14), (0, 14)]])


def _by_hand(plate, shape, gravity):
    """The free position with the least gravity, from the exact check of each one."""
    (height, width), (cols, rows) = shape.raw.shape, plate.size
    free = [
        (col, row) for row in range(rows - height + 1) for col in range(cols - width + 1) if plate.fits(shape, col, row)
    ]
    return min(free, key=lambda at: plate.score(*at, gravity), default=None)


@pytest.mark.parametrize("spacing", [0, 2])
@pytest.mark.parametrize("gravity", GRAVITIES)
def test_the_best_position_is_that_of_a_look_at_all_of_them(gravity, spacing):
    options = Options(spacing=spacing, resolution=1)
    slanted = turned(bracket(18, 13, 5, 5)[0], 25), bracket(18, 13, 5, 5)[1]
    shapes = [s for mesh in (frame(26, 22, 3, 5), slanted, ring(9, 5, 5)) for s in footprints(Part(*mesh), options)]
    plate, laid = Plate(allowed_mask(ZONE, options)), 0
    for turn in range(60):  # shapes take turns, so a copy of one has to show in the positions of the others
        shape = shapes[turn % len(shapes)]
        position = plate.best(shape, gravity)
        assert position == _by_hand(plate, shape, gravity)
        if position is not None:
            plate.put(shape, *position)
            laid += 1
    assert laid > 8


def test_a_released_plate_finds_the_same_positions():
    options = Options(spacing=2, resolution=1)
    shapes = footprints(Part(*bracket(18, 13, 5, 5)), options)
    kept, released = (Plate(allowed_mask(ZONE, options)) for _ in range(2))
    for _ in range(6):
        position = kept.best(shapes[0], "xy")
        assert released.best(shapes[0], "xy") == position
        for plate in (kept, released):
            plate.put(shapes[0], *position)
        released.release()
    assert [kept.best(s, "y") for s in shapes] == [released.best(s, "y") for s in shapes]


@pytest.fixture
def correlations(monkeypatch):
    seen = []
    match = cv2.matchTemplate
    monkeypatch.setattr(cv2, "matchTemplate", lambda *args: seen.append(args[0].shape) or match(*args))
    return seen


def test_copies_of_a_part_correlate_only_pairs_of_shapes(correlations):
    """A correlation is the expensive step: one for every copy made a full bed take minutes."""
    assert pack([Part(*bracket(18, 13, 5, 5), quantity=24)], Zone(120, 120)).plate_count == 1
    assert len(correlations) <= 4 + 4 * 4  # every rotation with the edge of the bed, and with every other rotation


def test_filling_a_plate_correlates_only_pairs_of_shapes(correlations):
    result = pack([Part(*bracket(18, 13, 5, 5), fill=True)], Zone(120, 120))
    assert result.fill_counts[0] > 30
    assert len(correlations) <= 4 + 4 * 4


def test_big_parts_use_the_plate_when_it_is_smaller_than_the_pair(correlations):
    """The positions of two big parts to each other are a larger map than the plate itself."""
    result = pack([Part(*np_box(90, 40), quantity=2)], Zone(100, 100))
    assert result.plate_count == 1
    assert max(height * width for height, width in correlations) <= (200 + 2 * 5) ** 2


def np_box(width, depth):
    corners = np.array([(0, 0, 0), (width, 0, 0), (width, depth, 0), (0, depth, 0)], dtype=float)
    return corners, np.array([(0, 1, 2), (0, 2, 3)])


def test_a_shape_never_gets_the_positions_of_one_that_is_gone():
    """``compact`` drops the shapes of a turn that does not fit, and a new object may get the address of an old one."""
    options = Options(spacing=2, resolution=1, rotations=(0,))
    allowed = allowed_mask(ZONE, options)
    shared = Shared()
    for width in range(8, 40):
        shape = footprints(Part(*np_box(width, 48 - width)), options)[0]
        seen = []
        for plate in (Plate(allowed, shared), Plate(allowed)):
            plate.put(shape, *plate.best(shape, "y"))
            seen.append(plate.best(shape, "y"))
        assert seen[0] == seen[1]
        del shape, plate


def test_a_small_part_on_a_used_plate_does_not_correlate_the_plate(correlations):
    """The first look at a plate with other parts on it comes from the pairs too, while they are smaller than it."""
    meshes = [bracket(18, 13, 5, 5), bracket(24, 10, 4, 5), frame(16, 12, 3, 5), bracket(9, 14, 3, 5)]
    assert pack([Part(*mesh, quantity=3) for mesh in meshes], Zone(150, 150)).plate_count == 1
    plate = [size for size in correlations if min(size) >= 300]
    assert len(plate) <= 3 * 4 + 2  # only the edge of the bed, once for every distinct shape
