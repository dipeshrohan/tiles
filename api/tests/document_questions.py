"""How well search by meaning answers questions in other words (T4.08): the question set
(fixtures/document-questions.json) asked of the sample plants' documents.

    uv run python tests/document_questions.py tuning      the cutoff its rule chooses
    uv run python tests/document_questions.py held_out    what api_documents.MIN_SIMILARITY does
"""

import json
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

import numpy as np

from tiles_api import documents
from tiles_api.embeddings import Embedder, embedder

QUESTIONS = Path(__file__).parent / "fixtures" / "document-questions.json"
PLANTS = Path(__file__).parents[2] / "data" / "sample-plants"
Half = Literal["tuning", "held_out"]

# A little below what the held-out half gave when the cutoff was set (26 of 38 in the first three,
# 23 kept, 7 of 32 let through), as processors round differently: below it the model, its pooling or
# the cutoff is broken. No promise of quality.
IN_THREE, KEPT, LET_THROUGH = 24, 21, 9


@dataclass(frozen=True)
class Asked:
    ranks: list[int]  # of the right document among all, from 1, per answerable question
    right: list[float]  # how similar its best chunk is
    wrong: list[float]  # the most similar chunk, per unanswerable question
    german: list[bool]  # asked in German (of English documents), per answerable question held out

    def within(self, places: int) -> int:
        return sum(r <= places for r in self.ranks)

    def kept(self, cutoff: float) -> int:
        return sum(s >= cutoff for s in self.right)

    def let_through(self, cutoff: float) -> int:
        return sum(s >= cutoff for s in self.wrong)

    def cutoff(self) -> float:
        """The rule: the most answerable kept less unanswerable let through (shares), the higher of equals."""
        steps = [round(i / 100, 2) for i in range(1, 100)]
        return max(steps, key=lambda c: (self.kept(c) / len(self.right) - self.let_through(c) / len(self.wrong), c))


def corpus(model: Embedder, passages: dict[str, str]) -> dict[str, tuple[list[str], Any]]:
    """Each site's chunks: their documents' names and their vectors."""
    texts = {"passages": list(passages.items())}
    for site in ("die-casting", "battery", "graphene", "biologics"):
        texts[site] = [
            (path.stem, c.text)
            for path in sorted((PLANTS / site / "documents").glob("*.md"))
            for c in documents.chunk(documents.pages(path.read_bytes(), "text/markdown"))
        ]
    found = {}
    for site, chunks in texts.items():
        vectors = [v for i in range(0, len(chunks), 8) for v in model.embed([t for _, t in chunks[i : i + 8]])]
        found[site] = ([name for name, _ in chunks], np.array(vectors))
    return found


def ask(half: Half, model: Embedder) -> Asked:
    questions = json.loads(QUESTIONS.read_text(encoding="utf-8"))
    sites = corpus(model, questions["passages"])

    def similar(question: dict[str, Any]) -> list[tuple[float, str]]:
        """The site's documents by their most similar chunk, best first."""
        names, vectors = sites[question["site"]]
        best: dict[str, float] = {}
        for name, s in zip(names, vectors @ np.array(model.embed([question["q"]])[0]), strict=True):
            best[name] = max(best.get(name, -1.0), float(s))
        return sorted(((s, name) for name, s in best.items()), reverse=True)

    ranks, right = [], []
    for question in questions[half]["answerable"]:
        found = similar(question)
        rank = next(i for i, (_, n) in enumerate(found) if n.startswith(tuple(question["documents"])))
        ranks.append(rank + 1)
        right.append(found[rank][0])
    german = [q.get("german", False) for q in questions[half]["answerable"]]
    return Asked(ranks, right, [similar(q)[0][0] for q in questions[half]["unanswerable"]], german)


if __name__ == "__main__":
    half: Half = "held_out" if sys.argv[1:] == ["held_out"] else "tuning"
    asked = ask(half, embedder())
    if half == "tuning":
        cutoff = asked.cutoff()
    else:
        from tiles_api import api_documents

        cutoff = api_documents.MIN_SIMILARITY
    n, m = len(asked.right), len(asked.wrong)
    first, third = asked.within(1), asked.within(3)
    kept, through = asked.kept(cutoff), asked.let_through(cutoff)
    print(f"{half}: right document first {first}/{n}, in the first 3 {third}/{n}")
    print(f"cutoff {cutoff}: keeps {kept}/{n} answerable, lets {through}/{m} unanswerable through")
    if half == "held_out":
        for name, german in (("English", False), ("German", True)):
            ranks = [r for r, g in zip(asked.ranks, asked.german, strict=True) if g is german]
            print(
                f"  asked in {name}: first {sum(r == 1 for r in ranks)}/{len(ranks)}, "
                f"in the first 3 {sum(r <= 3 for r in ranks)}/{len(ranks)}"
            )
        if third < IN_THREE or kept < KEPT or through > LET_THROUGH:
            sys.exit(f"Below the floor: {IN_THREE} in the first 3, {KEPT} kept, {LET_THROUGH} let through")
