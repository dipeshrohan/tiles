"""The one-command demo (`docker compose --profile demo up --build --wait`): the die-casting sample
plant loaded into a site of its own, through the API, once.

`tiles-sample-plant demo die-casting` (the Compose stack's `demo` service):
1. signs in through the development Keycloak as its admin (`admin`), and creates the plant's site
   if the organisation hasn't one with its slug;
2. makes the demo user (the API's development sign-in, demo@example.com, also Keycloak's `demo`) an
   admin of that site, so every page and card is theirs to see;
3. unless the site has the plant already (every batch table the load makes, its last step), copies
   the plant's committed files to a folder it may write, simulates the large files under
   `generated/` there when they aren't in the copy, and loads it with `load.load` as the demo user:
   the readings, shot curves and X-ray results of three months (`window`: the busiest, the one whose
   failure-mode models warn of the most stops, measured by `tiles-sample-plant backtest` into
   backtests/windows.json; the whole year took about 50 minutes, most of it running the models over
   it), the MES's events up to the window's end, planned stops and documents of the whole year, all
   moved on so the window ends last week (`--shift-to-now`), where the pages' default windows find
   it;
4. runs the site's data-quality check once more, over the signals the models made too.

Run again, it finds the site loaded and only checks the demo user's role. A load that stopped half
way is finished by the next run (the loader skips what the site has).
"""

import argparse
import json
import re
import shutil
import sys
import time
import urllib.parse
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from tiles_api.sample_plant import load as loading
from tiles_api.sample_plant.load import Client, HttpClient, LoadError, _ok


@dataclass(frozen=True)
class DemoSite:
    slug: str  # sorts before the seeded "plant-1", so the app opens this site first
    name: str
    timezone: str


MONTH = re.compile(r"\d{4}-\d{2}")

SITES = {"die-casting": DemoSite("aldermoor-kesselbach", "Aldermoor Castings, Kesselbach", "Europe/Berlin")}


def site(api: Client, admin: dict[str, str], demo: DemoSite) -> str:
    """The demo site's id, created by the admin when their organisation hasn't it."""
    for s in _ok(api.get("/sites", headers=admin), "the sites"):
        if s["slug"] == demo.slug:
            return str(s["id"])
    body = {"slug": demo.slug, "name": demo.name, "timezone": demo.timezone}
    return str(_ok(api.post("/sites", json=body, headers=admin), "creating the demo site")["id"])


def make_admin(api: Client, site_id: str, admin: dict[str, str], user: dict[str, str]) -> str:
    """Makes the user an admin of the site (joining it first); their email."""
    me = _ok(api.get(f"/sites/{site_id}/me", headers=user), "the demo user's membership")
    if me["site_role"] != "admin":
        _ok(
            api.put(f"/sites/{site_id}/members/{me['user_id']}", json={"role": "admin"}, headers=admin),
            "making the demo user an admin",
        )
    return str(me["email"])


def window(root: Path) -> tuple[datetime, datetime]:
    """The three months the demo loads: backtests/windows.json's chosen one (its start and end)."""
    measured = json.loads((root / "backtests" / "windows.json").read_text())
    chosen = next(w for w in measured["windows"] if w["from"] == measured["chosen"])
    return datetime.fromisoformat(chosen["from"]), datetime.fromisoformat(chosen["to"])


def window_tables(root: Path, since: datetime, until: datetime) -> set[str]:
    """The batch tables a load of the window makes, from the manifest alone (no generated files
    needed): those of its months, by the month in their file's name."""
    tables = json.loads((root / "manifest.json").read_text())["tables"]
    first, last = since.strftime("%Y-%m"), (until - timedelta(days=1)).strftime("%Y-%m")
    return {t["name"] for path, t in tables.items() if (m := MONTH.search(path)) and first <= m.group(0) <= last}


def loaded(api: Client, site_id: str, user: dict[str, str], root: Path) -> bool:
    """Whether the site has the plant: every batch table the load makes (its last step)."""
    tables = window_tables(root, *window(root))
    have = {d["name"] for d in _ok(api.get(f"/sites/{site_id}/datasets", headers=user), "the datasets")}
    return bool(tables) and tables <= have


