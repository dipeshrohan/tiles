"""Units that come in with the tags (T2.11): what a source states fills an empty unit, once, and never
changes one a person set; and comparing units ignores their spelling, never their size."""

from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from test_agents import ADMIN, ENG, VIEWER, agent_auth, api, register, site  # noqa: F401 - api and site are fixtures
from test_imports import start
from test_onboarding import make_org_admin, new_slug
from test_quality import patch
from test_samples import T0, post, reading
from test_signals import by_tag

from tiles_api.db import downgrade, upgrade
from tiles_api.settings import Settings
from tiles_api.units import SPELLINGS, same_unit


@pytest.mark.parametrize(
    ("a", "b"),
    [
        ("°C", "degC"),
        ("°C", "Deg C"),
        ("°C", "℃"),
        ("m³/h", "m3/h"),
        ("m3/hr", "m³ / h"),
        ("N·m", "Nm"),
        ("N.m", "N*m"),
        ("bar", "BAR"),
        ("rpm", "1/min"),
        ("min⁻¹", "rpm"),
        ("µm", "um"),
        ("µm", "μm"),  # the micro sign and the Greek letter
        ("mL/min", "ml/min"),
        ("%", "pct"),
        ("mbar", " mbar "),
    ],
)
def test_one_unit_spelled_two_ways_is_the_same(a: str, b: str) -> None:
    assert same_unit(a, b) and same_unit(b, a)


@pytest.mark.parametrize(
    ("a", "b"),
    [
        ("bar", "mbar"),
        ("bar", "kPa"),
        ("m/s", "m/min"),
        ("mm/s", "m/s"),
        ("m³/h", "l/min"),
        ("mW", "MW"),
        ("mPa", "MPa"),
        ("mbar", "Mbar"),
        ("Nm", "nm"),
        ("ms", "mS"),
        ("Pa", "pA"),
        ("s", "S"),
        ("0.1 mm", "01 mm"),
        ("°C", "°F"),
        ("°C", "K"),
        ("kW", "kWh"),
        ("%", "%RH"),
        ("rpm", "1/s"),
        ("h", "min"),
        ("µm", "mm"),
        ("mM", "MM"),
        ("mM", "mm"),
        ("ns", "Ns"),
        ("ns", "nS"),
    ],
)
def test_units_of_different_size_are_never_the_same(a: str, b: str) -> None:
    assert not same_unit(a, b) and not same_unit(b, a)


def test_no_spelling_belongs_to_two_units() -> None:
    every = [s for names in SPELLINGS for s in names]
    assert len(every) == len(set(every))


def send(api: TestClient, token: str, units: dict[str, str]) -> Any:  # noqa: F811
    return api.post("/agent/units", json={"units": units}, headers=agent_auth(token))


def test_an_agents_units_fill_the_signals_that_have_none(api: TestClient, site: str) -> None:  # noqa: F811
    token = register(api, site)["token"]
    # Before the readings: the tag isn't there yet, and is listed rather than failing the rest.
    assert send(api, token, {"press1.speed": "m/min"}).json() == {
        "received": 1,
        "filled": 0,
        "unknown": ["press1.speed"],
    }
    post(api, token, [reading("press1.speed", T0, 1.0), reading("press1.flow", T0, 2.0)])
    assert by_tag(api, site, "press1.speed")["unit"] is None
    res = send(api, token, {"press1.speed": "m/min", "press1.flow": " m3/h ", "press1.gone": "bar"})
    assert res.json() == {"received": 3, "filled": 2, "unknown": ["press1.gone"]}
    flow = by_tag(api, site, "press1.flow")
    assert (flow["unit"], flow["source_unit"]) == ("m3/h", "m3/h")  # as the source writes it
    assert send(api, token, {"press1.speed": "m/min"}).json()["filled"] == 0  # said again: nothing to do


def test_the_units_an_agent_filled_in_are_audited(api: TestClient, site: str) -> None:  # noqa: F811
    agent = register(api, site, "edge-07")
    token = agent["token"]
    post(
        api, token, [reading("press1.speed", T0, 1.0), reading("press1.gap", T0, 2.0), reading("press1.flow", T0, 3.0)]
    )
    patch(api, site, "press1.gap", {"unit": "mm"})

    def logged() -> list[dict[str, Any]]:
        entries: list[dict[str, Any]] = api.get(f"/sites/{site}/audit", headers=ADMIN).json()
        return [e for e in entries if e["action"] == "agent.units"]

    # Nothing filled in, nothing logged: an unknown tag, and a unit that differs from the person's.
    assert send(api, token, {"press1.gone": "bar", "press1.gap": "µm"}).json()["filled"] == 0
    assert logged() == []
    res = send(api, token, {"press1.speed": "m/min", "press1.gap": "cm", "press1.gone": "bar"})
    assert res.json()["filled"] == 1
    (entry,) = logged()
    assert (entry["actor_id"], entry["actor_name"]) == (None, "edge-07")
    assert (entry["entity_type"], entry["entity_id"]) == ("edge_agent", agent["agent"]["id"])
    assert (entry["before"], entry["after"]) == (None, {"name": "edge-07", "units": {"press1.speed": "m/min"}})
    assert entry["request_id"] == res.headers["X-Request-ID"]
    # Said again, or as something else: the unit stays, and so does the log.
    send(api, token, {"press1.speed": "m/min"})
    send(api, token, {"press1.speed": "m/s"})
    assert len(logged()) == 1


