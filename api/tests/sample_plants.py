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
MONTH = "|".join(MONTHS)
TH = r"(?:st|nd|rd|th)?"
# A date written any way a report might: 04 October, 4th October 2025, October 4, October 4th, 2025, 2025-10-04.
DATES = re.compile(
    rf"\b(?P<d1>\d{{1,2}}){TH} (?P<m1>{MONTH})(?:,? (?P<y1>\d{{4}}))?\b"
    rf"|\b(?P<m2>{MONTH}) (?P<d2>\d{{1,2}}){TH}\b(?:,? (?P<y2>\d{{4}}))?"
    r"|\b(?P<y3>\d{4})-(?P<m3>\d{2})-(?P<d3>\d{2})\b"
)
# Time counted back from the stop ("about two weeks before", "10 days earlier", "the previous week"):
# allowed only in the account of the data, where it is checked.
RELATIVE = re.compile(
    r"\b(?:days?|weeks?|fortnights?|months?|shifts?)\b[^.\n]{0,30}?\b(?:before|earlier|ago|prior|back)\b"
    r"|\b(?:previous|prior|preceding) (?:days?|weeks?|months?)\b",
    re.IGNORECASE,
)
# A whole report, as the generator writes it (die casting's breaks its cost line; biologics' may add the
# batch lost with the stop): every part of it is checked against the files or the fixed texts below.
REPORT = re.compile(
    r"# Lessons learned: (?P<component>[^\n]+) on (?P<asset>[A-Z0-9-]+), (?P<date>\d{2} [A-Z][a-z]+ \d{4})\n\n"
    r"\*\*What happened:\*\* (?P=asset) stopped at (?P<hhmm>\d\d:\d\d) on (?P<weekday>[A-Z][a-z]+) (?P=date)"
    r" \((?P<code>[A-Z-]+): (?P<what>[^\n]+)\)\.\n"
    r'The MES logged: "(?P<comment>[^"\n]*)"\. (?:The cell was|It was) down (?P<hours>\d+\.\d) hours,'
    r" about (?P<cost>\d{1,3}(?:,\d{3})*) (?P<currency>EUR|GBP)"
    r"(?:\nof lost contribution\.| of lost contribution\.|\.(?: Batch (?P<batch>B\d+) was lost with it\.)?)\n\n"
    r"\*\*What the data showed:\*\* (?P<account>[^\n]+)\n\n"
    r"\*\*Root cause:\*\* (?P<root>[^\n]+)\n\n"
    r"\*\*Actions:\*\* (?P<actions>[^\n]+)\n"
)
FIGURE = r"\d+(?:\.\d+)?"
# The whole account of the data, word for word: anything else in it (a date, a time counted back, a
# number) fails, and everything it may say is checked against the files.
ACCOUNT = re.compile(
    r"`(?P<tag>[\w.]+)`(?:"
    r" was not logged on a full day in the 60 days before the stop\."
    r"|'s daily mean (?:"
    rf"(?P<how>had not gone|went|was) (?P<side>above|below) (?P<level>{FIGURE}(?: [^\s.,]+)?)"
    r"(?P<when> before the stop| the day before the stop| on every full day of the 60 before the stop"
    r"| on (?P<since>\d{2} \w+), (?P<ago>\d+) days before the stop, and stayed there)\. It averaged"
    r"|averaged)"
    rf" (?:(?P<week>{FIGURE}) a week before and )?(?P<last>{FIGURE})"
    r" (?:the day before|on (?P<day>\d{2} \w+), its last full day of readings)\."
    r")"
)
DAY = timedelta(days=1)
RENAMED = {
    "HYD": "DT-HYD",
    "LYO": "DT-LYO",
    "SCRB": "DT-EXH",
    "SLOT": "DT-DIE",
}  # codes an MES update renamed (the READMEs' known gaps)
Day = tuple[date, float, float]


