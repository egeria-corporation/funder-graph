"""The suppression list: privacy removals that survive a rebuild."""

from __future__ import annotations

import gzip
import json
from pathlib import Path

import duckdb
import pytest
from test_write import SCHED_I, records

from funder_graph.pipeline.publish import stage
from funder_graph.pipeline.site_payloads import build_site
from funder_graph.pipeline.write import write_shard
from funder_graph.suppressions import (
    SuppressionError,
    load_suppressions,
)

SEEDED = "823479028"
OTHER_RECIPIENT = "363673599"
FUNDER = "363177592"
OTHER_FUNDER = "846725611"


def _grant(**overrides) -> dict:
    row = records(SCHED_I)[0].copy()
    row.update(overrides)
    return row


def _write_list(path: Path, entries: list[dict]) -> Path:
    path.write_text(json.dumps({"version": 1, "entries": entries}), encoding="utf-8")
    return path


@pytest.fixture
def parquet_dir(tmp_path: Path) -> Path:
    out = tmp_path / "parquet"
    rows = [
        _grant(
            grant_id="a" * 32,
            funder_ein=FUNDER,
            recipient_ein_reported=SEEDED,
            recipient_ein_resolved=SEEDED,
            recipient_name_raw="JK BUSINESS DEVELOPMENT LLC",
            amount_usd=1000,
        ),
        _grant(
            grant_id="b" * 32,
            funder_ein=FUNDER,
            recipient_ein_reported=OTHER_RECIPIENT,
            recipient_ein_resolved=OTHER_RECIPIENT,
            recipient_name_raw="FEEDING AMERICA",
            amount_usd=2000,
        ),
        _grant(
            grant_id="c" * 32,
            funder_ein=OTHER_FUNDER,
            recipient_ein_reported=OTHER_RECIPIENT,
            recipient_ein_resolved=OTHER_RECIPIENT,
            recipient_name_raw="FEEDING AMERICA",
            amount_usd=3000,
        ),
        _grant(
            grant_id="d" * 32,
            funder_ein=OTHER_FUNDER,
            recipient_ein_reported=None,
            recipient_ein_resolved=None,
            recipient_name_raw="UNRESOLVED ORG",
            amount_usd=400,
        ),
    ]
    write_shard(rows, out, 2023, 0)
    return out


class TestLoad:
    def test_the_committed_list_seeds_the_og0018_recipient(self) -> None:
        loaded = load_suppressions()
        assert SEEDED in loaded.recipient_eins
        assert SEEDED not in loaded.funder_eins
        entry = next(e for e in loaded.entries if e.ein == SEEDED)
        assert entry.source
        assert "OG-0018" in entry.source

    def test_a_row_without_a_source_is_refused(self, tmp_path: Path) -> None:
        path = _write_list(
            tmp_path / "suppressions.json", [{"ein": SEEDED, "roles": ["recipient"]}]
        )
        with pytest.raises(SuppressionError, match="source"):
            load_suppressions(path)

    def test_an_invalid_ein_is_refused(self, tmp_path: Path) -> None:
        path = _write_list(
            tmp_path / "suppressions.json",
            [{"ein": "123", "roles": ["recipient"], "source": "test"}],
        )
        with pytest.raises(SuppressionError, match="nine-digit"):
            load_suppressions(path)

    def test_a_dashed_ein_is_canonicalized(self, tmp_path: Path) -> None:
        path = _write_list(
            tmp_path / "suppressions.json",
            [{"ein": "82-3479028", "roles": ["recipient"], "source": "test"}],
        )
        assert load_suppressions(path).recipient_eins == frozenset({SEEDED})


