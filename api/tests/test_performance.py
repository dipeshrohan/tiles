"""How the warnings did (T3.10): real warnings scored against the MES's events, as the browser does."""

from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg.rows import dict_row
from test_agents import ADMIN, ENG, VIEWER, api, site  # noqa: F401 - api and site are fixtures
from test_detectors import FIXTURE, create
from test_onboarding import scans_of_readings

from tiles_api import performance

EVERY = timedelta(seconds=FIXTURE["cycleSeconds"])
HORIZON_H = FIXTURE["horizonShots"] * FIXTURE["cycleSeconds"] / 3600


def send(api: TestClient, site: str, samples: list[dict[str, Any]]) -> None:  # noqa: F811
    imp = api.post(f"/sites/{site}/imports", json={"name": "plant.csv"}, headers=ENG).json()
    res = api.post(f"/sites/{site}/imports/{imp['id']}/samples", json={"samples": samples}, headers=ENG)
    assert res.status_code == 200, res.text


def signal_id(api: TestClient, site: str, tag: str) -> str:  # noqa: F811
    return str(api.get(f"/sites/{site}/signals", params={"q": tag}, headers=VIEWER).json()["signals"][0]["id"])


def plant(api: TestClient, site: str) -> dict[str, Any]:  # noqa: F811
    """The browser's friction history ending now, its downtime on an MES event signal, a detector run."""
    end = datetime.now(UTC).replace(microsecond=0) - timedelta(minutes=10)
    n = len(FIXTURE["values"])
    at = [end - (n - 1 - i) * EVERY for i in range(n)]
    send(
        api,
        site,
        [
            {"signal": "dc1.friction", "at": t.isoformat(), "value": v}
            for t, v in zip(at, FIXTURE["values"], strict=True)
        ],
    )
    downtime = [
        {"signal": "mes.dc1.downtime", "at": at[d["shot"]].isoformat(), "value": d["code"]} for d in FIXTURE["downtime"]
    ]
    other = [{"signal": "mes.dc2.downtime", "at": at[1000].isoformat(), "value": "DT-TOOL"}]
    scrap = [
        {"signal": "mes.dc1.scrap", "at": at[i].isoformat(), "value": v} for i, v in ((1350, 0), (1360, 3))
    ]  # no warning before it
    send(api, site, downtime + other + scrap)
    for tag, kind, asset in (
        ("mes.dc1.downtime", "downtime", "DC-01"),
        ("mes.dc2.downtime", "downtime", "DC-02"),
        ("mes.dc1.scrap", "scrap", "DC-01"),
    ):
        res = api.patch(
            f"/sites/{site}/signals/{signal_id(api, site, tag)}", json={"event_kind": kind, "asset": asset}, headers=ENG
        )
        assert (res.status_code, res.json()["event_kind"], res.json()["asset"]) == (200, kind, asset)
    detector = create(api, site, signal_id(api, site, "dc1.friction"), asset="DC-01").json()
    assert detector["asset"] == "DC-01"
    assert api.post(f"/sites/{site}/detectors/{detector['id']}/run", headers=ENG).json()["opened"] == 3
    return {"at": at, "detector": detector}


def event_signal(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    tag: str,
    readings: list[tuple[datetime, Any]],
    kind: str = "downtime",
    asset: str | None = "DC-01",
) -> None:
    """An event signal with these readings."""
    send(api, site, [{"signal": tag, "at": at.isoformat(), "value": v} for at, v in readings])
    body = {"event_kind": kind} | ({"asset": asset} if asset else {})
    res = api.patch(f"/sites/{site}/signals/{signal_id(api, site, tag)}", json=body, headers=ENG)
    assert (res.status_code, res.json()["asset"]) == (200, asset)


def report(api: TestClient, site: str, **query: Any) -> Any:  # noqa: F811
    res = api.get(f"/sites/{site}/performance", params={"horizon_hours": HORIZON_H, **query}, headers=VIEWER)
    assert res.status_code == 200, res.text
    return res.json()


