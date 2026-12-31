"""Build `${DATA_PREFIX}/ops-map.json` from the OpenGrants Postgres database.

The hosted site uses this object to replace name-search guessing with exact EIN matches:
each funder-graph EIN maps to an OpenGrants funder slug and up to a handful of open grants.

Assumptions, inspected defensively at runtime against information_schema:

- ``funders`` has ``ein``, ``slug``, and ``name``. Optional columns used when present:
  ``merged_into`` (skip merged rows), ``retired_reason`` (skip retired rows).
- ``grants`` joins to funders on ``funder_id`` = ``funders.id``. Open rows are those with
  ``status = 'open'``. Optional filters when the columns exist: ``archived`` is not true,
  ``duplicate_of`` is null, ``slug`` and ``title`` are non-empty. Deadline comes from
  ``deadline_date`` when present, otherwise ``deadline``.
- EINs are normalized to nine digits. Rows whose EIN cannot be normalized are dropped.
- Only EINs that exist in the funder-graph funder set are written. Pass that set with
  ``--eins-file`` (JSON array or one EIN per line) or ``--site-dir`` (a
  ``build/site/<version>/funders/*.json`` tree). One of the two is required.

The database URL is read from ``OPS_DATABASE_URL``. CI never needs a database: unit tests
exercise the mapping functions on fixtures.

    OPS_DATABASE_URL=postgres://... python scripts/build_ops_map.py \\
        --eins-file funder-eins.txt --out build/ops-map.json
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from collections.abc import Iterable, Mapping, Sequence
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parents[1]


def normalize_ein(raw: object) -> str | None:
    """Nine digits, leading zeros restored. Anything else is not an EIN."""
    if raw is None:
        return None
    digits = re.sub(r"\D", "", str(raw))
    if not digits or len(digits) > 9:
        return None
    nine = digits.zfill(9)
    if nine == "000000000":
        return None
    return nine


def load_ein_set(path: Path) -> set[str]:
    text = path.read_text(encoding="utf-8").strip()
    eins: set[str] = set()
    if text.startswith("["):
        for item in json.loads(text):
            ein = normalize_ein(item)
            if ein:
                eins.add(ein)
        return eins
    for line in text.splitlines():
        ein = normalize_ein(line.split("#", 1)[0])
        if ein:
            eins.add(ein)
    return eins


def eins_from_site_dir(site_dir: Path) -> set[str]:
    eins: set[str] = set()
    roots = [site_dir]
    if site_dir.is_dir():
        roots.extend(p for p in site_dir.iterdir() if p.is_dir())
    for root in roots:
        funders = root / "funders"
        if not funders.is_dir():
            continue
        for path in funders.glob("*.json"):
            ein = normalize_ein(path.stem)
            if ein:
                eins.add(ein)
    return eins


def _deadline(value: object) -> str | None:
    if value is None:
        return None
    text = str(value)[:10]
    return text if re.fullmatch(r"\d{4}-\d{2}-\d{2}", text) else None


def build_ops_map(
    funders: Sequence[Mapping[str, Any]],
    grants: Sequence[Mapping[str, Any]],
    allowed_eins: Iterable[str],
) -> dict[str, dict[str, Any]]:
    """Join fixture-shaped rows into the ops-map JSON object."""
    allowed = {ein for raw in allowed_eins if (ein := normalize_ein(raw))}
    by_id: dict[str, dict[str, Any]] = {}
    out: dict[str, dict[str, Any]] = {}
    for row in funders:
        ein = normalize_ein(row.get("ein"))
        slug = str(row.get("slug") or "").strip()
        if not ein or not slug or ein not in allowed:
            continue
        if row.get("merged_into"):
            continue
        if row.get("retired_reason"):
            continue
        funder_id = str(row.get("id") or ein)
        entry = {"funder_slug": slug, "open_grants": []}
        by_id[funder_id] = entry
        out[ein] = entry
    for grant in grants:
        status = str(grant.get("status") or "").strip().lower()
        if status and status != "open":
            continue
        if grant.get("archived") in (True, 1, "t", "true", "1"):
            continue
        if grant.get("duplicate_of"):
            continue
        slug = str(grant.get("slug") or "").strip()
        title = str(grant.get("title") or "").strip()
        if not slug or not title:
            continue
        funder_id = str(grant.get("funder_id") or "")
        entry = by_id.get(funder_id)
        if entry is None:
            ein = normalize_ein(grant.get("ein") or grant.get("funder_ein"))
            entry = out.get(ein) if ein else None
        if entry is None:
            continue
        entry["open_grants"].append(
            {
                "slug": slug,
                "title": title,
                "deadline": _deadline(grant.get("deadline_date") or grant.get("deadline")),
            }
        )
    for entry in out.values():
        entry["open_grants"].sort(
            key=lambda g: (g["deadline"] is None, g["deadline"] or "", g["title"])
        )
    return out


def _connect(url: str) -> Any:
    try:
        import psycopg
    except ImportError:
        try:
            import psycopg2 as psycopg  # type: ignore[no-redef]
        except ImportError as exc:
            raise SystemExit(
                "build_ops_map needs psycopg or psycopg2 to read OPS_DATABASE_URL. "
                "Install one of them in the environment that runs this script."
            ) from exc
    parsed = urlparse(url)
    if parsed.scheme not in {"postgres", "postgresql"}:
        raise SystemExit("OPS_DATABASE_URL must be a postgres:// or postgresql:// URL")
    return psycopg.connect(url)


def _columns(conn: Any, table: str) -> set[str]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT column_name FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = %s
            """,
            (table,),
        )
        return {row[0] for row in cur.fetchall()}


