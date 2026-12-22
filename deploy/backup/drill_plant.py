"""The rest of the die-casting sample plant's year, for the restore drill's `year` scale (pitr-drill.sh):
the plant model, the MES's 56,075 stops and scrapped parts, the catalogue, planned stops, documents and
batch tables, loaded through the API as a site's own data arrives. The drill copies the historian's and
shot curves' 15.6 million readings in itself, since through the API they take most of an hour.

    TILES_DATABASE_URL=… python deploy/backup/drill_plant.py <plant folder> <site id> <shift, seconds>
"""

import sys
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from tiles_api import embeddings
from tiles_api.main import create_app
from tiles_api.sample_plant.load import Loader, event_readings
from tiles_api.settings import Settings


def main(root: Path, site: str, shift: timedelta) -> None:
    with TestClient(create_app(Settings(_env_file=None))) as api:
        load = Loader(api, site, {"X-Tiles-User": "drill@example.com"}, shift, print)
        load.ontology(root)
        load.readings("MES stops and scrap (sample plant)", event_readings(root))
        load.catalogue(root)
        load.planned(root)
        # Not embedded: the drill has no embedding model, and writes its own vectors.
        with patch.object(embeddings, "drain"):
            load.documents(root)
        load.tables(root)


if __name__ == "__main__":
    main(Path(sys.argv[1]), sys.argv[2], timedelta(seconds=float(sys.argv[3])))
