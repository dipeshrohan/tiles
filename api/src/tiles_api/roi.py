"""The ROI report (T6.01): the pilot period against the baseline period, from the events and
warnings Tiles holds, every number recomputable from the data it names.

Events are the readings Warning performance counts (performance.py): readings of 0 or false aren't
events, and a stop is one reading stamped at its start. Rates are per day, or per 1,000 parts when
both periods' production volumes are given. "Avoided" is the baseline's rate applied to the pilot
period, less what the pilot period had. Tiles keeps no end times, so downtime hours come from the
mean stop length the plant's own export gives (`hours_per_stop`, with its source); costs are the
plant's figures. Warning time and false alarms come from Warning performance over each period; a
baseline before any detector judged it has none ("not measured").

The digest is a SHA-256 of the report's inputs and every event it counted, so a second run on the
same data gives the same digest, and a changed reading changes it.
"""

import hashlib
import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from tiles_api import performance
from tiles_api.store import Conn

KINDS = ("downtime", "scrap")


class TooMany(ValueError):
    """More events in a period than a report reads at once."""


def _events(conn: Conn, site_id: uuid.UUID, start: datetime, end: datetime, codes: list[str]) -> list[dict[str, Any]]:
    """The downtime and scrap events from `start` to `end`, as Warning performance reads them (only
    `codes` of downtime when given; scrap is never filtered by them)."""
    rows = conn.execute(
        """
        -- The event signals' readings first, read once, as in performance.report (#683).
        WITH readings AS MATERIALIZED (
            SELECT s.signal_id, s.at, coalesce(s.value_text, s.value::text, s.value_bool::text) AS code
            FROM site_samples s
            WHERE s.signal_id = ANY(ARRAY(SELECT e.id FROM signals e WHERE e.site_id = %(site)s
                                            AND e.event_kind = ANY(%(kinds)s::text[]) AND e.asset IS NOT NULL))
              AND s.at >= %(start)s AND s.at < %(end)s
              AND coalesce(s.value <> 0, s.value_bool, s.value_text <> '')
        )
        SELECT r.at, g.asset, g.event_kind AS kind, r.code
        FROM readings r JOIN signals g ON g.id = r.signal_id
        WHERE (g.event_kind <> 'downtime' OR cardinality(%(codes)s::text[]) = 0 OR r.code = ANY(%(codes)s::text[]))
          AND NOT (g.event_kind = 'downtime' AND tiles_planned(g.site_id, g.asset, r.at, r.code))
        ORDER BY r.at, g.asset, g.event_kind, r.code LIMIT %(limit)s
        """,
        {
            "site": site_id,
            "kinds": list(KINDS),
            "start": start,
            "end": end,
            "codes": codes,
            "limit": performance.MAX_EVENTS + 1,
        },
    ).fetchall()
    if len(rows) > performance.MAX_EVENTS:
        raise TooMany(f"More than {performance.MAX_EVENTS} events in a period: choose a shorter one")
    return [dict(r) for r in rows]


def _scored(
    conn: Conn, site_id: uuid.UUID, start: datetime, end: datetime, horizon: timedelta, codes: list[str]
) -> tuple[dict[str, Any], dict[str, int]]:
    """Warning performance's totals for the period's stops. Its end is inclusive; a microsecond (the
    database's resolution) earlier makes it exclusive, as here, so a stop at the boundary counts once."""
    try:
        report = performance.report(
            conn, site_id, start, end - timedelta(microseconds=1), horizon, codes, event_kinds=["downtime"]
        )
    except ValueError as e:
        raise TooMany(str(e)) from e
    return dict(report["totals"]), dict(report["caught_by"])