def test_real_warnings_are_scored_against_the_mes_events_as_the_browser_scores_them(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
) -> None:
    p = plant(api, site)
    out = report(api, site)
    t = out["totals"]
    # The three downtimes, plus the one scrap reading that wasn't 0; DC-02 has no detector.
    assert (t["events"], t["caught"], t["warnings"], t["true_warnings"], t["false_warnings"]) == (4, 3, 3, 3, 0)
    assert (t["recall"], t["precision"]) == (0.75, 1)
    assert t["confirmed"] == {"true_alarm": 0, "false_alarm": 0, "unknown": 0, "unresolved": 3}
    assert out["unwatched"] == [{"asset": "DC-02", "events": 1}]
    downtimes = sorted((e for e in out["events"] if e["kind"] == "downtime"), key=lambda e: e["at"])
    # The browser's warning times (test/fixtures/friction-detection.json).
    leads = [s["leadShots"] * FIXTURE["cycleSeconds"] for s in FIXTURE["scored"]]
    assert [(e["code"], e["warning_seconds"]) for e in downtimes] == [
        (d["code"], lead) for d, lead in zip(FIXTURE["downtime"], leads, strict=True)
    ]
    assert all(e["detector"] == "dc1-friction" for e in downtimes)
    (scrap,) = [e for e in out["events"] if e["kind"] == "scrap"]
    assert (scrap["code"], scrap["warned_at"], scrap["signal_tag"]) == ("3", None, "mes.dc1.scrap")
    (row,) = out["detectors"]
    assert (row["name"], row["asset"], row["matched"], row["recall"]) == ("dc1-friction", "DC-01", True, 0.75)

    # Only the targeted codes: the lubrication stop no longer counts, so its warning is false.
    seizures = report(api, site, codes=["DT-SEIZURE"])["totals"]
    assert (seizures["events"], seizures["caught"], seizures["true_warnings"], seizures["false_warnings"]) == (
        2,
        2,
        2,
        1,
    )
    # The last day only: the first downtime (27 h ago) and its warning are out of the period.
    day = report(api, site, days=1)["totals"]
    assert (day["events"], day["warnings"]) == (3, 2)

    # What people said counts too.
    first = api.get(f"/sites/{site}/warnings", headers=VIEWER).json()[-1]
    api.post(f"/sites/{site}/warnings/{first['id']}/resolve", json={"outcome": "true_alarm"}, headers=ENG)
    assert report(api, site)["totals"]["confirmed"] == {
        "true_alarm": 1,
        "false_alarm": 0,
        "unknown": 0,
        "unresolved": 2,
    }

    # A detector without an asset can't be matched: it is listed, but not scored.
    path = f"/sites/{site}/detectors/{p['detector']['id']}"
    assert api.patch(path, json={"asset": None}, headers=VIEWER).status_code == 403
    assert api.patch(path, json={"asset": None}, headers=ENG).json()["asset"] is None
    unmatched = report(api, site)
    assert unmatched["detectors"][0]["matched"] is False
    assert unmatched["totals"]["events"] == 0
    assert {u["asset"] for u in unmatched["unwatched"]} == {"DC-01", "DC-02"}


def test_events_settings_are_checked_and_audited(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    database_url: str,
) -> None:
    send(api, site, [{"signal": "mes.downtime", "at": "2026-08-01T00:00:00Z", "value": "DT-1"}])
    sid = signal_id(api, site, "mes.downtime")
    path = f"/sites/{site}/signals/{sid}"
    for bad in ({"event_kind": "outage"}, {"asset": " DC-01"}, {"asset": ""}, {"asset": "x" * 101}):
        assert api.patch(path, json=bad, headers=ENG).status_code == 422, bad
    assert api.patch(path, json={"event_kind": "downtime"}, headers=VIEWER).status_code == 403
    assert api.patch(path, json={"event_kind": "downtime", "asset": "DC 01"}, headers=ENG).status_code == 200
    cleared = api.patch(path, json={"event_kind": None}, headers=ENG).json()
    assert (cleared["event_kind"], cleared["asset"]) == (None, "DC 01")
    with psycopg.connect(database_url, row_factory=dict_row) as conn:
        audited = conn.execute(
            "SELECT before, after FROM audit_log WHERE action = 'signal.update' AND entity_id = %s ORDER BY id", [sid]
        ).fetchall()
    assert audited[0]["after"] == {"tag": "mes.downtime", "event_kind": "downtime", "asset": "DC 01"}
    assert audited[1]["before"] == {"tag": "mes.downtime", "event_kind": "downtime"}


