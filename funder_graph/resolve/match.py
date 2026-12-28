"""Entity resolution: a recipient string to an EIN, with a tier and a confidence that mean something.

The recipient of a 990-PF grant is a name and, usually, a mailing address; the EIN is rarely
reported. Resolution turns those strings into graph edges, and it is where the dataset's
credibility is won or lost, so every rule here is the build spec's rule (section 7), with its
exact confidence bands, and a resolved EIN never leaves this module without a tier.

The shape:

* ``block`` - one SQL pass over the ``bmf`` table returns, per distinct recipient tuple, every
  BMF row surviving any of the blocking keys (exact normalized name, exact sort name, a
  configured alias, state + first token, ZIP5 + first token, state + phonetic key). The
  candidates carry DuckDB's own Jaro-Winkler against both the legal and the sort name, and are
  prefiltered at the probable threshold, so Python never scores a whole block. The blocks are
  smaller than feared: in the 2026-08 BMF the largest state + first-token bucket is 5,815 rows
  (IA, "PEO"), and "AMERICAN" alone is 33,642 rows nationwide.
* ``resolve_one`` - a pure function from one recipient and its candidates to a ``Resolution``.
  This is the whole of the tier logic and it is what the tests exercise.

Two rules the spec singles out are load-bearing and easy to get wrong:

* Ambiguity resolves to U, never to the top candidate. Two candidates within
  ``AMBIGUITY_MARGIN`` of each other is an unknown, not a 51/49 call; a fuzzy (tier D) match
  with any second candidate at all is likewise unknown.
* Chapter organizations (Boys and Girls Club, United Way, ...) need geography. Without ZIP5 or
  city agreement they are capped at tier C and at the middle of its band.

Address disagreement is weak negative evidence only - BMF addresses are often a lawyer, an
accountant, or a lockbox - so it lowers confidence within a band and never vetoes a match.
"""

from __future__ import annotations

import csv
import re
from dataclasses import dataclass, replace
from pathlib import Path

import duckdb
import pyarrow as pa

from funder_graph.resolve.bmf import first_token
from funder_graph.resolve.normalize import is_chapter_organization
from funder_graph.resolve.phonetic import phonetic_key

# The bands, verbatim from the spec's tier table.
TIER_A_VERIFIED = 1.00
TIER_A_UNVERIFIED = 0.95
TIER_B_FLOOR, TIER_B_CEIL = 0.90, 0.94
TIER_C_FLOOR, TIER_C_CEIL = 0.75, 0.89
TIER_D_FLOOR, TIER_D_CEIL = 0.50, 0.74
AMBIGUITY_MARGIN = 0.03

# Jaro-Winkler thresholds. JW_STRONG is the spec's ("Jaro-Winkler >= 0.94 on normalized name with
# matching ZIP5"). JW_PROBABLE is ours: the floor below which a fuzzy in-state match is not
# offered even as a guess. The blocking query prefilters at it.
JW_STRONG = 0.94
JW_PROBABLE = 0.90
# Candidates kept per recipient after the prefilter, best name similarity first. Chapter-style
# names ("AMERICAN LEGION POST ...", "ROTARY CLUB OF ...", PTAs) clear 0.90 against hundreds of
# BMF rows in a state; the first full run materialized every one of them for 1.74 million
# tuples and reached 10 GB before scoring anything. The scorer's geographic bonuses total at
# most 0.09, so a candidate outside the top fifty by name could overtake the best only when
# fifty others sit within 0.09 of it - which is exactly the ambiguity the tier rules refuse.
CANDIDATE_CAP = 50

# Within-band adjustments. Agreement is strong positive evidence; disagreement is weak negative
# evidence and only ever moves confidence within a band.
_CITY_AGREES = 0.05
_RAW_NAME_EXACT = 0.04
_ZIP_CONFLICT = -0.03
_CITY_CONFLICT = -0.02
_CHAPTER_CAP = 0.80

SOURCE_BY_TIER = {"B": "bmf_deterministic", "C": "bmf_strong", "D": "bmf_probable"}