def _planned(conn: Conn, site_id: uuid.UUID, start: datetime, end: datetime) -> dict[str, Any]:
    """The planned downtime left out (T7.03): the site's planned codes and the planned stops that
    overlap `start`…`end`, so the digest changes when they do."""
    codes = conn.execute("SELECT code FROM planned_codes WHERE site_id = %s ORDER BY code", [site_id]).fetchall()
    stops = conn.execute(
        "SELECT asset, starts_at, ends_at FROM planned_stops"
        " WHERE site_id = %s AND starts_at < %s AND ends_at > %s ORDER BY starts_at, asset NULLS FIRST, ends_at",
        [site_id, end, start],
    ).fetchall()
    return {
        "planned_codes": [r["code"] for r in codes],
        "planned_stops": [
            {"asset": r["asset"], "start": _iso(r["starts_at"]), "end": _iso(r["ends_at"])} for r in stops
        ],
    }


def _iso(at: datetime) -> str:
    return at.astimezone(UTC).isoformat()


def _rate(count: int, days: float, parts: float | None) -> float | None:
    if parts is not None:
        return count / parts * 1000 if parts > 0 else None
    return count / days if days > 0 else None


def _warnings(totals: dict[str, Any]) -> dict[str, Any]:
    spread = totals["warning_seconds"]
    return {
        "warnings": totals["warnings"],
        "events": totals["events"],
        "caught": totals["caught"],
        "recall": totals["recall"],
        "precision": totals["precision"],
        "false_per_day": totals["false_per_day"],
        "median_warning_seconds": spread["median"] if spread else None,
    }


def _utc(period: tuple[datetime, datetime]) -> tuple[datetime, datetime]:
    return period[0].astimezone(UTC), period[1].astimezone(UTC)


def report(
    conn: Conn,
    site_id: uuid.UUID,
    baseline: tuple[datetime, datetime],
    pilot: tuple[datetime, datetime],
    horizon: timedelta,
    codes: list[str],
    inputs: dict[str, Any],
) -> dict[str, Any]:
    """The pilot against the baseline. `inputs`: `hours_per_stop` and `hours_source`,
    `cost_per_hour`, `cost_per_scrap` and `currency`, `baseline_parts` and `pilot_parts` (each may
    be None)."""
    # In UTC, so the Markdown says the times it shows and one moment gives one digest.
    periods = {"baseline": _utc(baseline), "pilot": _utc(pilot)}
    baseline, pilot = periods["baseline"], periods["pilot"]
    if baseline[1] > pilot[0] or any(end <= start for start, end in periods.values()):
        raise ValueError("Each period must end after it starts, and the baseline before the pilot")
    by_unit = inputs.get("baseline_parts") is not None and inputs.get("pilot_parts") is not None
    out: dict[str, Any] = {
        "periods": {},
        "inputs": inputs
        | {"codes": codes, "horizon_seconds": horizon.total_seconds()}
        | _planned(conn, site_id, baseline[0], pilot[1]),
    }
    counted: dict[str, list[dict[str, Any]]] = {}
    caught: dict[str, dict[str, int]] = {}
    for name, (start, end) in periods.items():
        totals, caught[name] = _scored(conn, site_id, start, end, horizon, codes)
        events = _events(conn, site_id, start, end, codes)
        counted[name] = events
        days = (end - start).total_seconds() / 86400
        parts = inputs.get(f"{name}_parts") if by_unit else None
        counts = {k: sum(1 for e in events if e["kind"] == k) for k in KINDS}
        assets = sorted({e["asset"] for e in events})
        out["periods"][name] = {
            "start": start,
            "end": end,
            "days": days,
            "parts": parts,
            "counts": counts,
            "rates": {k: _rate(n, days, parts) for k, n in counts.items()},
            "by_asset": [
                {"asset": a} | {k: sum(1 for e in events if e["asset"] == a and e["kind"] == k) for k in KINDS}
                for a in assets
            ],
            "warnings": _warnings(totals),
        }
    b, p = out["periods"]["baseline"], out["periods"]["pilot"]
    scale = (p["parts"] / 1000) if by_unit else p["days"]  # the pilot period in the rates' unit
    avoided: dict[str, float | None] = {}
    for k in KINDS:
        rate = b["rates"][k]
        avoided[k] = None if rate is None else rate * scale - p["counts"][k]
    hours = inputs.get("hours_per_stop")
    stops = avoided["downtime"]
    out["avoided"] = {
        "stops": stops,
        "downtime_hours": None if stops is None or hours is None else stops * hours,
        "scrap": avoided["scrap"],
    }
    money = []
    if out["avoided"]["downtime_hours"] is not None and inputs.get("cost_per_hour") is not None:
        money.append(out["avoided"]["downtime_hours"] * inputs["cost_per_hour"])
    if avoided["scrap"] is not None and inputs.get("cost_per_scrap") is not None:
        money.append(avoided["scrap"] * inputs["cost_per_scrap"])
    out["avoided"]["cost"] = sum(money) if money else None
    out["by_machine"] = _by_machine(b, p, scale, by_unit, inputs)
    out["by_model"] = _by_model(caught["pilot"], out["avoided"], inputs)
    out["digest"] = digest(out["inputs"], periods, counted, caught)
    out["markdown"] = markdown(out)
    return out