def test_too_many_events_ask_for_a_shorter_period(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    plant(api, site)
    monkeypatch.setattr(performance, "MAX_EVENTS", 3)
    res = api.get(f"/sites/{site}/performance", headers=VIEWER)
    assert (res.status_code, res.json()["detail"]) == (
        422,
        "More than 3 events in this period: choose a shorter one, or some codes",
    )
    # The limit itself is accepted: the plant has five events.
    monkeypatch.setattr(performance, "MAX_EVENTS", 4)
    assert api.get(f"/sites/{site}/performance", headers=VIEWER).status_code == 422
    monkeypatch.setattr(performance, "MAX_EVENTS", 5)
    assert sum(u["events"] for u in report(api, site)["unwatched"]) + report(api, site)["totals"]["events"] == 5
    monkeypatch.setattr(performance, "MAX_EVENTS", 3)
    assert api.get(f"/sites/{site}/performance", params={"days": 0}, headers=VIEWER).status_code == 422
    assert api.get(f"/sites/{site}/performance", headers=ADMIN).status_code == 422  # still too many


def test_only_what_a_detector_judged_counts_and_a_warning_before_the_period_still_warns(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
) -> None:
    p = plant(api, site)
    at = p["at"]
    now = datetime.now(UTC)
    send(
        api,
        site,
        [
            # Before the friction history began, and after the detector's last run: neither counts.
            {"signal": "mes.dc1.downtime", "at": (at[0] - timedelta(days=3)).isoformat(), "value": "DT-OLD"},
            {"signal": "mes.dc1.downtime", "at": (now - timedelta(minutes=2)).isoformat(), "value": "DT-NEW"},
            # Another stream on the asset reporting the same code at the same time as the scrap.
            {"signal": "mes.dc1.rework", "at": at[1360].isoformat(), "value": "3"},
        ],
    )
    api.patch(
        f"/sites/{site}/signals/{signal_id(api, site, 'mes.dc1.rework')}",
        json={"event_kind": "other", "asset": "DC-01"},
        headers=ENG,
    )
    out = report(api, site)
    assert out["totals"]["events"] == 5  # the four, and the rework; not DT-OLD or DT-NEW
    assert {e["code"] for e in out["events"]} >= {"3"} and not {"DT-OLD", "DT-NEW"} & {e["code"] for e in out["events"]}
    (row,) = out["detectors"]
    assert row["judged_from"] == at[0].isoformat().replace("+00:00", "Z")
    assert row["judged_until"] < (now - timedelta(minutes=5)).isoformat()
    threes = sorted((e["kind"], e["signal_tag"]) for e in out["events"] if e["code"] == "3")
    assert threes == [("other", "mes.dc1.rework"), ("scrap", "mes.dc1.scrap")]

    # The last four hours: the warning before it (4.6 h ago) still warned of the downtime in it.
    recent = report(api, site, days=4 / 24)
    t = recent["totals"]
    assert (t["events"], t["caught"], t["warnings"], t["false_warnings"]) == (1, 1, 0, 0)
    (event,) = recent["events"]
    assert event["warning_seconds"] == FIXTURE["scored"][2]["leadShots"] * FIXTURE["cycleSeconds"]


def test_time_to_cause_is_from_each_stop_to_its_warning_resolved_as_a_true_alarm(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
) -> None:
    plant(api, site)
    assert report(api, site)["time_to_cause"] == []  # no cause recorded yet
    warnings = api.get(f"/sites/{site}/warnings", headers=VIEWER).json()
    for w, outcome in zip(warnings, ("true_alarm", "true_alarm", "false_alarm"), strict=True):
        res = api.post(f"/sites/{site}/warnings/{w['id']}/resolve", json={"outcome": outcome}, headers=ENG)
        assert res.status_code == 200, res.text
    out = report(api, site)
    stops = [e for e in out["events"] if e["kind"] == "downtime" and e["cause_seconds"] is not None]
    assert len(stops) == 2  # the false alarm records no cause
    resolved = datetime.now(UTC)
    for e in stops:  # resolved just now: from each stop to now
        since = (resolved - datetime.fromisoformat(e["at"])).total_seconds()
        assert since - 60 < e["cause_seconds"] <= since
    months = out["time_to_cause"]
    assert sum(m["stops"] for m in months) == 2
    assert all(len(m["month"]) == 7 and m["median_seconds"] > 0 for m in months)


def test_time_to_cause_is_per_month_on_the_sites_clock() -> None:
    def stop(at: str, seconds: float | None, kind: str = "downtime") -> dict[str, Any]:
        return {"at": datetime.fromisoformat(at), "kind": kind, "cause_seconds": seconds}

    events = [
        stop("2027-05-31T23:30:00+00:00", 600),  # 1 June in Berlin
        stop("2027-06-10T08:00:00+00:00", 1800),
        stop("2027-06-11T08:00:00+00:00", 3600),
        stop("2027-05-10T08:00:00+00:00", 7200),
        stop("2027-05-12T08:00:00+00:00", None),  # no cause recorded
        stop("2027-05-13T08:00:00+00:00", 60, kind="scrap"),  # not a stop
    ]
    assert performance.time_to_cause(events, "Europe/Berlin") == [
        {"month": "2027-05", "stops": 1, "median_seconds": 7200},
        {"month": "2027-06", "stops": 3, "median_seconds": 1800},
    ]
    assert performance.time_to_cause(events, "UTC")[0] == {"month": "2027-05", "stops": 2, "median_seconds": 3900}
    resolved = datetime(2027, 6, 1, tzinfo=UTC)
    assert performance._cause(resolved, resolved - timedelta(hours=1)) == 0  # known before the stop


STREAMS = 12  # machines, each with a downtime stream


def many_streams(api: TestClient, site: str) -> datetime:  # noqa: F811
    """A downtime stream for each of `STREAMS` machines and a sensor, a reading a day for six days: the
    streams' code is DT-HYD on the first two days, DT-ROB after. The time of the first readings."""
    first = datetime.now(UTC).replace(microsecond=0) - timedelta(days=6)
    days = [(first + timedelta(days=d)).isoformat() for d in range(6)]
    streams = {f"mes.m{i:02d}.downtime": f"M-{i:02d}" for i in range(STREAMS)}
    send(
        api,
        site,
        [
            {"signal": tag, "at": at, "value": "DT-HYD" if d < 2 else "DT-ROB"}
            for tag in streams
            for d, at in enumerate(days)
        ]
        + [{"signal": "m00.temp", "at": at, "value": 20.0} for at in days],
    )
    for tag, asset in streams.items():
        body = {"event_kind": "downtime", "asset": asset}
        assert api.patch(f"/sites/{site}/signals/{signal_id(api, site, tag)}", json=body, headers=ENG).is_success
    return first


def most_scans(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    database_url: str,
    monkeypatch: pytest.MonkeyPatch,
    ask: Callable[[], Any],
) -> tuple[Any, int, int]:
    """What `ask` gave, how often its statements read the readings under the planner's worst choice (every
    join a nested loop that keeps nothing), and how often one pass over the site's readings does. The worst
    is asked for, as what the planner expects, and so picks, turns on the plant's size and statistics."""
    seen: list[tuple[str, Any]] = []
    execute = psycopg.Connection.execute

    def spy(self: psycopg.Connection[Any], query: Any, params: Any = None, **kw: Any) -> Any:
        if isinstance(query, str) and "site_samples" in query:
            seen.append((query, params))
        return execute(self, query, params, **kw)

    with monkeypatch.context() as m:
        m.setattr(psycopg.Connection, "execute", spy)
        out = ask()
    assert seen, "the events are read through site_samples"
    scans = []
    with psycopg.connect(database_url) as conn, conn.transaction():
        conn.execute("SET LOCAL ROLE tiles_app")
        conn.execute("SELECT set_config('tiles.site_id', %s, true)", [site])
        for off in ("hashjoin", "mergejoin", "material", "memoize"):
            conn.execute(f"SET LOCAL enable_{off} = off")
        for query, params in [*seen, ("SELECT count(*) FROM site_samples", None)]:
            row = conn.execute("EXPLAIN (ANALYZE, FORMAT JSON) " + query, params).fetchone()
            assert row
            scans.append(scans_of_readings(row[0]))
    return out, max(scans[:-1]), scans[-1]


def test_the_readings_are_read_once_not_once_per_event_stream(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    database_url: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """#683: with a code chosen the planner expected one event stream and read all the site's readings again
    for each: 56 s on the die-casting sample plant's year, where it has 22 (0.3 s read once). Counted from the
    plans, so the machine's speed doesn't matter."""
    many_streams(api, site)
    for codes, each in (([], 6), (["DT-HYD"], 2), (["DT-HYD", "DT-ROB"], 6), (["DT-NONE"], 0)):
        out, scans, once = most_scans(api, site, database_url, monkeypatch, lambda c=codes: report(api, site, codes=c))  # type: ignore[misc]
        assert sum(u["events"] for u in out["unwatched"]) == STREAMS * each
        assert 0 < scans <= 2 * once, f"{scans} reads of the readings' chunks for {codes}; one pass is {once}"


def test_an_event_signal_without_an_asset_has_no_events(api: TestClient, site: str) -> None:  # noqa: F811
    at = plant(api, site)["at"]
    before = report(api, site)
    event_signal(api, site, "mes.line.downtime", [(at[1200], "DT-HYD")], asset=None)
    after = report(api, site)
    assert [after[k] for k in ("totals", "unwatched", "events")] == [
        before[k] for k in ("totals", "unwatched", "events")
    ]


def test_an_event_at_either_end_of_the_period_counts(api: TestClient, site: str, database_url: str) -> None:  # noqa: F811
    """Both ends are in the period; the ROI report, whose periods may touch, asks for a microsecond less."""
    start = datetime.now(UTC).replace(microsecond=0) - timedelta(days=3)
    end, tick = start + timedelta(days=1), timedelta(microseconds=1)
    event_signal(api, site, "mes.dc9.downtime", [(at, "DT-HYD") for at in (start - tick, start, end, end + tick)])
    with psycopg.connect(database_url, row_factory=dict_row) as conn:
        conn.execute("SELECT set_config('tiles.site_id', %s, true)", [site])

        def events(start: datetime, end: datetime) -> Any:
            return performance.report(conn, UUID(site), start, end, timedelta(hours=8), [])["unwatched"]

        assert events(start, end) == [{"asset": "DC-01", "events": 2}]
        assert events(start + tick, end) == events(start, end - tick) == [{"asset": "DC-01", "events": 1}]
        assert events(start + tick, end - tick) == []


def test_planned_work_leaves_scrap_in(api: TestClient, site: str) -> None:  # noqa: F811
    """A planned stop, and a planned code, leave out downtime only."""
    at = plant(api, site)["at"]
    event_signal(api, site, "mes.dc1.rejects", [(at[1360], "PM")], kind="scrap")
    event_signal(api, site, "mes.dc1.stops", [(at[1360], "PM"), (at[1361], "DT-HYD")])

    def listed() -> list[tuple[str, str]]:
        mine = ("mes.dc1.scrap", "mes.dc1.rejects", "mes.dc1.stops")
        return sorted((e["kind"], e["code"]) for e in report(api, site)["events"] if e["signal_tag"] in mine)

    assert listed() == [("downtime", "DT-HYD"), ("downtime", "PM"), ("scrap", "3"), ("scrap", "PM")]
    assert api.put(f"/sites/{site}/planned-codes", json={"codes": ["PM"]}, headers=ENG).is_success
    assert listed() == [("downtime", "DT-HYD"), ("scrap", "3"), ("scrap", "PM")]
    stop = {"asset": "DC-01", "starts_at": at[1360].isoformat(), "ends_at": at[1362].isoformat()}
    assert api.post(f"/sites/{site}/planned-stops", json=stop, headers=ENG).status_code == 201
    assert listed() == [("scrap", "3"), ("scrap", "PM")]


def test_a_yes_or_no_reading_is_an_event_when_it_is_yes(api: TestClient, site: str) -> None:  # noqa: F811
    at = plant(api, site)["at"]
    event_signal(api, site, "mes.dc1.stopped", [(at[1300], True), (at[1301], False)])
    event_signal(api, site, "mes.dc2.stopped", [(at[1300], True), (at[1301], False)], asset="DC-02")
    out = report(api, site, codes=["true"])
    assert [(e["signal_tag"], e["code"]) for e in out["events"]] == [("mes.dc1.stopped", "true")]
    assert out["unwatched"] == [{"asset": "DC-02", "events": 1}]
    assert report(api, site, codes=["false"])["events"] == []


def test_events_at_the_same_moment_are_listed_in_one_order(api: TestClient, site: str) -> None:  # noqa: F811
    """However the database reads them: the list stops at 200, so its order decides what is in it."""
    at = plant(api, site)["at"]
    tags = [f"mes.dc1.s{i}" for i in range(9)]
    for tag in reversed(tags):
        event_signal(api, site, tag, [(at[1300], "DT-HYD")])
    assert [e["signal_tag"] for e in report(api, site)["events"] if e["signal_tag"] in tags] == tags