_NON_ALNUM = re.compile(r"[^A-Z0-9]+")
_DIGITS = re.compile(r"\D")


@dataclass(frozen=True)
class Recipient:
    """One distinct recipient tuple, resolved once however many rows carry it."""

    name_normalized: str
    name_raw: str | None = None
    city: str | None = None
    state: str | None = None
    zip5: str | None = None
    ein_reported: str | None = None
    recipient_type: str = "organization"
    alias: str | None = None  # canonical normalized name from data/overrides/name-aliases.csv


@dataclass(frozen=True)
class Candidate:
    """A BMF row that survived a block, with its best Jaro-Winkler against the recipient."""

    ein: str
    name: str
    sort_name: str | None
    name_normalized: str
    sort_name_normalized: str | None
    city: str | None
    state: str | None
    zip5: str | None
    subsection: str | None
    ntee_cd: str | None
    sim: float
    group_exemption: str | None = None
    affiliation: str | None = None
    # Jaro-Winkler against the legal name (and alias) only, without SORT_NAME. None = use sim.
    sim_legal: float | None = None

    @property
    def sort_name_is_own(self) -> bool:
        """SORT_NAME that is just the org's own name (a church filed under a denomination's
        group ruling: 'COLUMBIA GROVE COVENANT CHURCH WENATCHEE WA' / SORT_NAME 'COLUMBIA GROVE
        COVENANT CHURCH'), judged by the recipient's JW against the legal name."""
        return self.sim_legal is not None and self.sim_legal >= JW_PROBABLE

    @property
    def host_label(self) -> bool:
        """A chapter whose SORT_NAME names something else, usually the host institution."""
        return self.is_subordinate and not self.sort_name_is_own

    @property
    def is_subordinate(self) -> bool:
        """A group-exemption subordinate (chapter); its BMF SORT_NAME is usually the host
        institution or chapter label (e.g. ACM's UW chapter: SORT_NAME 'UNIVERSITY OF WASHINGTON')."""
        return self.affiliation == "9" or (self.group_exemption or "0000").strip("0") != ""


@dataclass(frozen=True)
class Resolution:
    ein: str | None
    source: str
    confidence: float | None
    tier: str
    method: str | None
    bmf_name: str | None = None
    ntee_code: str | None = None
    subsection_code: str | None = None


@dataclass(frozen=True)
class MatchOptions:
    """OG-0004 switches, each separately measurable. ``LEGACY`` reproduces 2026.09.0 logic."""

    refuse_chapter_sortname: bool = True  # exact hit on a chapter's SORT_NAME only is refused
    gov_keep_reported: bool = True  # (a) government type is checked after the reported EIN
    downgrade_standalone_sortname: bool = True  # (b) standalone SORT_NAME-only: one tier down
    chapter_jw_legal_only: bool = True  # (c) chapter JW ignores SORT_NAME
    # When the recipient name is some chapter's SORT_NAME it is a host-institution label
    # ("SAN JOSE STATE UNIV"): only an exact legal-name match may resolve it. Without this,
    # refusing the chapters unmasks a standalone org filed in care of the same host, or a
    # fuzzy "... FOUNDATION" that the chapters used to make ambiguous.
    host_label_guard: bool = True
    # A government recipient without a reported EIN may still resolve on an exact match of its
    # own BMF *legal* name (public universities that hold IRS rulings: "REGENTS OF THE UNIVERSITY
    # OF MICHIGAN" 38-6006309). Fuzzy and SORT_NAME matches stay refused.
    # On by default (OG-0004, approved 2026-10-30): governments are matched only on an exact
    # BMF legal-name match.
    gov_exact_legal: bool = True


DEFAULT_OPTIONS = MatchOptions()
LEGACY = MatchOptions(False, False, False, False, False, False)

UNRESOLVED = Resolution(None, "unresolved", None, "U", None)


def unresolved(method: str) -> Resolution:
    return replace(UNRESOLVED, method=method)


@dataclass(frozen=True)
class Correction:
    ein: str
    source: str
    note: str | None