def fetch_rows(conn: Any) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    funder_cols = _columns(conn, "funders")
    grant_cols = _columns(conn, "grants")
    needed_funder = {"id", "ein", "slug", "name"}
    missing = needed_funder - funder_cols
    if missing:
        raise SystemExit(f"funders table is missing columns: {sorted(missing)}")
    if "funder_id" not in grant_cols or "slug" not in grant_cols or "title" not in grant_cols:
        raise SystemExit("grants table is missing funder_id, slug, or title")

    funder_select = ["id", "ein", "slug", "name"]
    if "merged_into" in funder_cols:
        funder_select.append("merged_into")
    if "retired_reason" in funder_cols:
        funder_select.append("retired_reason")
    funder_sql = (
        f"SELECT {', '.join(funder_select)} FROM funders WHERE ein IS NOT NULL AND ein <> ''"
    )

    grant_select = ["funder_id", "slug", "title"]
    if "status" in grant_cols:
        grant_select.append("status")
    if "deadline_date" in grant_cols:
        grant_select.append("deadline_date")
    elif "deadline" in grant_cols:
        grant_select.append("deadline")
    if "archived" in grant_cols:
        grant_select.append("archived")
    if "duplicate_of" in grant_cols:
        grant_select.append("duplicate_of")
    grant_sql = f"SELECT {', '.join(grant_select)} FROM grants"
    if "status" in grant_cols:
        grant_sql += " WHERE status = 'open'"

    def rows(sql: str, cols: list[str]) -> list[dict[str, Any]]:
        with conn.cursor() as cur:
            cur.execute(sql)
            return [dict(zip(cols, row, strict=True)) for row in cur.fetchall()]

    return rows(funder_sql, funder_select), rows(grant_sql, grant_select)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        "--eins-file", type=Path, help="Funder-graph EIN set: JSON array or one EIN per line"
    )
    ap.add_argument(
        "--site-dir", type=Path, help="build/site or build/site/<version> with funders/*.json"
    )
    ap.add_argument("--out", type=Path, default=ROOT / "build" / "ops-map.json")
    ap.add_argument(
        "--from-json",
        type=Path,
        help="Skip the database and build from a fixture JSON {funders, grants}",
    )
    args = ap.parse_args(argv)

    allowed: set[str] = set()
    if args.eins_file:
        allowed |= load_ein_set(args.eins_file)
    if args.site_dir:
        allowed |= eins_from_site_dir(args.site_dir)
    if not allowed:
        print(
            "STOP: pass --eins-file or --site-dir so only funder-graph EINs are written",
            file=sys.stderr,
        )
        return 2

    if args.from_json:
        payload = json.loads(args.from_json.read_text(encoding="utf-8"))
        funders = payload.get("funders") or []
        grants = payload.get("grants") or []
    else:
        url = os.environ.get("OPS_DATABASE_URL", "").strip()
        if not url:
            print("STOP: OPS_DATABASE_URL is not set", file=sys.stderr)
            return 2
        conn = _connect(url)
        try:
            funders, grants = fetch_rows(conn)
        finally:
            conn.close()

    mapping = build_ops_map(funders, grants, allowed)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(mapping, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(f"wrote {len(mapping)} EINs to {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
