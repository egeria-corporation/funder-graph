"""Fixture tests for scripts/build_ops_map.py. No database."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location(
    "build_ops_map", ROOT / "scripts" / "build_ops_map.py"
)
assert SPEC and SPEC.loader
ops = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(ops)

FIXTURE = ROOT / "tests" / "fixtures" / "ops_map"


def test_normalize_ein_pads_and_strips() -> None:
    assert ops.normalize_ein("94-2278431") == "942278431"
    assert ops.normalize_ein("42278431") == "042278431"
    assert ops.normalize_ein("") is None
    assert ops.normalize_ein("1234567890") is None


def test_build_ops_map_keeps_only_funder_graph_eins_and_open_grants() -> None:
    payload = json.loads((FIXTURE / "source.json").read_text(encoding="utf-8"))
    allowed = ops.load_ein_set(FIXTURE / "eins.txt")
    mapping = ops.build_ops_map(payload["funders"], payload["grants"], allowed)
    assert set(mapping) == {"942278431", "131684331"}
    packard = mapping["942278431"]
    assert packard["funder_slug"] == "david-and-lucile-packard-foundation"
    assert packard["open_grants"] == [
        {"slug": "packard-ocean-science", "title": "Ocean Science", "deadline": "2026-06-01"}
    ]
    assert mapping["131684331"]["open_grants"][0]["deadline"] is None
    assert "123456789" not in mapping
    assert "846725611" not in mapping  # merged_into is set


def test_cli_from_fixture_json(tmp_path: Path) -> None:
    out = tmp_path / "ops-map.json"
    rc = ops.main(
        [
            "--from-json",
            str(FIXTURE / "source.json"),
            "--eins-file",
            str(FIXTURE / "eins.txt"),
            "--out",
            str(out),
        ]
    )
    assert rc == 0
    written = json.loads(out.read_text(encoding="utf-8"))
    assert "942278431" in written
    assert written["942278431"]["funder_slug"] == "david-and-lucile-packard-foundation"