class TestPublish:
    def test_a_suppressed_recipient_is_absent_from_parquet_and_aggregates(
        self, parquet_dir: Path, tmp_path: Path
    ) -> None:
        m = stage(parquet_dir, tmp_path / "staging")
        published = tmp_path / "staging" / m.dataset_version / m.files[0].path
        eins = {
            r
            for (r,) in duckdb.sql(
                f"SELECT recipient_ein_resolved FROM read_parquet('{published.as_posix()}')"
            ).fetchall()
        }
        reported = {
            r
            for (r,) in duckdb.sql(
                f"SELECT recipient_ein_reported FROM read_parquet('{published.as_posix()}')"
            ).fetchall()
        }
        assert SEEDED not in eins
        assert SEEDED not in reported
        assert OTHER_RECIPIENT in eins
        assert m.rows["total"] == 3
        assert m.suppressions["rows_excluded"] == 1
        assert SEEDED in m.suppressions["recipient_eins"]
        names = [
            n
            for (n,) in duckdb.sql(
                f"SELECT recipient_name_raw FROM read_parquet('{published.as_posix()}')"
            ).fetchall()
        ]
        assert "JK BUSINESS DEVELOPMENT LLC" not in names

    def test_a_suppressed_funder_drops_every_grant_it_filed(
        self, parquet_dir: Path, tmp_path: Path
    ) -> None:
        listing = _write_list(
            tmp_path / "suppressions.json",
            [{"ein": OTHER_FUNDER, "roles": ["funder"], "source": "test"}],
        )
        m = stage(parquet_dir, tmp_path / "staging", suppressions_path=listing)
        published = tmp_path / "staging" / m.dataset_version / m.files[0].path
        funders = {
            e
            for (e,) in duckdb.sql(
                f"SELECT DISTINCT funder_ein FROM read_parquet('{published.as_posix()}')"
            ).fetchall()
        }
        assert OTHER_FUNDER not in funders
        assert FUNDER in funders
        # Two OTHER_FUNDER rows, including the unresolved recipient, leave with the funder.
        assert m.rows["total"] == 2
        assert m.suppressions["rows_excluded"] == 2

    def test_reported_ein_alone_is_enough_to_drop_a_recipient_row(
        self, parquet_dir: Path, tmp_path: Path
    ) -> None:
        extra = tmp_path / "parquet"
        write_shard(
            [
                _grant(
                    grant_id="e" * 32,
                    funder_ein=FUNDER,
                    recipient_ein_reported=SEEDED,
                    recipient_ein_resolved=None,
                    recipient_name_raw="JK BUSINESS DEVELOPMENT LLC",
                )
            ],
            extra,
            2024,
            0,
        )
        m = stage(parquet_dir, tmp_path / "staging")
        years = {f.filing_year: f.rows for f in m.files}
        # 2024 held only the suppressed reported EIN, so that year is not published.
        assert 2024 not in years
        assert m.suppressions["rows_excluded"] == 2


class TestSiteBuild:
    def test_suppressed_recipient_gets_no_payload_index_row_or_sitemap_entry(
        self, parquet_dir: Path, tmp_path: Path
    ) -> None:
        b = build_site(parquet_dir, None, tmp_path / "site")
        assert not (b.out_dir / "recipients" / f"{SEEDED}.json").exists()
        assert (b.out_dir / "recipients" / f"{OTHER_RECIPIENT}.json").exists()
        sql = "".join(
            p.read_text(encoding="utf-8") for p in sorted((b.out_dir / "d1").glob("*.sql"))
        )
        assert SEEDED not in sql
        with gzip.open(
            b.out_dir / "sitemaps" / "recipients-00001.xml.gz", "rt", encoding="utf-8"
        ) as fh:
            sitemap = fh.read()
        assert SEEDED not in sitemap
        funder = json.loads((b.out_dir / "funders" / f"{FUNDER}.json").read_text(encoding="utf-8"))
        assert all(g.get("recipient_ein") != SEEDED for g in funder["recent_grants"])
        assert all(r.get("ein") != SEEDED for r in funder["top_recipients"])
        manifest = json.loads((b.out_dir / "site-manifest.json").read_text(encoding="utf-8"))
        assert SEEDED in manifest["suppressions"]["recipient_eins"]

    def test_suppressed_funder_gets_no_page(self, parquet_dir: Path, tmp_path: Path) -> None:
        listing = _write_list(
            tmp_path / "suppressions.json",
            [{"ein": OTHER_FUNDER, "roles": ["funder"], "source": "test"}],
        )
        b = build_site(parquet_dir, None, tmp_path / "site", suppressions_path=listing)
        assert not (b.out_dir / "funders" / f"{OTHER_FUNDER}.json").exists()
        assert (b.out_dir / "funders" / f"{FUNDER}.json").exists()
        sql = "".join(
            p.read_text(encoding="utf-8") for p in sorted((b.out_dir / "d1").glob("*.sql"))
        )
        assert f"'{OTHER_FUNDER}'" not in sql
        with gzip.open(
            b.out_dir / "sitemaps" / "funders-00001.xml.gz", "rt", encoding="utf-8"
        ) as fh:
            sitemap = fh.read()
        assert OTHER_FUNDER not in sitemap
