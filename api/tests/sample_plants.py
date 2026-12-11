"""What the sample plants' tests share: an oracle copilot that calls each question's plan and
states its facts as the tools put them, and loading what a question set needs into a site."""

import csv
import io
import json
import re
from collections.abc import Iterable, Iterator
from datetime import date, datetime, time, timedelta
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from tiles_api import evaluation, grounding
from tiles_api.assistant import Turn
from tiles_api.evaluation import Case
from tiles_api.sample_plant import common
from tiles_api.sample_plant.load import Loader, event_readings

NUMBER = re.compile(r"\d+(?:\.\d+)?(?:[eE][-+]?\d+)?")


def episodes_stay_in_ground_truth(data: Path) -> None:
    """A plant's hidden degradation episodes are named only under its ground-truth/: no file it hands
    over (the CMMS export included) carries an episode's id, and ground-truth/episodes.csv links
    each episode to the work order that dealt with it, if any."""
    with (data / "ground-truth" / "episodes.csv").open(encoding="utf-8", newline="") as f:
        episodes = list(csv.DictReader(f))
    with (data / "cmms" / "work-orders.csv").open(encoding="utf-8", newline="") as f:
        orders = {o["work_order"]: o for o in csv.DictReader(f)}
    assert "episode" not in next(iter(orders.values())), "the CMMS export names the simulator's episodes"
    linked = [e for e in episodes if e["work_order"]]
    assert linked, "no episode is linked to a work order"
    assert len({e["work_order"] for e in linked}) == len(linked), "a work order is linked to two episodes"
    for e in linked:
        assert orders[e["work_order"]]["asset"] == e["asset"], e["episode"]
    ids = re.compile("|".join(re.escape(e["episode"]) for e in episodes))
    handed_over = [
        p
        for p in data.rglob("*")
        if p.is_file() and p.parts[len(data.parts)] not in ("ground-truth", "generated") and p.suffix != ".gz"
    ]
    leaks = [str(p.relative_to(data)) for p in handed_over if ids.search(p.read_text(encoding="utf-8"))]
    assert leaks == [], f"episode ids outside ground-truth/: {leaks}"


MONTHS = [datetime(2000, m, 1).strftime("%B") for m in range(1, 13)]  # as the generators write them
DATE = re.compile(rf"\b(\d{{2}}) ({'|'.join(MONTHS)})(?: (\d{{4}}))?\b")
STOPPED = re.compile(
    r"\*\*What happened:\*\* (\S+) stopped at (\d\d:\d\d) on \w+ (\d{2} \w+ \d{4}) \(([A-Z-]+): [^)]*\)\.\n"
    r'The MES logged: "([^"]*)"\. (?:The cell was|It was) down ([\d.]+) hours'
)
SHOWED = re.compile(r"\*\*What the data showed:\*\* (.*)")
LEVEL = r"\d+(?:\.\d+)?"
CROSSED = re.compile(
    r"^`[\w.]+`'s daily mean (?:"
    rf"had not gone (?P<not>above|below) (?P<nlevel>{LEVEL})[^.]*? before the stop"
    rf"|went (?P<went>above|below) (?P<wlevel>{LEVEL})[^.]*?"
    r"(?: on (?P<since>\d{2} \w+), \d+ days before the stop, and stayed there| the day before the stop)"
    rf"|was (?P<all>above|below) (?P<alevel>{LEVEL})[^.]*? on every full day of the \d+ before the stop"
    r")\. "
)
VALUES = re.compile(
    r"averaged (?:(?P<week>[\d.]+) a week before and )?(?P<last>[\d.]+)"
    r" (?:the day before|on (?P<day>\d{2} \w+), its last full day of readings)\.$"
)
DAY = timedelta(days=1)
RENAMED = {
    "HYD": "DT-HYD",
    "LYO": "DT-LYO",
    "SCRB": "DT-EXH",
    "SLOT": "DT-DIE",
}  # codes an MES update renamed (the READMEs' known gaps)
Day = tuple[date, float, float]


