"""The wear check (T3.13): the browser's welder check on the same numbers, generalised to any
signal over HTTP, with its trend and the time to a limit."""

import json
import random
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from test_agents import ENG, VIEWER, api, site  # noqa: F401 - api and site are fixtures
from test_series import T0, load

from tiles_api import wear

FIXTURE: dict[str, Any] = json.loads(
    (Path(__file__).resolve().parents[2] / "test" / "fixtures" / "wear-check.json").read_text()
)
HOUR = timedelta(hours=1)


def close(a: float | None, b: float) -> bool:
    return a is not None and abs(a - b) <= 1e-12 * max(1.0, abs(b))


@pytest.mark.parametrize("tip", ["cathode", "anode"])
def test_the_browsers_welder_check_on_the_same_numbers(tip: str) -> None:
    baseline, last, change = wear.check(FIXTURE[tip], window=FIXTURE["window_hours"])
    expected = FIXTURE["results"][tip]
    assert close(baseline, expected["baseline"])
    assert close(last, expected["last"])
    assert close(change, expected["change"])


def test_idle_hours_are_skipped_as_the_browser_skips_them() -> None:
    # #566: the cathode's working hours on a calendar with idle nights, ending on an idle weekend.
    idle = FIXTURE["idle"]
    assert idle["hours"][-1] is None
    baseline, last, change = wear.check(idle["hours"], window=FIXTURE["window_hours"])
    for got, key in ((baseline, "baseline"), (last, "last"), (change, "change")):
        assert close(got, idle["result"][key]), key
        assert close(got, FIXTURE["results"]["cathode"][key]), key  # the same hours without the idle ones


def test_a_signal_read_every_6_hours_keeps_the_calendar_window() -> None:
    # Its gaps are its usual spacing, not idle time: the last day's 4 readings, as before #566.
    sparse = FIXTURE["sparse"]
    baseline, last, change = wear.check(sparse["hours"], window=FIXTURE["window_hours"])
    for got, key in ((baseline, "baseline"), (last, "last"), (change, "change")):
        assert close(got, sparse["result"][key]), key
    assert wear.working_slots([0, 6, 12, 18], 24) == list(range(24))  # nothing idle
    assert wear.working_slots([0, 1, 2, 3, 10], 12) == [0, 1, 2, 3, 10, 11]  # 6 empty hours > 4 x 1
    assert wear.working_slots([0, 1, 2], 10) == [0, 1, 2]  # idle after the last reading too
    assert wear.working_slots([], 3) == [0, 1, 2]


@pytest.mark.parametrize("case", FIXTURE["slots"], ids=lambda c: c["name"])
def test_idle_stretches_at_their_edges_as_the_browser_finds_them(case: dict[str, Any]) -> None:
    # More than 4 times the usual spacing (the median gap, not the smallest) is idle; 4 times isn't.
    assert wear.working_slots(case["occupied"], case["total"]) == case["kept"]


def test_idle_stretches_at_their_edges() -> None:
    every2 = [0, 2, 4, 6, 8]  # usual spacing 2: idle only past 8 hours
    assert wear.working_slots([*every2, 15, 17], 18) == list(range(18))  # 7 hours
    assert wear.working_slots([*every2, 16, 18], 19) == list(range(19))  # exactly 4 x 2
    assert wear.working_slots([*every2, 17, 19], 20) == [*range(9), *range(17, 20)]  # 9 hours
    assert wear.working_slots(every2, 15) == list(range(15))  # 7 hours after the last
    assert wear.working_slots(every2, 16) == list(range(16))  # exactly 4 x 2 after it
    assert wear.working_slots(every2, 17) == list(range(9))  # 9 hours after it
    # Every 3 hours with hourly bursts: the median gap is 3 (an 8-hour gap isn't idle), the smallest 1.
    assert wear.working_slots([0, 1, 2, 5, 8, 11, 14, 17, 25, 28], 29) == list(range(29))
    # An even number of gaps (1, 1, 3 and the run's): the mean of the middle two, 2 (idle past 8),
    # not the lower (1: past 4) nor the upper (3: past 12).
    assert wear.working_slots([0, 1, 2, 5, 11], 12) == list(range(12))  # 6 hours: kept
    assert wear.working_slots([0, 1, 2, 5, 14], 15) == [*range(6), 14]  # 9 hours: idle


def send(api: TestClient, site: str, tag: str, readings: list[tuple[datetime, float]]) -> str:  # noqa: F811
    imp = api.post(f"/sites/{site}/imports", json={"name": "plant.csv"}, headers=ENG).json()
    samples = [{"signal": tag, "at": at.isoformat(), "value": v} for at, v in readings]
    res = api.post(f"/sites/{site}/imports/{imp['id']}/samples", json={"samples": samples}, headers=ENG)
    assert res.status_code == 200, res.text
    found = api.get(f"/sites/{site}/signals", params={"q": tag}, headers=VIEWER).json()
    return str(found["signals"][0]["id"])