def valid_ein(raw: str | None) -> str | None:
    """Nine digits after stripping punctuation, not all zeros; else None."""
    if not raw:
        return None
    digits = _DIGITS.sub("", raw)
    if len(digits) != 9 or digits == "000000000":
        return None
    return digits


def _squash(text: str | None) -> str:
    return _NON_ALNUM.sub("", (text or "").upper())


def _clamp(value: float, floor: float, ceil: float) -> float:
    return round(min(max(value, floor), ceil), 2)


@dataclass(frozen=True)
class _Scored:
    candidate: Candidate
    tier: str
    confidence: float
    method: str


def _downgrade(s: _Scored) -> _Scored:
    """(b) One step down the ladder B -> C -> D, with a confidence cut; D stays D, lower."""
    if s.tier == "B":
        tier, conf = "C", _clamp(s.confidence - 0.10, TIER_C_FLOOR, TIER_C_CEIL)
    elif s.tier == "C":
        tier, conf = "D", _clamp(s.confidence - 0.15, TIER_D_FLOOR, TIER_D_CEIL)
    else:
        tier, conf = "D", _clamp(s.confidence - 0.05, TIER_D_FLOOR, TIER_D_CEIL)
    return replace(s, tier=tier, confidence=conf, method=s.method + "+sortname_downgraded")


def _score(r: Recipient, c: Candidate, opts: MatchOptions = DEFAULT_OPTIONS) -> _Scored | None:
    s = _score_raw(r, c, opts)
    if (
        s is not None
        and opts.downgrade_standalone_sortname
        and _sort_only(r, c)
        and not c.host_label
        and "exact" in s.method
    ):
        s = _downgrade(s)
    return s


def _sort_only(r: Recipient, c: Candidate) -> bool:
    legal = r.name_normalized == c.name_normalized or (
        r.alias is not None and r.alias == c.name_normalized
    )
    return (
        not legal
        and c.sort_name_normalized is not None
        and (r.name_normalized == c.sort_name_normalized or r.alias == c.sort_name_normalized)
    )


def _score_raw(r: Recipient, c: Candidate, opts: MatchOptions) -> _Scored | None:
    """The tier and confidence one candidate earns against one recipient, or None."""
    if r.state and c.state and r.state != c.state:
        return None
    sort_only = _sort_only(r, c)
    legal = not sort_only and (
        r.name_normalized in (c.name_normalized, c.sort_name_normalized)
        or (r.alias is not None and r.alias in (c.name_normalized, c.sort_name_normalized))
    )
    # OG-0004: an exact hit on SORT_NAME alone is not a name match. For subordinates it is the
    # host institution (ACM's UW chapter: SORT_NAME "UNIVERSITY OF WASHINGTON"), so it is
    # refused. For an independent org SORT_NAME is a real DBA (Harvard) and still counts.
    if sort_only and c.host_label and opts.refuse_chapter_sortname:
        return None
    exact = legal or sort_only
    sim = c.sim
    if opts.chapter_jw_legal_only and c.is_subordinate and c.sim_legal is not None:
        sim = c.sim_legal
    zip_agree = bool(r.zip5 and c.zip5 and r.zip5 == c.zip5)
    zip_conflict = bool(r.zip5 and c.zip5 and r.zip5 != c.zip5)
    city_agree = bool(r.city and c.city and _squash(r.city) == _squash(c.city))
    city_conflict = bool(r.city and c.city and not city_agree)
    raw_exact = bool(r.name_raw and _squash(r.name_raw) == _squash(c.name))
    in_state = bool(r.state and c.state)

    if exact and zip_agree and in_state:
        conf = TIER_B_FLOOR + (0.02 if city_agree else 0.0) + (0.02 if raw_exact else 0.0)
        return _Scored(c, "B", _clamp(conf, TIER_B_FLOOR, TIER_B_CEIL), "name_zip5_state_exact")
    if exact and in_state:
        conf = 0.80
        conf += _CITY_AGREES if city_agree else 0.0
        conf += _RAW_NAME_EXACT if raw_exact else 0.0
        conf += _ZIP_CONFLICT if zip_conflict else 0.0
        conf += _CITY_CONFLICT if city_conflict else 0.0
        return _Scored(c, "C", _clamp(conf, TIER_C_FLOOR, TIER_C_CEIL), "name_state_exact")
    if exact:
        # No state on either side: an exact name alone is a guess with a number attached.
        conf = 0.70 + (_ZIP_CONFLICT if zip_conflict else 0.0)
        return _Scored(c, "D", _clamp(conf, TIER_D_FLOOR, TIER_D_CEIL), "name_exact_no_state")
    if sim >= JW_STRONG and zip_agree and in_state:
        span = (sim - JW_STRONG) / (1.0 - JW_STRONG)
        conf = TIER_C_FLOOR + span * 0.08 + (0.06 if city_agree else 0.0)
        return _Scored(c, "C", _clamp(conf, TIER_C_FLOOR, TIER_C_CEIL), "name_jw_zip5")
    if sim >= JW_PROBABLE and in_state:
        span = (sim - JW_PROBABLE) / (1.0 - JW_PROBABLE)
        conf = TIER_D_FLOOR + span * 0.24
        conf += _ZIP_CONFLICT if zip_conflict else 0.0
        conf += _CITY_CONFLICT if city_conflict else 0.0
        return _Scored(c, "D", _clamp(conf, TIER_D_FLOOR, TIER_D_CEIL), "name_jw_state")
    return None