def test_a_unit_a_person_set_or_cleared_stays(api: TestClient, site: str) -> None:  # noqa: F811
    token = register(api, site)["token"]
    post(api, token, [reading("press1.pressure", T0, 1.0), reading("press1.temp", T0, 2.0)])
    patch(api, site, "press1.pressure", {"unit": "bar"})
    patch(api, site, "press1.temp", {"unit": "°C"})
    assert send(api, token, {"press1.pressure": "mbar", "press1.temp": "degC"}).json()["filled"] == 0
    pressure, temp = by_tag(api, site, "press1.pressure"), by_tag(api, site, "press1.temp")
    assert (pressure["unit"], pressure["source_unit"]) == ("bar", "mbar")
    assert (temp["unit"], temp["source_unit"]) == ("°C", "degC")
    # The data-quality check says where they differ; another spelling is not a difference.
    api.post(f"/sites/{site}/signals/quality", json={}, headers=ENG)
    (issue,) = by_tag(api, site, "press1.pressure")["quality"]["issues"]
    assert (issue["check"], issue["message"]) == ("unit", "The unit is bar but its source says mbar")
    assert by_tag(api, site, "press1.temp")["quality"]["issues"] == []

    # Cleared by a person: the source saying it again (or something else) doesn't put it back.
    patch(api, site, "press1.pressure", {"unit": None})
    assert send(api, token, {"press1.pressure": "mbar"}).json()["filled"] == 0
    assert send(api, token, {"press1.pressure": "kPa"}).json()["filled"] == 0
    assert by_tag(api, site, "press1.pressure")["unit"] is None


def test_a_unit_a_person_cleared_before_any_source_spoke_stays_empty(api: TestClient, site: str) -> None:  # noqa: F811
    token = register(api, site)["token"]
    post(api, token, [reading("press1.pressure", T0, 1.0), reading("press1.temp", T0, 2.0)])
    patch(api, site, "press1.pressure", {"unit": "bar"})
    patch(api, site, "press1.pressure", {"unit": None})
    patch(api, site, "press1.temp", {"description": "the die's"})  # an edit of something else isn't one of the unit
    assert send(api, token, {"press1.pressure": "mbar", "press1.temp": "°C"}).json()["filled"] == 1
    pressure = by_tag(api, site, "press1.pressure")
    assert (pressure["unit"], pressure["source_unit"]) == (None, "mbar")
    assert by_tag(api, site, "press1.temp")["unit"] == "°C"
    # An import is no different.
    imp = start(api, site)
    units = {"units": {"press1.pressure": "kPa"}}
    assert api.post(f"/sites/{site}/imports/{imp['id']}/units", json=units, headers=ENG).json()["filled"] == 0
    assert by_tag(api, site, "press1.pressure")["unit"] is None


def test_a_unit_cleared_before_the_upgrade_stays_empty(api: TestClient, site: str, database_url: str) -> None:  # noqa: F811
    token = register(api, site)["token"]
    post(api, token, [reading("press1.pressure", T0, 1.0), reading("press1.temp", T0, 2.0)])
    patch(api, site, "press1.pressure", {"unit": "bar"})
    patch(api, site, "press1.pressure", {"unit": None})
    patch(api, site, "press1.temp", {"description": "the die's"})
    settings = Settings(database_url=database_url)
    downgrade(settings, "0048")
    upgrade(settings)
    assert send(api, token, {"press1.pressure": "mbar", "press1.temp": "°C"}).json()["filled"] == 1
    assert by_tag(api, site, "press1.pressure")["unit"] is None


def test_what_a_source_says_of_a_models_derived_signal_is_ignored(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    database_url: str,
) -> None:
    token = register(api, site)["token"]
    post(api, token, [reading("press1.wear", T0, 1.0)])
    with psycopg.connect(database_url) as conn:
        conn.execute("UPDATE signals SET source = 'model:die-wear@1.0.0' WHERE tag = 'press1.wear'")
    # Known, so not listed as unknown; but its unit is its model's to give, and this one gives none.
    assert send(api, token, {"press1.wear": "mm"}).json() == {"received": 1, "filled": 0, "unknown": []}
    wear = by_tag(api, site, "press1.wear")
    assert (wear["unit"], wear["source_unit"]) == (None, None)


