"""One plate: what is occupied, and where a shape still fits.

A position is free for a shape when its GROWN mask touches no pixel of a part already placed
and its RAW mask touches no blocked pixel. Only the incoming shape is dilated, so two parts end
up one full spacing apart, not two. Both conditions are evaluated for every position at once by
correlating the mask with the plate (``cv2.matchTemplate``), then the chosen position is checked
exactly — the correlation is floating-point and must not be the last word on an overlap.

That correlation is the expensive step, so it is not done again for every copy. A copy only takes
positions away, and which ones depends on nothing but the two shapes and where the copy lies.
:class:`Shared` keeps that map for every pair of shapes, and a plate keeps the free positions of the
shapes it is asked about and cuts the maps of the copies out of them.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal

import cv2
import numpy as np

from platenest.raster import Shape

Gravity = Literal["y", "x", "xy"]
GRAVITIES: tuple[Gravity, ...] = ("y", "x", "xy")


_PAIR_BYTES = 256 * 1024 * 1024  # what the maps of pairs may take together before they are dropped


def _clear(image: np.ndarray, template: np.ndarray) -> np.ndarray:
    """Every position of ``template`` in ``image``: True where the two have no pixel in common."""
    return cv2.matchTemplate(image.astype(np.float32), template.astype(np.float32), cv2.TM_CCORR) < 0.5


@dataclass
class Shared:
    """What every plate of one ``pack()`` call has in common. The keys are the shapes and not their ``id``, which a
    later shape may get again."""

    blocked: dict[Shape, np.ndarray] = field(default_factory=dict)  # positions clear of blocked pixels
    pairs: dict[tuple[Shape, Shape], np.ndarray] = field(default_factory=dict)  # positions clear of a copy laid
    pair_bytes: int = 0

    def pair(self, shape: Shape, laid: Shape) -> np.ndarray:
        """Where ``shape`` is clear of ``laid``, from the position where the two just touch."""
        clear = self.pairs.get((shape, laid))
        if clear is None:
            height, width = shape.grown.shape
            around = np.pad(laid.raw, ((height - 1, height - 1), (width - 1, width - 1)))
            clear = _clear(around, shape.grown)
            if self.pair_bytes + clear.nbytes > _PAIR_BYTES:
                self.pairs.clear()
                self.pair_bytes = 0
            self.pairs[shape, laid] = clear
            self.pair_bytes += clear.nbytes
        return clear


def _reach(shape: Shape) -> tuple[int, int]:
    """How far, in columns and rows, a position may lie before a copy and still be too near to it."""
    height, width = shape.raw.shape
    return width + shape.grow, height + shape.grow


def _pair_size(shape: Shape, laid: Shape) -> int:
    """Pixels of the map of a pair."""
    height, width = (a + b - 1 for a, b in zip(laid.raw.shape, shape.grown.shape, strict=True))
    return height * width


def _first(free: np.ndarray, gravity: Gravity) -> tuple[int, int] | None:
    """``(col, row)`` of the free position with the smallest :meth:`Plate.score`."""
    if gravity == "y":  # row·W + col: the first free cell in row-major order
        row, col = divmod(int(free.argmax()), free.shape[1])
    elif gravity == "x":  # col·H + row: the first free cell in column-major order
        col = int(free.any(axis=0).argmax())
        row = int(free[:, col].argmax())
    else:  # row + col, then row: the first free cell of a row is the best one in it
        cols, rows = free.argmax(axis=1), np.arange(free.shape[0])
        row = int(np.where(free[rows, cols], rows + cols, sum(free.shape)).argmin())
        col = int(cols[row])
    return (col, row) if free[row, col] else None


class Plate:
    def __init__(self, allowed: np.ndarray, shared: Shared | None = None) -> None:
        self._shared = shared if shared is not None else Shared()
        self._height, self._width = allowed.shape
        self._blocked = ~allowed
        self._occupied = np.zeros(allowed.shape, dtype=bool)
        self._bounds: tuple[int, int, int, int] | None = None
        self._laid: list[tuple[Shape, int, int]] = []
        self._kept: dict[Shape, np.ndarray] = {}  # the free positions of a shape, up to date

    @property
    def empty(self) -> bool:
        return self._bounds is None

    @property
    def size(self) -> tuple[int, int]:
        """``(width_px, height_px)``."""
        return self._width, self._height

    def bounds(self) -> tuple[int, int, int, int]:
        """``(col0, row0, col1, row1)`` of everything placed, end exclusive; zeros for an empty plate."""
        return self._bounds or (0, 0, 0, 0)

    def _size(self, shape: Shape) -> int:
        """Pixels a correlation of the whole plate looks at."""
        return (self._height + 2 * shape.grow) * (self._width + 2 * shape.grow)

    def _clear_of_parts(self, shape: Shape) -> np.ndarray:
        return _clear(np.pad(self._occupied, shape.grow), shape.grown)

    def _free(self, shape: Shape) -> np.ndarray | None:
        height, width = shape.raw.shape
        if height > self._height or width > self._width:
            return None
        free = self._kept.get(shape)
        if free is None:
            clear_of_blocked = self._shared.blocked.get(shape)
            if clear_of_blocked is None:
                clear_of_blocked = self._shared.blocked[shape] = _clear(self._blocked, shape.raw)
            free = self._kept[shape] = clear_of_blocked.copy()
            missing = {laid for laid, _, _ in self._laid if (shape, laid) not in self._shared.pairs}
            if sum(_pair_size(shape, laid) for laid in missing) > self._size(shape):
                free &= self._clear_of_parts(shape)
            else:
                for copy in self._laid:
                    self._take(free, shape, *copy)
        return free

    def release(self) -> None:
        """Forget the positions kept. They cost a map of the plate per shape and come back when they are needed."""
        self._kept.clear()

    def fits(self, shape: Shape, col: int, row: int) -> bool:
        """Exact check of one position."""
        height, width = shape.raw.shape
        if col < 0 or row < 0 or row + height > self._height or col + width > self._width:
            return False
        if (self._blocked[row : row + height, col : col + width] & shape.raw).any():
            return False
        g = shape.grow
        r0, c0 = max(0, row - g), max(0, col - g)
        r1, c1 = min(self._height, row + height + g), min(self._width, col + width + g)
        grown = shape.grown[r0 - (row - g) : r1 - (row - g), c0 - (col - g) : c1 - (col - g)]
        return not (self._occupied[r0:r1, c0:c1] & grown).any()

    def best(self, shape: Shape, gravity: Gravity) -> tuple[int, int] | None:
        """``(col, row)`` for the shape's raw corner with the smallest gravity score, or None."""
        free = self._free(shape)
        while free is not None and (position := _first(free, gravity)) is not None:
            if self.fits(shape, *position):
                return position
            col, row = position
            free[row, col] = False  # a rounding artefact of the correlation; look further
        return None

    def put(self, shape: Shape, col: int, row: int) -> None:
        height, width = shape.raw.shape
        self._occupied[row : row + height, col : col + width] |= shape.raw
        if self._bounds is None:
            self._bounds = (col, row, col + width, row + height)
        else:
            c0, r0, c1, r1 = self._bounds
            self._bounds = (min(c0, col), min(r0, row), max(c1, col + width), max(r1, row + height))
        self._laid.append((shape, col, row))
        for other, free in self._kept.items():
            self._take(free, other, shape, col, row)

    def _take(self, free: np.ndarray, shape: Shape, laid: Shape, col: int, row: int) -> None:
        """Take from the free positions of ``shape`` those too near to ``laid``, which lies at ``col``, ``row``."""
        if _pair_size(shape, laid) > self._size(shape):  # two big parts: the plate is the smaller map
            free &= self._clear_of_parts(shape)
            return
        clear = self._shared.pair(shape, laid)
        # the first position of the map: the grown shape just touches the copy
        left, top = (at + 1 - size for at, size in zip((col, row), _reach(shape), strict=True))
        c0, r0 = max(0, left), max(0, top)
        c1, r1 = min(free.shape[1], left + clear.shape[1]), min(free.shape[0], top + clear.shape[0])
        if c0 < c1 and r0 < r1:
            free[r0:r1, c0:c1] &= clear[r0 - top : r1 - top, c0 - left : c1 - left]

    def score(self, col: int, row: int, gravity: Gravity) -> int:
        """The gravity score ``best`` minimises — lets a caller compare positions of different shapes."""
        if gravity == "y":
            return row * self._width + col
        if gravity == "x":
            return col * self._height + row
        return (row + col) * (self._height + self._width) + row