def _chapter_cap(r: Recipient, s: _Scored) -> _Scored:
    """Chapter organizations without ZIP5 or city agreement: at most tier C, mid-band."""
    if not is_chapter_organization(r.name_normalized):
        return s
    c = s.candidate
    zip_agree = bool(r.zip5 and c.zip5 and r.zip5 == c.zip5)
    city_agree = bool(r.city and c.city and _squash(r.city) == _squash(c.city))
    if zip_agree or city_agree:
        return s
    if s.tier == "B" or (s.tier == "C" and s.confidence > _CHAPTER_CAP):
        return replace(s, tier="C", confidence=_CHAPTER_CAP, method=s.method + "+chapter_capped")
    return s


def _from_candidate(
    c: Candidate, source: str, confidence: float, tier: str, method: str
) -> Resolution:
    return Resolution(
        ein=c.ein,
        source=source,
        confidence=confidence,
        tier=tier,
        method=method,
        bmf_name=c.name,
        ntee_code=c.ntee_cd,
        subsection_code=c.subsection,
    )


def resolve_one(
    r: Recipient,
    candidates: list[Candidate],
    *,
    reported: Candidate | None = None,
    revoked: bool = False,
    opts: MatchOptions = DEFAULT_OPTIONS,
) -> Resolution:
    """Resolve one recipient tuple.

    ``reported`` is the BMF row for the recipient's reported EIN when it exists; ``revoked`` says
    the reported EIN appears on the Automatic Revocation list. Pure: no I/O.
    """
    # (a) A reported EIN is used as-is even for a government recipient (OG-0004); only an
    # individual is skipped before it. Government rows without one are left unresolved below.
    skip_first = ("individual",) if opts.gov_keep_reported else ("individual", "government")
    if r.recipient_type in skip_first:
        return unresolved(f"recipient_type_{r.recipient_type}")

    ein = valid_ein(r.ein_reported)
    if ein:
        if reported is not None and reported.ein == ein:
            return _from_candidate(
                reported, "reported_verified", TIER_A_VERIFIED, "A", "reported_ein_in_bmf"
            )
        method = "reported_ein_revoked" if revoked else "reported_ein_not_in_bmf"
        return Resolution(ein, "reported_unverified", TIER_A_UNVERIFIED, "A", method)

    if r.recipient_type == "government":
        if not opts.gov_exact_legal:
            return unresolved("recipient_type_government")
        names = {r.name_normalized, r.alias}
        candidates = [c for c in candidates if c.name_normalized in names]
        if not candidates:
            return unresolved("recipient_type_government")

    if not r.name_normalized or not candidates:
        return unresolved("no_candidates")

    scored = [s for s in (_score(r, c, opts) for c in candidates) if s is not None]
    if opts.host_label_guard and any(c.host_label and _sort_only(r, c) for c in candidates):
        legal_names = {r.name_normalized, r.alias}
        scored = [s for s in scored if s.candidate.name_normalized in legal_names]
        if not scored:
            return unresolved("host_institution_label")
    scored = [_chapter_cap(r, s) for s in scored]
    if not scored:
        return unresolved("no_candidate_above_threshold")
    scored.sort(key=lambda s: (-s.confidence, s.candidate.ein))

    top = scored[0]
    if len(scored) > 1:
        runner_up = scored[1]
        if top.confidence - runner_up.confidence < AMBIGUITY_MARGIN:
            return unresolved(f"ambiguous_{len(scored)}_candidates")
        if top.tier == "D":
            return unresolved("probable_not_unique")
    method = top.method + ("+government_legal_name" if r.recipient_type == "government" else "")
    return _from_candidate(
        top.candidate, SOURCE_BY_TIER[top.tier], top.confidence, top.tier, method
    )


