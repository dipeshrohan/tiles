"""A process model fitted to a sample plant's quality table (T11.01's method, T13.02 on each plant).

The quality measure of each part (a shot's porosity, a cell's self-discharge, a roll's sheet
resistance) is fitted by least squares on terms that process engineering names: each a process value,
or a value beyond a level, or off its set point. The levels are chosen on the fitting half too, from
a grid, by the least squared error. The fit uses the months before the plant's split; the months
after it judge it, against the error stated before it ran. Each plant's module
(`sample_plant/<plant>/process_fit.py`) gives its records, terms, grids and target, chosen from its
own files.
"""

import itertools
import math
import statistics
from collections.abc import Callable, Sequence
from dataclasses import dataclass


@dataclass(frozen=True)
class Target:
    mae: float  # at most, in the measure's unit
    rmse: float  # at most


def solve(a: list[list[float]], b: list[float]) -> list[float]:
    """Solves a·x = b (a square, well conditioned) by Gaussian elimination with partial pivoting."""
    n = len(b)
    m = [[*row, b[i]] for i, row in enumerate(a)]
    for col in range(n):
        pivot = max(range(col, n), key=lambda r: abs(m[r][col]))
        if abs(m[pivot][col]) < 1e-12:
            raise ValueError("the terms are collinear: no single fit")
        m[col], m[pivot] = m[pivot], m[col]
        for r in range(col + 1, n):
            f = m[r][col] / m[col][col]
            for c in range(col, n + 1):
                m[r][c] -= f * m[col][c]
    x = [0.0] * n
    for r in range(n - 1, -1, -1):
        x[r] = (m[r][n] - sum(m[r][c] * x[c] for c in range(r + 1, n))) / m[r][r]
    return x


def predict(coef: Sequence[float], t: Sequence[float]) -> float:
    return sum(c * x for c, x in zip(coef, t, strict=True))


def least_squares[R](
    data: Sequence[R], terms: Callable[[R], list[float]], value: Callable[[R], float]
) -> tuple[list[float], float]:
    """The coefficients minimising the squared error, and that error's sum."""
    k = len(terms(data[0]))
    xtx = [[0.0] * k for _ in range(k)]
    xty = [0.0] * k
    yy = 0.0
    for s in data:
        t = terms(s)
        y = value(s)
        yy += y * y
        for i in range(k):
            xty[i] += t[i] * y
            for j in range(i, k):
                xtx[i][j] += t[i] * t[j]
    for i in range(k):
        for j in range(i):
            xtx[i][j] = xtx[j][i]
    coef = solve(xtx, xty)
    # y'y - 2c'X'y + c'X'Xc, without a second pass over the data
    fitted = sum(coef[i] * xtx[i][j] * coef[j] for i in range(k) for j in range(k))
    return coef, yy - 2 * predict(coef, xty) + fitted


@dataclass(frozen=True)
class Errors:
    shots: int  # the records judged: shots, cells or rolls
    mae: float
    rmse: float
    r2: float
    bias: float  # mean of measured less predicted

    def meets(self, t: Target) -> bool:
        return self.mae <= t.mae and self.rmse <= t.rmse


def errors[R](
    coef: Sequence[float], terms: Callable[[R], list[float]], value: Callable[[R], float], data: Sequence[R]
) -> Errors:
    residuals = [value(s) - predict(coef, terms(s)) for s in data]
    mean = statistics.fmean(value(s) for s in data)
    total = sum((value(s) - mean) ** 2 for s in data)
    sse = sum(r * r for r in residuals)
    return Errors(
        len(data),
        statistics.fmean(abs(r) for r in residuals),
        math.sqrt(sse / len(data)),
        1 - sse / total,
        statistics.fmean(residuals),
    )


def choose[R](
    train: Sequence[R],
    terms: Callable[[R, tuple[float, ...]], list[float]],
    value: Callable[[R], float],
    grids: Sequence[Sequence[float]],
) -> tuple[tuple[float, ...], list[float]]:
    """The levels (one value from each grid, every combination tried in order) and the coefficients
    with the least squared error on `train`: the first such, on a tie."""
    best: tuple[float, tuple[float, ...], list[float]] | None = None
    for levels in itertools.product(*grids):

        def at(s: R, lv: tuple[float, ...] = levels) -> list[float]:
            return terms(s, lv)

        coef, sse = least_squares(train, at, value)
        if best is None or sse < best[0]:
            best = (sse, levels, coef)
    if best is None:
        raise ValueError("no levels to try")
    return best[1], best[2]


def row(name: str, e: Errors, target: Target, digits: int = 4) -> str:
    """A report's line of errors."""
    ok = "yes" if e.meets(target) else "**no**"
    d = digits
    return f"| {name} | {e.shots:,} | {e.mae:.{d}f} | {e.rmse:.{d}f} | {e.r2:.3f} | {e.bias:+.{d}f} | {ok} |"
