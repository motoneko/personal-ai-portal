#!/usr/bin/env python3
import datetime, gzip, os, tempfile, urllib.request
from pathlib import Path


def update():
    directory = Path(
        "/var/lib/docker/volumes/personal-ai-portal_portal-data/_data/security"
    )
    target = directory / "city.mmdb"
    month = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m")
    marker = directory / "geoip-month"
    if target.exists() and marker.exists() and marker.read_text() == month:
        return
    url = f"https://download.db-ip.com/free/dbip-city-lite-{month}.mmdb.gz"
    with tempfile.TemporaryDirectory(dir=directory) as temp:
        gz = Path(temp) / "db.gz"
        db = Path(temp) / "db.mmdb"
        with urllib.request.urlopen(url, timeout=90) as response, gz.open("wb") as out:
            size = 0
            while chunk := response.read(1024 * 1024):
                size += len(chunk)
                if size > 180 * 1024 * 1024:
                    raise ValueError("Unexpected download size")
                out.write(chunk)
        with gzip.open(gz, "rb") as stream, db.open("wb") as out:
            size = 0
            while chunk := stream.read(1024 * 1024):
                size += len(chunk)
                if size > 256 * 1024 * 1024:
                    raise ValueError("Unexpected expanded database size")
                out.write(chunk)
        with db.open("rb") as f:
            f.seek(max(0, size - 131072))
            assert b"\xab\xcd\xefMaxMind.com" in f.read()
        os.chmod(db, 0o644)
        os.replace(db, target)
        marker.write_text(month)
    print("Updated DB-IP city database", month)


if __name__ == "__main__":
    update()