def z(at: datetime) -> str:
    return at.isoformat().replace("+00:00", "Z")


def test_a_6_hourly_signal_over_http_keeps_the_calendar_window(api: TestClient, site: str) -> None:  # noqa: F811
    hours = FIXTURE["sparse"]["hours"]
    sid = send(api, site, "p1.level", [(T0 + i * HOUR, v) for i, v in enumerate(hours) if v is not None])
    end = T0 + len(hours) * HOUR
    out = check(api, site, sid, end=end.isoformat()).json()
    for key in ("baseline", "last", "change"):
        assert close(out[key], FIXTURE["sparse"]["result"][key]), key
    assert (out["baseline_buckets"], out["recent_buckets"]) == (12, 4)
    assert (out["start"], out["recent_from"]) == (z(end - 96 * HOUR), z(end - 24 * HOUR))  # the calendar's


def test_the_baseline_is_found_up_to_three_times_the_windows_back(api: TestClient, site: str) -> None:  # noqa: F811
    # Working hours 8 to 10 days before the last day's, idle in between: in reach (12 days), and
    # out of it if the lookback were two times the windows (8 days).
    end = T0 + 400 * HOUR
    old = [(end - h * HOUR, 100.0) for h in range(250, 200, -1)]
    new = [(end - h * HOUR, 120.0) for h in range(24, 0, -1)]
    sid = send(api, site, "p2.force", old + new)
    out = check(api, site, sid, end=end.isoformat()).json()
    assert (out["verdict"], out["baseline_buckets"], out["recent_buckets"]) == ("wearing", 50, 24)
    assert (out["baseline"], out["last"]) == (100, 120)


def test_only_the_last_windows_of_working_hours_count(api: TestClient, site: str) -> None:  # noqa: F811
    # 200 working hours (each reading its hour's number), then an idle weekend: the baseline is
    # the 72 working hours before the last 24, not all 176 before them.
    end = T0 + 400 * HOUR
    first = end - 240 * HOUR
    sid = send(api, site, "p3.force", [(first + i * HOUR, float(i)) for i in range(200)])
    out = check(api, site, sid, end=end.isoformat()).json()
    assert (out["baseline_buckets"], out["recent_buckets"]) == (72, 24)
    assert (out["baseline"], out["last"]) == (139.5, 197.5)  # the medians of hours 104 to 175 and 196 to 199
    assert (out["start"], out["recent_from"]) == (z(first + 104 * HOUR), z(first + 176 * HOUR))


def test_the_check_ending_on_idle_time_judges_the_last_working_hours(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
) -> None:
    hours = FIXTURE["idle"]["hours"]
    imp = api.post(f"/sites/{site}/imports", json={"name": "plant.csv"}, headers=ENG).json()
    samples = [
        {"signal": "w03.cathode_power", "at": (T0 + i * HOUR).isoformat(), "value": v}
        for i, v in enumerate(hours)
        if v is not None
    ]
    assert api.post(f"/sites/{site}/imports/{imp['id']}/samples", json={"samples": samples}, headers=ENG).status_code
    signal = api.get(f"/sites/{site}/signals", params={"q": "w03.cathode_power"}, headers=VIEWER).json()
    sid = signal["signals"][0]["id"]
    end = T0 + len(hours) * HOUR  # a Monday morning after an idle weekend
    out = check(api, site, sid, end=end.isoformat(), baseline_hours=48).json()
    for key in ("baseline", "last", "change"):
        assert close(out[key], FIXTURE["idle"]["result"][key]), key
    assert (out["verdict"], out["baseline_buckets"], out["recent_buckets"], len(out["buckets"])) == (
        "wearing",
        48,
        24,
        72,
    )
    # The windows reach back over the idle hours: the recent one starts at its first working hour.
    working = [T0 + i * HOUR for i, v in enumerate(hours) if v is not None]
    assert (out["start"], out["recent_from"]) == (
        working[0].isoformat().replace("+00:00", "Z"),
        working[-24].isoformat().replace("+00:00", "Z"),
    )
    assert out["end"] == end.isoformat().replace("+00:00", "Z")
    # Idle for longer than three times the two windows: no working hours in reach, so it says so.
    late = check(api, site, sid, end=(end + 3 * 72 * HOUR).isoformat(), baseline_hours=48).json()
    assert (late["verdict"], late["recent_buckets"]) == ("not_enough_data", 0)