# --- overrides -----------------------------------------------------------------------------


def load_aliases(path: Path) -> dict[str, str]:
    """``alias_normalized -> canonical_normalized`` from data/overrides/name-aliases.csv."""
    if not path.exists():
        return {}
    with path.open(encoding="utf-8", newline="") as handle:
        rows = list(csv.DictReader(handle))
    aliases = {}
    for row in rows:
        if not row.get("source"):
            raise ValueError(f"{path}: every alias row must carry a source; missing on {row!r}")
        aliases[row["alias_normalized"].strip()] = row["canonical_normalized"].strip()
    return aliases


def load_corrections(path: Path) -> dict[tuple[str, str | None, str | None], Correction]:
    """``(name_normalized, state, zip5) -> Correction`` from data/overrides/ein-corrections.csv."""
    if not path.exists():
        return {}
    with path.open(encoding="utf-8", newline="") as handle:
        rows = list(csv.DictReader(handle))
    corrections = {}
    for row in rows:
        ein = valid_ein(row.get("ein"))
        if not ein or not row.get("source"):
            raise ValueError(f"{path}: a correction needs a valid EIN and a source; got {row!r}")
        key = (
            row["recipient_name_normalized"].strip(),
            row.get("state", "").strip() or None,
            row.get("zip5", "").strip() or None,
        )
        corrections[key] = Correction(ein, row["source"].strip(), row.get("note") or None)
    return corrections


def apply_correction(
    r: Recipient, resolution: Resolution, corrections, bmf_row: Candidate | None
) -> Resolution:
    """A manual correction outranks the automated result and is published as its own source."""
    correction = corrections.get((r.name_normalized, r.state, r.zip5))
    if correction is None:
        return resolution
    return Resolution(
        ein=correction.ein,
        source="manual_correction",
        confidence=TIER_A_VERIFIED,
        tier="A",
        method="manual_correction",
        bmf_name=bmf_row.name if bmf_row else None,
        ntee_code=bmf_row.ntee_cd if bmf_row else None,
        subsection_code=bmf_row.subsection if bmf_row else None,
    )


# --- blocking ------------------------------------------------------------------------------

_RECIPIENT_SCHEMA = pa.schema(
    [
        ("idx", pa.int64()),
        ("name_normalized", pa.string()),
        ("alias", pa.string()),
        ("first_token", pa.string()),
        ("phonetic", pa.string()),
        ("state", pa.string()),
        ("zip5", pa.string()),
        ("ein_reported", pa.string()),
    ]
)

_CANDIDATE_COLUMNS = (
    "b.ein, b.name, b.sort_name, b.name_normalized, b.sort_name_normalized, "
    "b.city, b.state, b.zip5, b.subsection, b.ntee_cd, b.group_exemption, b.affiliation"
)

