"""Changes the pinned SHA-256 of the embedding model's tokenizer (the smaller file) in the given copy of
embedding_files.py, for CI's check that the API image's build then fails (T4.08)."""

import re
import sys
from pathlib import Path

path = Path(sys.argv[1])
source = path.read_text(encoding="utf-8")
pins = re.findall(r'"([0-9a-f]{64})"', source)
if len(pins) != 2:
    sys.exit(f"{path}: expected the SHA-256 of 2 files, found {len(pins)}")
# Without the model file in its list, the build fails on the tokenizer, after 9 MB rather than 127.
changed = source.replace(pins[1], "0" * 64).replace("FILES = (MODEL, TOKENIZER)", "FILES = (TOKENIZER,)")
path.write_text(changed, encoding="utf-8")
