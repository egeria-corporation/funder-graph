"""The persistent suppression list: EINs that must not survive a rebuild.

A privacy removal that lives only in a one-off delete comes back the next time the
pipeline republishes the IRS corpus. The list in ``data/overrides/suppressions.json``
is version-controlled, applied at publish and at site build, and checked again by the
Worker, so a suppressed organization stays gone.

Every entry carries a source, the same rule as the other override tables. A recipient
EIN drops grant rows whose reported or resolved recipient EIN matches. A funder EIN
drops every grant that funder filed. Roles are explicit: suppressing a recipient does
not hide that EIN if it also files as a funder, and the reverse.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path

DEFAULT_PATH = Path(__file__).resolve().parents[1] / "data" / "overrides" / "suppressions.json"

_DIGITS = re.compile(r"\D")
_ROLES = frozenset({"recipient", "funder"})


class SuppressionError(ValueError):
    """The suppression list is missing a required field or carries an invalid EIN."""


@dataclass(frozen=True)
class Suppression:
    ein: str
    roles: frozenset[str]
    source: str
    name: str | None = None
    reason: str | None = None


@dataclass(frozen=True)
class Suppressions:
    entries: tuple[Suppression, ...]

    @property
    def recipient_eins(self) -> frozenset[str]:
        return frozenset(e.ein for e in self.entries if "recipient" in e.roles)

    @property
    def funder_eins(self) -> frozenset[str]:
        return frozenset(e.ein for e in self.entries if "funder" in e.roles)

    def sql_predicate(self) -> str:
        """A DuckDB predicate that keeps rows the published dataset may include."""
        clauses: list[str] = []
        if self.funder_eins:
            clauses.append(f"funder_ein NOT IN ({_sql_in(self.funder_eins)})")
        if self.recipient_eins:
            listed = _sql_in(self.recipient_eins)
            clauses.append(
                f"(recipient_ein_resolved IS NULL OR recipient_ein_resolved NOT IN ({listed}))"
            )
            clauses.append(
                f"(recipient_ein_reported IS NULL OR recipient_ein_reported NOT IN ({listed}))"
            )
        return " AND ".join(clauses) if clauses else "TRUE"

    def summary(self) -> dict:
        return {
            "recipient_eins": sorted(self.recipient_eins),
            "funder_eins": sorted(self.funder_eins),
            "entries": len(self.entries),
        }


def canonical_ein(raw: str | None) -> str | None:
    if not raw:
        return None
    digits = _DIGITS.sub("", str(raw))
    if len(digits) != 9 or digits == "000000000":
        return None
    return digits


def _sql_in(eins: frozenset[str]) -> str:
    return ", ".join(f"'{ein}'" for ein in sorted(eins))


def load_suppressions(path: Path | None = None) -> Suppressions:
    """Load and validate the suppression list. A missing file is an empty list."""
    path = path or DEFAULT_PATH
    if not path.exists():
        # Fail closed on the committed list: a missing file must not republish a
        # suppressed EIN. A caller-supplied path that is absent is treated as empty
        # so tests can stage without one.
        if path == DEFAULT_PATH:
            raise SuppressionError(f"{path}: suppression list is missing")
        return Suppressions(())
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise SuppressionError(f"{path}: not valid JSON ({exc})") from exc
    rows = payload.get("entries") if isinstance(payload, dict) else payload
    if not isinstance(rows, list):
        raise SuppressionError(f"{path}: expected an object with an 'entries' array")
    entries: list[Suppression] = []
    seen: set[tuple[str, str]] = set()
    for i, row in enumerate(rows):
        if not isinstance(row, dict):
            raise SuppressionError(f"{path}: entry {i} is not an object")
        ein = canonical_ein(row.get("ein"))
        source = (row.get("source") or "").strip()
        roles_raw = row.get("roles")
        if not ein:
            raise SuppressionError(
                f"{path}: entry {i} needs a nine-digit EIN; got {row.get('ein')!r}"
            )
        if not source:
            raise SuppressionError(
                f"{path}: every suppression must carry a source; missing on {ein}"
            )
        if not isinstance(roles_raw, list) or not roles_raw:
            raise SuppressionError(f"{path}: {ein} needs a non-empty roles array")
        roles = frozenset(str(r).strip() for r in roles_raw)
        unknown = roles - _ROLES
        if unknown:
            raise SuppressionError(f"{path}: {ein} has unknown roles {sorted(unknown)}")
        for role in roles:
            key = (ein, role)
            if key in seen:
                raise SuppressionError(f"{path}: duplicate {role} suppression for {ein}")
            seen.add(key)
        entries.append(
            Suppression(
                ein=ein,
                roles=roles,
                source=source,
                name=(row.get("name") or None),
                reason=(row.get("reason") or None),
            )
        )
    return Suppressions(tuple(entries))