def test_an_agent_reaches_its_own_sites_tags_only(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    database_url: str,
) -> None:
    make_org_admin(database_url, "admin@example.com")
    other = api.post("/sites", json={"name": "Plant 2", "slug": new_slug(), "timezone": "Europe/Berlin"}, headers=ADMIN)
    assert other.status_code == 201, other.text
    theirs = other.json()["id"]
    mine, their = register(api, site)["token"], register(api, theirs, "edge-02")["token"]
    post(api, their, [reading("press9.speed", T0, 1.0)])
    assert send(api, mine, {"press9.speed": "m/s"}).json() == {"received": 1, "filled": 0, "unknown": ["press9.speed"]}
    rows = api.get(f"/sites/{theirs}/signals", headers=ADMIN).json()["signals"]
    assert [(s["tag"], s["unit"], s["source_unit"]) for s in rows] == [("press9.speed", None, None)]
    # The same tag on both sites: only the agent's own is filled.
    post(api, mine, [reading("press9.speed", T0, 1.0)])
    assert send(api, mine, {"press9.speed": "m/s"}).json()["filled"] == 1
    assert api.get(f"/sites/{theirs}/signals", headers=ADMIN).json()["signals"][0]["unit"] is None


def test_what_an_agent_sends_is_bounded_and_needs_its_token(api: TestClient, site: str) -> None:  # noqa: F811
    token = register(api, site)["token"]
    assert send(api, token, {f"t{i}": "bar" for i in range(1000)}).status_code == 200
    assert send(api, token, {f"t{i}": "bar" for i in range(1001)}).status_code == 422
    for bad in ("", "  ", "x" * 41, "a\nb", "a\x00b"):
        assert send(api, token, {"t1": bad}).status_code == 422, repr(bad)
    assert send(api, token, {"Not A Tag": "bar"}).status_code == 422
    assert api.post("/agent/units", json={"units": {}}, headers=ADMIN).status_code == 401
    assert send(api, "tla_not-a-real-token", {"t1": "bar"}).status_code == 401


def test_an_agent_that_sends_no_units_works_as_before(api: TestClient, site: str) -> None:  # noqa: F811
    """An older agent with this API: readings without units, and its tags have none."""
    token = register(api, site)["token"]
    assert post(api, token, [reading("press1.speed", T0, 1.0)]).json() == {"received": 1, "stored": 1}
    s = by_tag(api, site, "press1.speed")
    assert (s["unit"], s["source_unit"]) == (None, None)


def test_an_imports_units_fill_in_and_are_audited(api: TestClient, site: str) -> None:  # noqa: F811
    imp = start(api, site)
    path = f"/sites/{site}/imports/{imp['id']}"
    samples = [reading("ctc1.web_speed", T0, 40.0), reading("ctc1.gap", T0, 1.0)]
    assert api.post(f"{path}/samples", json={"samples": samples}, headers=ENG).status_code == 200
    patch(api, site, "ctc1.gap", {"unit": "mm"})
    units = {"units": {"ctc1.web_speed": "m/min", "ctc1.gap": "µm", "ctc1.none": "bar"}}
    assert api.post(f"{path}/units", json=units, headers=VIEWER).status_code == 403
    assert api.post(f"{path}/units", json=units, headers=ENG).json() == {
        "received": 3,
        "filled": 1,
        "unknown": ["ctc1.none"],
    }
    assert by_tag(api, site, "ctc1.gap")["unit"] == "mm"
    (entry,) = [e for e in api.get(f"/sites/{site}/audit", headers=ADMIN).json() if e["action"] == "import.units"]
    assert (entry["entity_id"], entry["after"]) == (
        imp["id"],
        {"name": imp["name"], "units": {"ctc1.web_speed": "m/min"}},
    )
    api.post(f"{path}/finish", headers=ENG)
    assert api.post(f"{path}/units", json=units, headers=ENG).status_code == 409


def test_a_suggested_node_carries_the_unit_that_arrived(api: TestClient, site: str) -> None:  # noqa: F811
    token = register(api, site)["token"]
    post(api, token, [reading("ctc1.web_speed", T0, 1.0), reading("ctc1.oven_temp", T0, 1.0)])

    def suggested(tag: str) -> tuple[str | None, str]:
        found = api.get(f"/sites/{site}/signals/suggestions", headers=ENG).json()["suggestions"]
        (s,) = [s for s in found if s["tag"] == tag]
        return s["ops"][0]["node"]["props"].get("unit"), s["reasons"][-1]

    assert suggested("ctc1.web_speed") == (
        None,
        "its unit isn't known, and 'speed' can be in several: set it before committing",
    )
    assert suggested("ctc1.oven_temp") == (
        "°C",
        "its unit isn't known: °C is a guess from 'temperature' in the name, so check it",
    )
    send(api, token, {"ctc1.web_speed": "m/min", "ctc1.oven_temp": "°F"})
    assert suggested("ctc1.web_speed") == ("m/min", "its unit is m/min")
    assert suggested("ctc1.oven_temp") == ("°F", "its unit is °F")