def buckets(values: list[float], first: float = 0) -> list[wear.Bucket]:
    return [wear.Bucket(first + i, v) for i, v in enumerate(values)]


def test_verdicts_follow_the_direction_and_threshold() -> None:
    base = buckets([100.0] * 10)
    up = buckets([100, 102, 104, 106, 108, 110], first=10)
    assert wear.assess(base, up).verdict == "wearing"  # +7% (the median of 104, 106, 108, 110)
    assert wear.assess(base, up, direction="down").verdict == "stable"
    assert wear.assess(base, up, threshold=0.1).verdict == "stable"
    a = wear.assess(base, up, limit=120)
    assert (a.baseline, a.last, a.change, a.slope_per_hour) == (100, 107, 0.07, 2)
    assert a.hours_to_limit == pytest.approx(6.5)  # (120 - 107) / 2
    assert wear.assess(base, up, limit=90).hours_to_limit is None  # moving away from it
    assert wear.assess(base, up, limit=110, direction="down").hours_to_limit == 0  # below it already
    assert wear.assess(base, up, limit=105, direction="up").hours_to_limit == 0
    down = buckets([100, 97, 94, 91, 88], first=10)
    assert wear.assess(base, down, direction="down").verdict == "wearing"
    assert wear.assess(base, down, direction="either").verdict == "wearing"


def test_one_spike_moves_neither_the_level_nor_the_slope() -> None:
    recent = buckets([100, 101, 102, 900, 104, 105, 106, 107], first=10)
    a = wear.assess(buckets([100.0] * 10), recent)
    assert a.slope_per_hour == 1
    assert a.last == 105.5  # the median of 104, 105, 106, 107


def test_too_few_buckets_or_a_zero_baseline_say_so() -> None:
    assert wear.assess(buckets([1.0] * 5), buckets([2.0] * 4, 5)).verdict == "not_enough_data"
    assert wear.assess(buckets([1.0] * 6), buckets([2.0] * 3, 6)).verdict == "not_enough_data"
    zero = wear.assess(buckets([0.0] * 6), buckets([2.0] * 4, 6))
    assert (zero.verdict, zero.change) == ("not_enough_data", None)


def check(api: TestClient, site: str, signal: str, **body: Any) -> Any:  # noqa: F811
    return api.post(f"/sites/{site}/signals/{signal}/wear-check", json=body, headers=VIEWER)


def test_the_welder_check_on_real_readings(api: TestClient, site: str) -> None:  # noqa: F811
    cathode = load(api, site, "w03.cathode_power", FIXTURE["cathode"], step=HOUR)
    anode = load(api, site, "w03.anode_power", FIXTURE["anode"], step=HOUR)
    end = (T0 + 72 * HOUR).isoformat()
    res = check(api, site, cathode, end=end, baseline_hours=48, limit=1900)
    assert res.status_code == 200, res.text
    out = res.json()
    expected = FIXTURE["results"]["cathode"]
    for key in ("baseline", "last", "change"):
        assert close(out[key], expected[key]), key
    assert (out["verdict"], out["baseline_buckets"], out["recent_buckets"], len(out["buckets"])) == (
        "wearing",
        48,
        24,
        72,
    )
    assert out["slope_per_day"] > 0
    assert 0 < out["hours_to_limit"] < 24
    assert out["text"].startswith("Wearing: the recent level is 1,785, 10.2% above the baseline of 1,620")
    assert "reaches 1,900 in about" in out["text"]
    # By default it ends just after the latest reading: the same answer.
    assert close(check(api, site, cathode, baseline_hours=48).json()["change"], expected["change"])

    calm = check(api, site, anode, end=end, baseline_hours=48, limit=1900).json()
    assert calm["verdict"] == "stable"
    assert close(calm["change"], FIXTURE["results"]["anode"]["change"])
    assert calm["text"] == (
        "Stable: the recent level is 1,459, 0.6% above the baseline of 1,451 (the threshold is 5%); "
        "it rises 7.957 a day; at that pace it reaches 1,900 in about 55 days."
    )

    few = check(api, site, cathode, end=(T0 + 3 * HOUR).isoformat(), baseline_hours=48).json()
    assert few["verdict"] == "not_enough_data"
    assert few["text"].startswith("Not enough readings: 0 baseline bucket(s)")