def _avoided_of(stops: float | None, scrap: float | None, inputs: dict[str, Any]) -> dict[str, float | None]:
    """Stops and scrap avoided, made into hours and cost as the totals are."""
    hours = inputs.get("hours_per_stop")
    downtime_hours = None if stops is None or hours is None else stops * hours
    money = []
    if downtime_hours is not None and inputs.get("cost_per_hour") is not None:
        money.append(downtime_hours * inputs["cost_per_hour"])
    if scrap is not None and inputs.get("cost_per_scrap") is not None:
        money.append(scrap * inputs["cost_per_scrap"])
    return {"stops": stops, "downtime_hours": downtime_hours, "scrap": scrap, "cost": sum(money) if money else None}


def _by_machine(
    b: dict[str, Any], p: dict[str, Any], scale: float, by_unit: bool, inputs: dict[str, Any]
) -> list[dict[str, Any]]:
    """Per asset (T12.01): its baseline rate over the pilot period, less its pilot count, as the
    totals are made (per day, or per 1,000 of the site's parts); the rows add up to the totals."""
    assets = sorted({x["asset"] for x in b["by_asset"]} | {x["asset"] for x in p["by_asset"]})
    out = []
    for asset in assets:
        before = next((x for x in b["by_asset"] if x["asset"] == asset), {k: 0 for k in KINDS})
        after = next((x for x in p["by_asset"] if x["asset"] == asset), {k: 0 for k in KINDS})
        avoided: dict[str, float | None] = {}
        for k in KINDS:
            rate = _rate(before[k], b["days"], b["parts"] if by_unit else None)
            avoided[k] = None if rate is None else rate * scale - after[k]
        out.append(
            {"asset": asset, "baseline": {k: before[k] for k in KINDS}, "pilot": {k: after[k] for k in KINDS}}
            | {"avoided": _avoided_of(avoided["downtime"], avoided["scrap"], inputs)}
        )
    return out


def _by_model(caught: dict[str, int], avoided: dict[str, Any], inputs: dict[str, Any]) -> list[dict[str, Any]]:
    """Per detector (T12.01): the pilot's stops it warned of first, and its share of the avoided
    stops, downtime hours and their cost in proportion to them, as the stops warned of are the
    ones a warning could have prevented. The shares add up to the totals for stops and hours;
    scrap avoided isn't shared, as no warning here is of scrap."""
    warned = sum(caught.values())
    rows: list[dict[str, Any]] = []
    for name, n in sorted(caught.items(), key=lambda kv: (-kv[1], kv[0])):
        share = n / warned
        stops = None if avoided["stops"] is None else avoided["stops"] * share
        hours = None if avoided["downtime_hours"] is None else avoided["downtime_hours"] * share
        cost = None if hours is None or inputs.get("cost_per_hour") is None else hours * inputs["cost_per_hour"]
        rows.append(
            {"detector": name, "stops_warned": n, "share": share, "stops": stops, "downtime_hours": hours, "cost": cost}
        )
    return rows