def prepare(source: Path, work: Path, generate: Callable[[Path], None]) -> Path:
    """The plant's files in `work` (copied from `source`, which may be read-only), with the large
    ones under `generated/` simulated when the copy has none."""
    if not (work / "manifest.json").exists():
        shutil.copytree(source, work, dirs_exist_ok=True)
    if not (work / "generated" / "historian").exists():
        generate(work)
    return work


def run(
    api: Client,
    admin: dict[str, str],
    user: dict[str, str],
    plant: str,
    source: Path,
    files: Callable[[], Path],
    *,
    now: datetime | None = None,
    say: Callable[[str], None] = print,
) -> str:
    """Sets up the demo site and loads the plant into it unless it has it; the site's id."""
    demo = SITES[plant]
    site_id = site(api, admin, demo)
    email = make_admin(api, site_id, admin, user)
    say(f"Demo site: {demo.name} ({site_id}); {email} is its admin")
    if loaded(api, site_id, user, source):  # asked before any files are copied or simulated
        say("The plant is loaded already")
        return site_id
    since, until = window(source)
    root = files()
    shift = loading.shift_to_now(now or datetime.now(UTC), until)
    say(f"Loading {since:%Y-%m} to {until - timedelta(days=1):%Y-%m}, moved on by {shift.days // 7} weeks")
    loading.load(api, site_id, user, root, shift=shift, since=since, until=until, say=say)
    checked = _ok(api.post(f"/sites/{site_id}/signals/quality", json={}, headers=user), "the data-quality check")
    say(f"Data quality: {checked['checked']} signals checked")
    say("The plant is loaded")
    return site_id


def token(url: str, client_id: str, username: str, password: str) -> str:
    """An access token from the development Keycloak (the password grant of its CLI client)."""
    body = urllib.parse.urlencode(
        {
            "grant_type": "password",
            "client_id": client_id,
            "scope": "openid",
            "username": username,
            "password": password,
        }
    ).encode()
    host = urllib.parse.urlsplit(url).hostname or ""
    # The system's proxy settings, but never a proxy for Keycloak on this machine or in Compose.
    local = host in ("localhost", "127.0.0.1", "::1") or "." not in host
    opener = urllib.request.build_opener(*([urllib.request.ProxyHandler({})] if local else []))
    req = urllib.request.Request(url, data=body, method="POST")  # noqa: S310 - Keycloak's own address
    for attempt in range(1, 31):  # Keycloak may report healthy a moment before it hands out tokens
        try:
            with opener.open(req, timeout=30) as res:
                return str(json.loads(res.read())["access_token"])
        except OSError as e:
            if attempt == 30:
                raise LoadError(f"Can't sign in to {url} as {username}: {e}") from e
            time.sleep(2)
    raise AssertionError("unreachable")


def main(args: argparse.Namespace) -> None:
    from tiles_api.sample_plant import plant as generator

    try:
        api = HttpClient(args.api)
        admin = {"Authorization": f"Bearer {token(args.token_url, args.client, args.admin, args.admin_password)}"}
        user = {"X-Tiles-User": args.user}

        def files() -> Path:
            def generate(out: Path) -> None:
                print("Simulating the plant's year (its readings and X-ray results); this takes a while")
                generator(args.plant).generate(out, big=True)

            return prepare(args.root, args.work, generate)

        run(api, admin, user, args.plant, args.root, files)
    except LoadError as e:
        print(e, file=sys.stderr)
        sys.exit(1)


def parser(sub: Any) -> None:
    """The `demo` subcommand's arguments."""
    p = sub.add_parser("demo", help="set up the demo site and load a plant into it, once (the Compose demo)")
    p.add_argument("plant", choices=list(SITES), help="which plant")
    p.add_argument("--root", type=Path, default=None, help="the plant's files (default: data/sample-plants/<plant>)")
    p.add_argument("--work", type=Path, default=Path("/tmp/tiles-demo-plant"), help="a folder to write its files in")  # noqa: S108
    p.add_argument("--api", default="http://localhost:8000", help="the API's address")
    p.add_argument(
        "--token-url",
        default="http://localhost:8080/realms/tiles/protocol/openid-connect/token",
        help="the development Keycloak's token endpoint",
    )
    p.add_argument("--client", default="tiles-dev-cli", help="its client for the password grant")
    p.add_argument("--admin", default="admin", help="a Keycloak user with tiles-admin")
    p.add_argument("--admin-password", default="admin", help="their password (the development realm's)")
    p.add_argument("--user", default="demo@example.com", help="the demo user (the API's development sign-in)")