def test_requests_are_checked(api: TestClient, site: str) -> None:  # noqa: F811
    signal = load(api, site, "w03.cathode_power", [1.0, 2.0])
    assert check(api, site, "00000000-0000-0000-0000-000000000000").status_code == 404
    for body, why in (
        ({"recent_hours": 1.5}, "recent_hours must be a whole number of buckets"),
        ({"baseline_hours": 24 * 120}, "at most 120 days"),
        ({"bucket_minutes": 1, "baseline_hours": 100}, "At most 5000 buckets"),
        ({"bucket_minutes": 1, "recent_hours": 24, "baseline_hours": 24}, "At most 500 buckets in the recent"),
        ({"recent_hours": 2, "last": 4}, "at least `last` buckets"),
        ({"direction": "sideways"}, ""),
        ({"threshold": 0}, ""),
    ):
        res = check(api, site, signal, **body)
        assert res.status_code == 422, body
        assert why in res.text, body
    assert api.post(f"/sites/{site}/signals/{signal}/wear-check", json={}, headers=ENG).status_code == 200


def test_a_limit_already_passed_counts_on_either_side_of_the_baseline() -> None:
    base = buckets([100.0] * 10)
    over = buckets([116, 118, 120, 122, 124], first=10)  # rising past a limit above the baseline
    assert wear.assess(base, over, limit=110).hours_to_limit == 0
    back = buckets([128, 126, 124, 122, 120], first=10)  # falling back toward it: still past it
    assert wear.assess(base, back, limit=110).hours_to_limit == 0
    under = buckets([90, 88, 86, 84, 82], first=10)  # below a limit under the baseline
    assert wear.assess(base, under, limit=95).hours_to_limit == 0
    assert wear.assess(base, under, limit=70).hours_to_limit == pytest.approx(7.5)  # (70 - 85) / -2


def test_a_fall_is_negative_whatever_the_baselines_sign() -> None:
    vacuum = wear.assess(buckets([-10.0] * 6), buckets([-12.0] * 4, 6), direction="down")
    assert vacuum.change == pytest.approx(-0.2)
    assert vacuum.verdict == "wearing"


def test_the_threshold_is_written_as_given(api: TestClient, site: str) -> None:  # noqa: F811
    signal = load(api, site, "w03.cathode_power", FIXTURE["cathode"], step=HOUR)
    out = check(api, site, signal, baseline_hours=48, threshold=0.025).json()
    assert "(the threshold is 2.5%)" in out["text"]


def test_sens_interval_of_the_slope_and_the_time_to_a_limit() -> None:
    # Six pairwise slopes, sorted -1, 0.5, 0.667, 1, 1.5, 2; for 4 points C = 1.96 * sqrt(4 * 3 * 13 / 18).
    pts = [wear.Bucket(0, 0), wear.Bucket(1, 1), wear.Bucket(2, 3), wear.Bucket(3, 2)]
    assert wear.sen_interval(pts) == (-1, 2)
    assert wear.sen_interval(pts[:2]) is None  # too few to say
    # SciPy's theilslopes on the same points gives these (scipy.stats.theilslopes(y, x, 0.95)).
    xs = range(10)
    ys = [0.0, 1.3, 1.9, 3.4, 3.8, 5.6, 5.9, 7.3, 8.2, 8.8]
    assert wear.sen_interval([wear.Bucket(x, y) for x, y in zip(xs, ys, strict=True)]) == (0.9, 1.08)
    tied = [1, 1, 2, 2, 2, 3, 3, 4, 4, 5]  # tied values narrow the interval, as SciPy's does
    assert wear.sen_interval([wear.Bucket(x, y) for x, y in zip(xs, tied, strict=True)]) == (1 / 3, 0.5)
    rng = random.Random(7)  # noqa: S311 - test data
    rising = [wear.Bucket(i, 10 + 0.5 * i + rng.gauss(0, 1)) for i in range(24)]
    low, high = wear.sen_interval(rising) or (0, 0)
    assert low < (wear.theil_sen(rising) or 0) < high and low > 0.3 and high < 0.7
    flat = [wear.Bucket(i - 10, 10) for i in range(8)]
    a = wear.assess(flat, rising, direction="up", limit=40)
    assert a.hours_to_limit is not None and a.hours_interval is not None
    earliest, latest = a.hours_interval
    assert latest is not None and earliest < a.hours_to_limit < latest
    # A slope that may be falling: there is an earliest time, but it may never get there.
    assert wear._hours_between(40, 10, (-0.1, 0.5), "up") == (60, None)
    assert wear._hours_between(40, 10, (0.25, 0.5), "up") == (60, 120)
    assert wear._hours_between(40, 10, (-0.5, -0.1), "up") is None
    # The median slope may miss the limit while the interval's fastest reaches it: maybe.
    steady = [wear.Bucket(i, 10 + (0.3 if i % 2 else -0.3) + 0.01 * i) for i in range(24)]
    c = wear.assess(flat, steady, direction="up", limit=11)
    assert c.hours_interval is not None and c.hours_interval[0] > 0
    assert wear._hours_between(None, 10, (0.25, 0.5), "up") is None
