# Changelog

All notable changes to `funder-graph` are documented here. This project follows [Semantic Versioning](https://semver.org/) and the [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) format.

## [Unreleased]

### Added
- Hosted site: three quiet conversion loops — a "track this funder" email follow (`POST /track`,
  D1 `follows`, confirmation page, HMAC unsubscribe), exact-EIN OpenGrants grant links from an
  optional R2 `ops-map.json` built by `scripts/build_ops_map.py`, and an embeddable recipient
  badge at `/badge/<ein>.svg`. GA4 events fire only when `GA_MEASUREMENT_ID` is set. Paid
  landings (`utm_*`, `gclid`, `li_fat_id`, `fbclid`) keep their attribution on OpenGrants
  click-throughs; organic visits still use `utm_source=funders`.
- Persistent suppression list at `data/overrides/suppressions.json`. Publish drops matching
  recipient and funder EINs from the Parquet and the manifest aggregates; the site build
  drops their payloads, D1 rows, and sitemap entries; the Worker returns 404 for those
  EINs. Seeded with recipient EIN `823479028` (JK Business Development LLC, OG-0018).

### Fixed (OG-0004, dataset 2026.10.0)
- Recipients were matched to IRS group-exemption chapters through the BMF sort name (for
  example a university matched to a student chapter). An exact hit on a chapter's SORT_NAME
  alone is now refused, a recipient name that is a chapter's host-institution label resolves
  only on an exact legal-name match, a standalone SORT_NAME-only match drops one tier, and
  chapter Jaro-Winkler uses the legal name only.
- Recipients listed as government on Part XV (or by name) are matched only on an exact BMF
  legal-name match (previously: governments were never matched), and a government
  recipient that reports an EIN keeps it.

### Added
- Hosted site: UTM-tagged OpenGrants links, an understated live-opportunity note on funder and
  recipient pages, optional GA4 / Cloudflare Web Analytics via `GA_MEASUREMENT_ID` and
  `CF_ANALYTICS_TOKEN`, `/favicon.ico`, word-safe meta descriptions, paginated recipient tables,
  and `/api/recipients/<ein>.json`.
- Milestone 4, entity resolution: the Business Master File loaded into the build state with
  the blocking keys precomputed (`build bmf`), and a matcher that resolves each distinct
  recipient tuple once against it with the build spec's exact tiers and confidence bands
  (`build resolve`). Ambiguity resolves to `U`, never to the top candidate; chapter
  organizations are capped at tier C without ZIP5 or city agreement; address disagreement
  lowers confidence within a band and never vetoes. Answers are remembered in
  `state.duckdb` so the monthly update re-resolves only what is new or still unresolved.
- `data/overrides/name-aliases.csv` and `data/overrides/ein-corrections.csv`, both requiring a
  source on every row; a correction is published as `recipient_ein_source =
  manual_correction`, a new value in that column's enumeration.
- `grantcheck` (the sibling repository's TEOS parsers) and `jellyfish` (the phonetic blocking
  key) as dependencies.
- `build eval`: the matcher scored on `tests/fixtures/matching/labeled_pairs.csv` with the
  per-tier precision targets from the build spec as gates (A 100%, B 99%, C 95%, D 80%),
  written to `build/reports/matching-eval.md`; it fails until the set holds 1,000
  hand-verified pairs. `build sample-for-labeling` draws the rows to verify, stratified
  across tiers.
- Milestone 1: package skeleton (`pyproject.toml`, `uv`, `ruff`, `pytest`, CI), the
  concordance loader, and the Part XV / Schedule I extractor. `funder-graph parse-filing`
  prints real grant rows from one real filing, mapped through the concordance.
- The IRS E-file Master Concordance File vendored at commit `d8266da9` (2026-08-23) under
  `data/concordance/`, including `F990-PF-FULL.CSV` and the 21 per-version XPath inventories
  from `03-versions/raw-mappings/`, with per-file SHA-256s in `data/upstream-pins.toml`.
- Seven real filing fixtures from the 2023 bulk posting, spanning `2020v4.0`, `2021v4.0`,
  `2021v4.2` and `2022v5.0`: organization recipients, a genuine set of individual recipients,
  organization names typed into the person slot, a foreign address, an aggregate placeholder
  row standing in for an attachment, a paid/approved-future pair, and a Schedule I filing.
- Aggregate-placeholder detection (`VARIOUS ORGANIZATIONS`, `SEE ATTACHED SCHEDULE`) feeding
  the missing-detail report, and organizational-token screening before any row is tagged an
  individual.
- Repository scaffolding: documentation, research dossier, and build prompts.

### Changed
- Published schema: added `match_method` (VARCHAR, nullable) after `match_tier`. The build
  spec's table carried it and entity resolution needs it to be auditable; the README's table
  had lagged. A test now parses the README table and asserts it equals the writer's columns.
- `docs/research/data-sources.md`: corrected against the real files. The IRS year directory
  listing returns 404 (enumerate the landing page instead); `SUB_DATE` is year-only in the 2023
  index; there is no per-filing URL anywhere; 990-PF lives in a separate concordance file; the
  concordance's `versions` annotations stop at 2016 while its XPaths match 2022 filings.