_SIM = (
    "GREATEST(jaro_winkler_similarity(r.name_normalized, b.name_normalized), "
    "COALESCE(jaro_winkler_similarity(r.name_normalized, b.sort_name_normalized), 0.0), "
    "COALESCE(jaro_winkler_similarity(r.alias, b.name_normalized), 0.0))"
)
_SIM_LEGAL = (
    "GREATEST(jaro_winkler_similarity(r.name_normalized, b.name_normalized), "
    "COALESCE(jaro_winkler_similarity(r.alias, b.name_normalized), 0.0))"
)

_BLOCKS = (
    "b.name_normalized = r.name_normalized",
    "b.sort_name_normalized = r.name_normalized",
    "b.name_normalized = r.alias",
    "b.state = r.state AND b.first_token = r.first_token",
    "b.zip5 = r.zip5 AND b.first_token = r.first_token",
    "b.state = r.state AND b.phonetic = r.phonetic",
)


def _block_sql() -> str:
    unions = " UNION ".join(
        f"SELECT r.idx, {_CANDIDATE_COLUMNS}, {_SIM} AS sim, {_SIM_LEGAL} AS sim_legal FROM rcpt r JOIN bmf b ON {on}"
        for on in _BLOCKS
    )
    return (
        f"SELECT * FROM ({unions}) WHERE sim >= {JW_PROBABLE} "
        f"QUALIFY row_number() OVER (PARTITION BY idx ORDER BY sim DESC, ein) <= {CANDIDATE_CAP} "
        "ORDER BY idx, ein"
    )


def recipients_table(recipients: list[Recipient]) -> pa.Table:
    return pa.Table.from_pylist(
        [
            {
                "idx": i,
                "name_normalized": r.name_normalized,
                "alias": r.alias,
                "first_token": first_token(r.name_normalized),
                "phonetic": phonetic_key(r.name_normalized),
                "state": r.state,
                "zip5": r.zip5,
                "ein_reported": valid_ein(r.ein_reported),
            }
            for i, r in enumerate(recipients)
        ],
        schema=_RECIPIENT_SCHEMA,
    )


def _candidate(row: tuple) -> Candidate:
    # row: idx, 10 BMF columns, group_exemption, affiliation, sim, sim_legal
    return Candidate(
        *row[1:11],
        sim=float(row[13]),
        group_exemption=row[11],
        affiliation=row[12],
        sim_legal=float(row[14]),
    )


def block(
    conn: duckdb.DuckDBPyConnection, recipients: list[Recipient]
) -> tuple[dict[int, list[Candidate]], dict[int, Candidate]]:
    """Candidates per recipient index, and the BMF row for each valid reported EIN."""
    if not recipients:
        return {}, {}
    conn.register("rcpt", recipients_table(recipients))
    try:
        by_idx: dict[int, list[Candidate]] = {}
        for row in conn.execute(_block_sql()).fetchall():
            by_idx.setdefault(row[0], []).append(_candidate(row))
        reported: dict[int, Candidate] = {}
        rows = conn.execute(
            f"SELECT r.idx, {_CANDIDATE_COLUMNS}, 1.0 AS sim, 1.0 AS sim_legal FROM rcpt r "
            "JOIN bmf b ON b.ein = r.ein_reported WHERE r.ein_reported IS NOT NULL"
        ).fetchall()
        for row in rows:
            reported[row[0]] = _candidate(row)
    finally:
        conn.unregister("rcpt")
    return by_idx, reported


def resolve_all(
    conn: duckdb.DuckDBPyConnection,
    recipients: list[Recipient],
    *,
    corrections=None,
    revoked: set[str] | None = None,
    opts: MatchOptions = DEFAULT_OPTIONS,
) -> list[Resolution]:
    """Block once, then resolve each tuple; corrections applied last."""
    by_idx, reported = block(conn, recipients)
    corrections = corrections or {}
    revoked = revoked or set()
    out = []
    for i, r in enumerate(recipients):
        ein = valid_ein(r.ein_reported)
        resolution = resolve_one(
            r,
            by_idx.get(i, []),
            reported=reported.get(i),
            revoked=bool(ein and ein in revoked),
            opts=opts,
        )
        if corrections:
            resolution = apply_correction(r, resolution, corrections, None)
        out.append(resolution)
    return out