def digest(
    inputs: dict[str, Any],
    periods: dict[str, tuple[datetime, datetime]],
    counted: dict[str, Any],
    caught: dict[str, dict[str, int]] | None = None,
) -> str:
    """SHA-256 of the inputs, the periods, every counted event and (v2) the stops each detector
    warned of first, in a fixed order."""
    body = {
        "caught": caught or {},
        "inputs": inputs,
        "periods": {k: [s.isoformat(), e.isoformat()] for k, (s, e) in periods.items()},
        "events": {k: [[e["at"].isoformat(), e["asset"], e["kind"], e["code"]] for e in v] for k, v in counted.items()},
    }
    return hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def _n(v: float | None, digits: int = 1) -> str:
    if v is None:
        return "not measured"
    return f"{v:z,.{digits}f}" if v != int(v) or digits == 0 else f"{int(v):,}"  # z: never "-0.0"


def _entered(v: float) -> str:
    """A number someone entered, whole: 18.5, 1,250, 0.004. What is made from it can be made again."""
    return f"{v:,}".removesuffix(".0")


def _change(v: float) -> str:
    """A change in percent with its sign, and none when it rounds to zero."""
    return "0%" if abs(v) * 100 <= 0.5 else f"{v * 100:+.0f}%"


def _pct(v: float | None) -> str:
    return "not measured" if v is None else f"{v * 100:.0f}%"


def _minutes(seconds: float | None) -> str:
    return "not measured" if seconds is None else f"{seconds / 60:.0f} min"


def _cell(text: str) -> str:
    """Text in a Markdown table's cell: its pipes escaped, on one line."""
    return " ".join(text.split()).replace("|", "\\|")