def lessons_state_only_the_data(data: Path, stats: common.Stats, fixed: dict[str, set[tuple[str, str]]]) -> None:
    """Each lessons-learned report states only what the plant's own files show: the stop as the MES
    logged it (machine, minute, comment, and its hours with its "(continued)" rows), and the
    run-up as an engineer works it out from the historian export (`stats` holds the export's daily
    statistics, made from the very readings written to it) and the shift calendar. Every date and
    number in "What the data showed" is worked out again here, independently of the generator, so a
    date taken from the ground truth (an episode's onset, say) or a number from the simulator fails;
    the level it is read against must be one the report's own actions state. The account must read
    word for word as the generator writes it (`ACCOUNT`), so nothing unchecked slips into it; a date
    anywhere in the report, however written (`DATES`), must be the stop's or one the account
    supports; and time counted back from the stop (`RELATIVE`) may appear only in the account.

    Beyond the account, the report must read exactly as the generator writes it (`REPORT`): its
    component as the CMMS work order for the stop names it, the code's words as the MES's reason
    codes give them, the weekday of its date, its cost from controlling's rates (and a batch lost,
    as the batch record says), and its root cause and actions the fixed texts of a failure mode
    whose code is the report's (`fixed`: a code → its modes' root causes and actions, from
    `fixed_texts`). So no added word, date or time, in any form, gets past;
    `DATES` and `RELATIVE` are a second line of defence."""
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
    with (data / "mes" / "reason-codes.csv").open(encoding="utf-8", newline="") as f:
        words = {r["code"]: r["description"].lower() for r in csv.DictReader(f)}
    with (data / "plant" / "costs.csv").open(encoding="utf-8", newline="") as f:
        costs = list(csv.DictReader(f))
    rates = {r["of"]: (float(r["value"]), r["unit"].split("/")[0]) for r in costs if r["item"] == "downtime"}
    batch_cost = next((float(r["value"]) for r in costs if r["of"] == "lost batch"), 0.0)
    with (data / "cmms" / "work-orders.csv").open(encoding="utf-8", newline="") as f:
        orders = [r for r in csv.DictReader(f) if r["type"] == "Corrective"]
    lost: dict[str, dict[str, str]] = {}
    if (data / "batch-records" / "batches.csv").exists():
        with (data / "batch-records" / "batches.csv").open(encoding="utf-8", newline="") as f:
            lost = {r["batch"]: r for r in csv.DictReader(f) if r["status"] == "lost"}
    reports = sorted((data / "documents").glob("LL-*.md"))
    assert reports, "no lessons-learned reports"
    for path in reports:
        name, text = path.name, path.read_text(encoding="utf-8")
        doc = REPORT.fullmatch(text)
        assert doc, f"{name}: not a report as the generator writes it (a line added, removed or reworded)"
        asset, hhmm, day, code, comment, hours = (doc[k] for k in ("asset", "hhmm", "date", "code", "comment", "hours"))
        when = datetime.strptime(f"{day} {hhmm}", "%d %B %Y %H:%M")
        at = when.strftime("%Y-%m-%d %H:%M")
        assert doc["weekday"] == when.strftime("%A"), f"{name}: {day} was a {when:%A}"
        assert doc["what"] == words.get(code), f"{name}: the MES calls {code} {words.get(code)!r}"
        assert (doc["root"], doc["actions"]) in fixed.get(code, set()), f"{name}: a root cause or actions not {code}'s"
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
            rate, currency = rates[asset]
            cost = down / 3600 * rate + (batch_cost if doc["batch"] else 0.0)
            slack = rate * len(spans) / 3600 + 1  # the MES exports each row's times to the second
            billed = float(doc["cost"].replace(",", ""))
            assert doc["currency"] == currency and abs(billed - cost) <= slack, f"{name}: costs {cost:,.0f} {currency}"
        if doc["batch"]:
            batch = lost.get(doc["batch"])
            assert batch and batch["reactor"] == asset, f"{name}: the batch records lose no {doc['batch']} on {asset}"
            assert abs(datetime.fromisoformat(batch["culture_end"]).timestamp() - stop.timestamp()) < 60, name
        work = [
            o
            for o in orders
            if o["description"] == comment  # on the machine, or the one behind it (DR-01's dehumidifier DH-01)
            and 0 <= datetime.fromisoformat(o["reported"]).timestamp() - stop.timestamp() < 3600
        ]
        assert work, f"{name}: no corrective work order for the stop"
        assert doc["component"] == work[0]["component"].lower(), f"{name}: the CMMS says {work[0]['component']}"
        sentence = doc["account"]
        assert sentence.count("`") >= 2, f"{name}: the account of the data names no tag: {sentence}"
        acc = ACCOUNT.fullmatch(sentence)
        assert acc, f"{name}: an account of the data the files can't be checked against: {sentence}"
        tag = acc["tag"]
        days = _full_days(stats, worked, tag, stop)
        stated: set[str] = set()  # the dates the account may name, as worked out here from the files
        if acc["last"] is None:
            assert not days, f"{name}: {tag} was logged on full days before the stop"
        else:
            assert days, f"{name}: {tag} has no full day before the stop"
            assert bool(acc["day"]) == ((stop.date() - days[0][0]).days > 1), f"{name}: last full day {days[0][0]}"
            if acc["day"]:
                assert _on_or_before(acc["day"], stop) == days[0][0].isoformat(), f"{name}: last full day {days[0][0]}"
                stated.add(days[0][0].isoformat())
            assert acc["last"] == _as_written(days[0][1] / days[0][2], acc["last"]), f"{name}: the last day's mean"
            week = [x for x in days[1:] if 5 <= (stop.date() - x[0]).days <= 9]
            assert bool(week) == bool(acc["week"]), f"{name}: the week before"
            if week:
                mean = sum(x[1] for x in week) / sum(x[2] for x in week)
                assert acc["week"] == _as_written(mean, acc["week"]), f"{name}: the week before's mean"
            if acc["how"]:
                side, written = acc["side"], acc["level"]
                actions = text.split("**Actions:**", 1)[1]
                assert re.search(rf"(?<![\d.]){re.escape(written)}(?![\d.\w])", actions), (
                    f"{name}: {written} isn't a level its actions state"
                )
                level = float(written.split()[0])
                past = [x[1] / x[2] > level if side == "above" else x[1] / x[2] < level for x in days]
                run = next((i for i, p in enumerate(past) if not p), len(past))
                if acc["how"] == "had not gone":
                    assert acc["when"] == " before the stop", f"{name}: {sentence}"
                    assert run == 0, f"{name}: {tag} was {side} {written} on its last full day"
                elif acc["how"] == "was":
                    assert acc["when"].startswith(" on every"), f"{name}: {sentence}"
                    assert run == len(days), f"{name}: {tag} wasn't {side} {written} every full day"
                else:
                    assert acc["when"] == " the day before the stop" or acc["since"], f"{name}: {sentence}"
                    assert 0 < run < len(days), f"{name}: {tag} has been {side} {written} for {run} full days"
                    first = days[run - 1][0]
                    ago = (stop.date() - first).days
                    if acc["since"]:
                        assert _on_or_before(acc["since"], stop) == first.isoformat(), f"{name}: crossed on {first}"
                        assert int(acc["ago"]) == ago, f"{name}: crossed {ago} days before the stop, not {acc['ago']}"
                        stated.add(first.isoformat())
                    else:
                        assert ago == 1, f"{name}: crossed on {first}"
        rest = text.replace(sentence, "")
        counted = RELATIVE.search(rest)
        assert not counted, f"{name}: time counted back from the stop outside the account: {counted and counted[0]!r}"
        named: set[str] = set()
        for w in DATES.finditer(text):
            if w["d3"]:
                d, mo, y = w["d3"], MONTHS[int(w["m3"]) - 1], w["y3"]
            else:
                d, mo, y = (w["d1"], w["m1"], w["y1"]) if w["d1"] else (w["d2"], w["m2"], w["y2"])
            named.add(
                f"{y}-{MONTHS.index(mo) + 1:02d}-{int(d):02d}" if y else _on_or_before(f"{int(d):02d} {mo}", stop)
            )
        allowed = stated | {stop.date().isoformat()}
        assert not (named & onsets) - allowed, f"{name}: an episode's onset, which the files don't show"
        assert named <= allowed, f"{name}: dates the files don't support: {sorted(named - allowed)}"


def fixed_texts(codes: dict[str, str], documents: Any) -> dict[str, set[tuple[str, str]]]:
    """Each failure mode's root cause and actions (a plant's `documents` module) by the code its
    failure stops the machine with (`codes`: mode → code)."""
    assert documents.ROOT_CAUSES.keys() == documents.ACTIONS.keys() <= codes.keys()
    out: dict[str, set[tuple[str, str]]] = {}
    for m in documents.ACTIONS:
        out.setdefault(codes[m], set()).add((documents.ROOT_CAUSES[m], documents.ACTIONS[m]))
    return out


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