def lessons_state_only_the_data(data: Path, stats: common.Stats) -> None:
    """Each lessons-learned report states only what the plant's own files show: the stop as the MES
    logged it (machine, minute, comment, and its hours with its "(continued)" rows), and the
    run-up as an engineer works it out from the historian export (`stats` holds the export's daily
    statistics, made from the very readings written to it) and the shift calendar. Every date and
    number in "What the data showed" is worked out again here, independently of the generator, so a
    date taken from the ground truth (an episode's onset, say) or a number from the simulator fails;
    the level it is read against must be one the report's own actions state."""
    with (data / "mes" / "stops.csv").open(encoding="utf-8", newline="") as f:
        stops = [r for r in csv.DictReader(f) if r["planned"] == "no"]
    worked: dict[str, float] = {}  # the hours worked each plant day, by the shift calendar
    with (data / "calendar" / "shifts.csv").open(encoding="utf-8", newline="") as f:
        for r in csv.DictReader(f):
            a, b = datetime.fromisoformat(r["start"]).astimezone(stats.zone), datetime.fromisoformat(r["end"])
            while a < b:
                cut = min(b, datetime.combine(a.date() + DAY, time(), stats.zone))
                key = a.date().isoformat()
                worked[key] = worked.get(key, 0.0) + (cut.timestamp() - a.timestamp()) / 3600
                a = cut.astimezone(stats.zone)
    with (data / "ground-truth" / "episodes.csv").open(encoding="utf-8", newline="") as f:
        onsets = {r["onset"][:10] for r in csv.DictReader(f)}
    reports = sorted((data / "documents").glob("LL-*.md"))
    assert reports, "no lessons-learned reports"
    for path in reports:
        name, text = path.name, path.read_text(encoding="utf-8")
        assert "started around" not in text, name
        m = STOPPED.search(text)
        assert m, f"{name}: no stop as the MES logged it"
        asset, hhmm, day, code, comment, hours = m.groups()
        at = datetime.strptime(f"{day} {hhmm}", "%d %B %Y %H:%M").strftime("%Y-%m-%d %H:%M")
        rows = [
            r
            for r in stops
            if (r["asset"], r["comment"]) == (asset, comment)
            and datetime.fromisoformat(r["start"]).strftime("%Y-%m-%d %H:%M") == at
        ]
        assert rows, f"{name}: the MES has no stop of {asset} at {at} with that comment"
        # The report names the code as the MES names it now; before an MES update the export has its
        # old name (each plant's README lists it among the known gaps).
        assert RENAMED.get(rows[0]["code"], rows[0]["code"]) == code, f"{name}: {code}, the MES {rows[0]['code']}"
        stop = datetime.fromisoformat(rows[0]["start"])
        spans = {  # the stop and its "(continued)" rows; a row logged twice counts once
            (r["start"], r["end"])
            for r in stops
            if r["asset"] == asset
            and (
                r["start"] == rows[0]["start"] if r["comment"] == comment else r["comment"] == f"{comment} (continued)"
            )
            and stop <= datetime.fromisoformat(r["start"]) < stop + 14 * DAY
        }
        if all(end for _, end in spans):  # a row exported without its end can't be added up
            down = sum(datetime.fromisoformat(b).timestamp() - datetime.fromisoformat(a).timestamp() for a, b in spans)
            assert f"{down / 3600:.1f}" == hours, f"{name}: down {hours} h, the MES's rows {down / 3600:.1f} h"
        showed = SHOWED.search(text)
        assert showed, f"{name}: no account of the data"
        sentence = showed.group(1)
        tag = sentence.split("`")[1]
        days = _full_days(stats, worked, tag, stop)
        stated: set[str] = set()  # the dates the account may name, as worked out here from the files
        if sentence.startswith(f"`{tag}` was not logged"):
            assert not days, f"{name}: {tag} was logged on full days before the stop"
        else:
            assert days, f"{name}: {tag} has no full day before the stop"
            v = VALUES.search(sentence)
            assert v, f"{name}: {sentence}"
            assert bool(v["day"]) == ((stop.date() - days[0][0]).days > 1), f"{name}: last full day {days[0][0]}"
            if v["day"]:
                assert _on_or_before(v["day"], stop) == days[0][0].isoformat(), f"{name}: last full day {days[0][0]}"
                stated.add(days[0][0].isoformat())
            assert v["last"] == _as_written(days[0][1] / days[0][2], v["last"]), f"{name}: the last day's mean"
            week = [x for x in days[1:] if 5 <= (stop.date() - x[0]).days <= 9]
            assert bool(week) == bool(v["week"]), f"{name}: the week before"
            if week:
                mean = sum(x[1] for x in week) / sum(x[2] for x in week)
                assert v["week"] == _as_written(mean, v["week"]), f"{name}: the week before's mean"
            c = CROSSED.search(sentence)
            if c is None:
                assert sentence.startswith(f"`{tag}`'s daily mean averaged"), f"{name}: {sentence}"
            else:
                side = c["not"] or c["went"] or c["all"]
                written = c["nlevel"] or c["wlevel"] or c["alevel"]
                actions = text.split("**Actions:**", 1)[1]
                assert re.search(rf"(?<![\d.]){re.escape(written)}(?![\d.])", actions), f"{name}: a level not acted on"
                level = float(written)
                past = [x[1] / x[2] > level if side == "above" else x[1] / x[2] < level for x in days]
                run = next((i for i, p in enumerate(past) if not p), len(past))
                if c["not"]:
                    assert run == 0, f"{name}: {tag} was {side} {level} on its last full day"
                elif c["all"]:
                    assert run == len(days), f"{name}: {tag} wasn't {side} {level} every full day"
                else:
                    assert 0 < run < len(days), f"{name}: {tag} has been {side} {level} for {run} full days"
                    first = days[run - 1][0]
                    if c["since"]:
                        assert _on_or_before(c["since"], stop) == first.isoformat(), f"{name}: crossed on {first}"
                        stated.add(first.isoformat())
                    else:
                        assert (stop.date() - first).days == 1, f"{name}: crossed on {first}"
        named = {
            f"{y}-{MONTHS.index(mo) + 1:02d}-{d}" if y else _on_or_before(f"{d} {mo}", stop)
            for d, mo, y in DATE.findall(text)
        }
        allowed = stated | {stop.date().isoformat()}
        assert not (named & onsets) - allowed, f"{name}: an episode's onset, which the files don't show"
        assert named <= allowed, f"{name}: dates the files don't support: {sorted(named - allowed)}"