def markdown(r: dict[str, Any]) -> str:
    """The report as Markdown, in English (a document for the partner, kept as it was made)."""
    b, p, i, a = r["periods"]["baseline"], r["periods"]["pilot"], r["inputs"], r["avoided"]
    unit = "per 1,000 parts" if b["parts"] is not None else "per day"
    cur = i.get("currency") or ""

    def period(x: dict[str, Any]) -> str:
        parts = f", {_n(x['parts'], 0)} parts" if x["parts"] is not None else ""
        return f"{x['start']:%Y-%m-%d %H:%M} to {x['end']:%Y-%m-%d %H:%M} UTC ({x['days']:.1f} days{parts})"

    def money(v: float | None) -> str:
        return "not measured" if v is None else f"{v:z,.0f} {cur}".strip()

    def each(v: float) -> str:
        return f"{_entered(v)} {cur}".strip()

    method = []
    if i.get("hours_per_stop") is not None:
        source = f" ({' '.join(str(i['hours_source']).split())})" if i.get("hours_source") else ""
        method.append(f"- Downtime hours: avoided stops x {_entered(i['hours_per_stop'])} h per stop{source}.")
    costs = [
        f"downtime hours x {each(i['cost_per_hour'])} per hour" if i.get("cost_per_hour") is not None else "",
        f"scrap events x {each(i['cost_per_scrap'])} each" if i.get("cost_per_scrap") is not None else "",
    ]
    if any(costs):
        method.append(f"- Cost: {', plus '.join(c for c in costs if c)}.")

    lines = [
        "# ROI report",
        "",
        f"- Baseline: {period(b)}",
        f"- Pilot: {period(p)}",
        f"- Downtime codes counted: {', '.join(i['codes']) or 'all'}",
        f"- A warning counts when it starts up to {i['horizon_seconds'] / 3600:g} h before an event",
        f"- Planned downtime left out: codes {', '.join(i.get('planned_codes', [])) or 'none'};"
        f" {len(i.get('planned_stops', []))} planned stops in the periods",
        "",
        "## Results",
        "",
        "| Measure | Baseline | Pilot | Change |",
        "| --- | --- | --- | --- |",
    ]
    for k, label in (("downtime", "Unplanned stops"), ("scrap", "Scrap events")):
        before, after = b["rates"][k], p["rates"][k]
        change = "not measured" if before in (None, 0) or after is None else _change((after - before) / before)
        lines.append(f"| {label} {unit} | {_n(before, 2)} | {_n(after, 2)} | {change} |")
    for k, label, f in (
        ("recall", "Stops warned of", _pct),
        ("precision", "Warnings followed by a stop", _pct),
        ("false_per_day", "False warnings per day", lambda v: _n(v, 2)),
        ("median_warning_seconds", "Median warning time", _minutes),
    ):
        lines.append(f"| {label} | {f(b['warnings'][k])} | {f(p['warnings'][k])} | |")
    lines += [
        "",
        "## Avoided in the pilot period",
        "",
        "| | Avoided |",
        "| --- | --- |",
        f"| Unplanned stops | {_n(a['stops'])} |",
        f"| Downtime hours | {_n(a['downtime_hours'])} |",
        f"| Scrap events | {_n(a['scrap'])} |",
        f"| Cost | {money(a['cost'])} |",
        "",
        "## How each number is made",
        "",
        "- Events are the readings on event signals (Warning performance) with an asset, from the start "
        "of each period up to (not including) its end; a reading of 0 or false is not an event.",
        f"- Rates are events {unit}. Avoided is the baseline's rate over the pilot period, less the pilot's count.",
        *method,
        "- Warning figures are Warning performance's for the unplanned stops in each period; a period no "
        "detector judged has none.",
        "",
        "Counted events:",
        "",
        "| Asset | Baseline stops | Baseline scrap | Pilot stops | Pilot scrap |",
        "| --- | --- | --- | --- | --- |",
    ]
    assets = sorted({x["asset"] for x in b["by_asset"]} | {x["asset"] for x in p["by_asset"]})
    for asset in assets:
        cells = []
        for x in (b, p):
            row = next((y for y in x["by_asset"] if y["asset"] == asset), {"downtime": 0, "scrap": 0})
            cells += [str(row["downtime"]), str(row["scrap"])]
        lines.append(f"| {_cell(asset)} | {' | '.join(cells)} |")
    lines += [
        "",
        "## By machine",
        "",
        "Each machine's baseline rate over the pilot period, less its pilot count, as the totals are "
        "made; the rows add up to the totals.",
        "",
        "| Asset | Stops avoided | Downtime hours | Scrap avoided | Cost |",
        "| --- | --- | --- | --- | --- |",
    ]
    for m in r["by_machine"]:
        x = m["avoided"]
        lines.append(
            f"| {_cell(m['asset'])} | {_n(x['stops'])} | {_n(x['downtime_hours'])} | {_n(x['scrap'])} "
            f"| {money(x['cost'])} |"
        )
    lines += [
        "",
        "## By model",
        "",
        "Each detector's share of the avoided stops, downtime hours and their cost, in proportion to "
        "the pilot's stops its warning came first for. Scrap avoided isn't shared out.",
        "",
    ]
    if r["by_model"]:
        lines += ["| Detector | Stops warned of | Share | Stops avoided | Downtime hours | Cost |"]
        lines += ["| --- | --- | --- | --- | --- | --- |"]
        for d in r["by_model"]:
            lines.append(
                f"| {_cell(d['detector'])} | {d['stops_warned']} | {_pct(d['share'])} | {_n(d['stops'])} "
                f"| {_n(d['downtime_hours'])} | {money(d['cost'])} |"
            )
    else:
        lines.append("No detector warned of a stop in the pilot period.")
    lines += [
        "",
        "Digest (SHA-256 of the inputs, every counted event and the stops each detector warned of first): "
        f"`{r['digest']}`",
        "",
    ]
    return "\n".join(lines)
