"""Sample plants: a year of a made-up plant in each of several industries, complete as a partner
would hand it over (data/sample-plants/README.md). `tiles-sample-plant generate <plant>` writes a plant's
files; `tiles-sample-plant load <plant>` loads them into a Tiles site through the API;
`tiles-sample-plant backtest <plant>` backtests its failure-mode models on its year (T8.02, T13.02);
`tiles-sample-plant templates <plant>` applies its detector templates to its year (T7.02, T13.02);
`tiles-sample-plant fit <plant>` fits its process model to its history (T11.01, T13.02);
`tiles-sample-plant demo <plant>` sets up the demo site and loads the plant into it once (the
Compose stack's demo profile).
"""

import argparse
import importlib
import sys
from pathlib import Path
from types import ModuleType

DATA = Path(__file__).resolve().parents[4] / "data" / "sample-plants"
# Each plant's package: the folders beside this file that have a `generate` module, by their name
# with hyphens (`die_casting` is `die-casting`), so adding a plant changes no list here.
PLANTS = {
    p.parent.name.replace("_", "-"): f"{__name__}.{p.parent.name}"
    for p in sorted(Path(__file__).resolve().parent.glob("*/generate.py"))
}


def _with(part: str) -> list[str]:
    """The plants whose package has this module too."""
    here = Path(__file__).resolve().parent
    return [name for name, package in PLANTS.items() if (here / package.rpartition(".")[2] / f"{part}.py").exists()]


# The plants with failure-mode backtests (`<plant>/failure_backtest.py`) and process fits
# (`<plant>/process_fit.py`); biologics has neither (its process parameters are under change control, T17.11).
BACKTESTED = _with("failure_backtest")
FITTED = _with("process_fit")
# The plants whose failure-mode plans are re-run as detector templates too (T13.02): every one with
# backtests but die casting, which came before that step.
TEMPLATED = [name for name in BACKTESTED if name != "die-casting"]


def module(name: str, part: str) -> ModuleType:
    return importlib.import_module(f"{PLANTS[name]}.{part}")


def plant(name: str) -> ModuleType:
    """The plant's `generate` module: its `generate(out, big)` writes the files."""
    return importlib.import_module(f"{PLANTS[name]}.generate")


def main(argv: list[str] | None = None) -> None:
    """`tiles-sample-plant`: generate a sample plant's files, or load them into a site."""
    parser = argparse.ArgumentParser(prog="tiles-sample-plant", description=main.__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    gen = sub.add_parser("generate", help="simulate a plant's year and write its files")
    gen.add_argument("plant", choices=[*PLANTS, "all"], help="which plant (all: every one)")
    gen.add_argument(
        "--out", type=Path, help="the folder (default: data/sample-plants/<plant>; with all, a folder each in it)"
    )
    gen.add_argument("--all", action="store_true", help="also write the large files under generated/")
    ld = sub.add_parser("load", help="load a plant's files into a site through the API")
    ld.add_argument("plant", choices=list(PLANTS), help="which plant")
    ld.add_argument("--root", type=Path, help="the folder (default: data/sample-plants/<plant>)")
    ld.add_argument("--api", default="http://localhost:8000", help="the API's address")
    ld.add_argument("--site", required=True, help="the site's id")
    who = ld.add_mutually_exclusive_group(required=True)
    who.add_argument("--as", help="an engineer's email (the API's development sign-in)")
    who.add_argument("--token", help="an engineer's access token")
    ld.add_argument("--shift-to-now", action="store_true", help="move the year on by whole weeks to end last week")
    ld.add_argument("--no-readings", action="store_true", help="leave out the large files")
    bt = sub.add_parser("backtest", help="backtest a plant's failure-mode models on its year")
    bt.add_argument("plant", choices=BACKTESTED, help="which plant")
    tp = sub.add_parser("templates", help="apply a plant's detector templates to its year and judge them")
    tp.add_argument("plant", choices=TEMPLATED, help="which plant")
    ft = sub.add_parser("fit", help="fit a plant's process model to its history and judge it on held-out shots")
    ft.add_argument("plant", choices=FITTED, help="which plant")
    from tiles_api.sample_plant import demo

    demo.parser(sub)
    args = parser.parse_args(argv)
    if args.command == "demo":
        args.root = args.root or DATA / args.plant
        demo.main(args)
        return
    if args.command == "templates":
        from tiles_api.sample_plant import templates

        plans = module(args.plant, "failure_backtest")
        applied = templates.run(plans.PLANS, plans.readings, DATA / args.plant)
        templates.write(DATA / args.plant, templates.files(applied, plans.SITE.data))
        for a in applied:
            print(f"{a.template.name}: {templates.verdict(a)}")
        sys.exit(0)
    if args.command == "fit":
        fitting = module(args.plant, "process_fit")
        fitted = fitting.run()
        fitting.write(DATA / args.plant, fitted)
        verdict = "meets" if fitted.passed else "MISSES"
        print(f"{fitting.NAME}: {verdict} its target on held-out {fitting.RECORDS}")
        sys.exit(0 if fitted.passed else 1)
    if args.command == "backtest":
        from tiles_api.sample_plant import failure_backtest

        results = module(args.plant, "failure_backtest").all_results(DATA / args.plant)
        failure_backtest.write(DATA / args.plant, results)
        if args.plant in demo.SITES:  # the demo's window of readings: the busiest three months
            text = failure_backtest.window_file(results, DATA / args.plant)
            (DATA / args.plant / "backtests" / "windows.json").write_text(text)
        for r in results:
            print(f"{r.plan.key}: {failure_backtest.RESULT[r.verdict].replace('misses', 'MISSES')}")
        sys.exit(1 if any(r.verdict == "misses" for r in results) else 0)
    if args.command == "load":
        from tiles_api.sample_plant import load

        args.root = args.root or DATA / args.plant
        load.main(args)
        return
    for name in PLANTS if args.plant == "all" else [args.plant]:
        # --out is the plant's folder; with all, the folder each plant's goes in.
        out = (args.out / name if args.plant == "all" else args.out) if args.out else DATA / name
        manifest = plant(name).generate(out, big=args.all)
        print(
            f"{name}: wrote {out}, {len(manifest['committed'])} files"
            + (f", {len(manifest['generated'])} generated" if args.all else "")
        )
    sys.exit(0)