def _full_days(stats: common.Stats, worked: dict[str, float], tag: str, stop: datetime) -> list[Day]:
    """The tag's full days in the 60 before the stop's day, the latest first: worked 12 hours or
    more by the calendar, with at least half the tag's usual (median) count of readings."""
    logged = []
    for k in range(1, 61):
        d = stop.date() - k * DAY
        s = stats.days.get((tag, d.isoformat()))
        if s and worked.get(d.isoformat(), 0.0) >= 12:
            logged.append((d, s[2], s[3]))
    if not logged:
        return []
    usual = sorted(x[2] for x in logged)[len(logged) // 2]
    return [x for x in logged if x[2] >= usual / 2]


def _on_or_before(day: str, stop: datetime) -> str:
    """A date written "DD Month" in a report about a stop: the latest such day on or before the stop's."""
    d, month = day.split()
    m = MONTHS.index(month) + 1
    return f"{stop.year if (m, int(d)) <= (stop.month, stop.day) else stop.year - 1}-{m:02d}-{int(d):02d}"


def _as_written(value: float, written: str) -> str:
    """A value with as many decimals as the report wrote."""
    return f"{value:.{len(written.split('.')[1]) if '.' in written else 0}f}"


def given(fact: str, results: str, numbers: list[str]) -> bool:
    """Whether the tools gave a fact: its words, or a number that rounds to it, as the grounding
    check reads one (83.4999 for 83.5)."""
    if fact.lower() in results.lower():
        return True
    plain = fact.replace(",", "")
    if not re.fullmatch(r"\d+(?:\.\d+)?", plain):
        return False
    places = len(plain.split(".")[1]) if "." in plain else 0
    return any(common.number(float(n), places) == common.number(float(plain), places) for n in numbers)


class Oracle:
    """Calls each question's plan, then states its facts as the tools put them, citing them: a fact
    the tools didn't give is left out, so its question fails."""

    def __init__(self, cases: list[Case], plans: dict[str, list[tuple[str, dict[str, Any]]]]) -> None:
        self.by_question = {c.question: c for c in cases}
        self.plans = plans

    def stream(self, *, system: str, messages: list[dict[str, Any]], tools: list[dict[str, Any]]) -> Iterator[Turn]:
        case = self.by_question[grounding.text_of(messages[0])]
        plan = self.plans.get(case.id, [])
        if len(messages) == 1 and plan:
            yield Turn(
                [
                    {"type": "tool_use", "id": f"t{n}", "name": name, "input": args}
                    for n, (name, args) in enumerate(plan)
                ],
                "tool_use",
            )
            return
        if not plan:
            yield Turn([{"type": "text", "text": f"{grounding.DECLINE}."}], "end_turn")
            return
        results = " ".join(str(b.get("content")) for b in messages[-1]["content"] if b.get("type") == "tool_result")
        numbers = NUMBER.findall(results)
        said = []
        for fact in case.facts:
            options = fact if isinstance(fact, tuple) else (fact,)
            said += [o for o in options if given(o, results, numbers)][:1]
        yield Turn([{"type": "text", "text": "From the site's data: " + ", ".join(said) + " [1]."}], "end_turn")


def windows(rows: Iterable[dict[str, str]]) -> dict[str, list[tuple[float, float]]]:
    out: dict[str, list[tuple[float, float]]] = {}
    for r in rows:
        for item in filter(None, (x.strip() for x in r["data"].split(";"))):
            tag, span = item.split("@")
            a, b = span.split("/")
            out.setdefault(tag, []).append(
                (datetime.fromisoformat(a).timestamp(), datetime.fromisoformat(b).timestamp())
            )
    return out


def answer_all(
    api: TestClient,
    site: str,
    who: dict[str, str],
    database_url: str,
    out: Path,
    capture: common.Capture,
    tables: dict[str, str],
) -> evaluation.Summary:
    """Loads into the site what the plant's question set reads (the plant model, the readings its
    plans name, the month's MES events, the catalogue, documents, planned stops and the month's batch
    tables, `tables` naming each by its capture key), checks a second load adds nothing, and asks every
    question of the oracle."""
    text = (out / "copilot" / "questions.csv").read_text()
    rows = list(csv.DictReader(io.StringIO(text)))
    plans = {r["id"]: [(name, args) for name, args in json.loads(r["plan"])] for r in rows if r["plan"]}
    loader = Loader(api, site, who)
    loader.ontology(out)
    readings = []
    for tag, spans in windows(rows).items():
        times, values = capture.readings[tag]
        for t, v in zip(times, values, strict=True):
            if any(a - 3600 <= t < b + 3600 for a, b in spans):
                readings.append((tag, common.iso(t), v))
    loader.readings("questions' readings", readings)
    month = [r for r in event_readings(out) if capture.start <= datetime.fromisoformat(r[1]).timestamp() < capture.end]
    loader.readings("the month's MES events", month)
    loader.catalogue(out)
    assert loader.documents(out) > 0 and loader.planned(out) > 0
    assert (loader.documents(out), loader.planned(out)) == (0, 0)  # loaded again: nothing twice
    for key, name in tables.items():
        loader.dataset(name, "", capture.quality[key])
    cases = evaluation.read_csv(text)
    return evaluation.run(
        Oracle(cases, plans), None, database_url, cases, on=evaluation.OnSite(site, who["X-Tiles-User"])
    )
