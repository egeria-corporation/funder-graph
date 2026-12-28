# Overrides

Small, auditable tables applied around the automated matcher and at publish time. They are
meant to stay small: an entry belongs here only when it cannot be expressed as a rule, and
**every row carries a source** - the loader refuses a row without one.

## `name-aliases.csv`

Applied before blocking. A recipient whose normalized name equals `alias_normalized` is also
blocked and scored as if it were `canonical_normalized`, so "HARVARD UNIVERSITY" can reach
"PRESIDENT AND FELLOWS OF HARVARD COLLEGE". Try the BMF sort name first: most university and
hospital cases are already covered by it, and an alias here is only for the ones that are not.

| column | meaning |
|---|---|
| `alias_normalized` | the name as `normalize_name` produces it |
| `canonical_normalized` | the BMF legal name, normalized the same way |
| `source` | where the equivalence was verified (a BMF sort name, an IRS determination letter, the organization's own filing) |
| `note` | optional |

## `ein-corrections.csv`

Applied after matching. A tuple of `(recipient_name_normalized, state, zip5)` - empty `state`
or `zip5` means the recipient's value is also empty, not a wildcard - is assigned `ein`
outright, published with `recipient_ein_source = manual_correction`, tier A, confidence 1.00.

| column | meaning |
|---|---|
| `recipient_name_normalized` | as `normalize_name` produces it |
| `state`, `zip5` | the recipient tuple's values, or empty |
| `ein` | nine digits |
| `source` | how the EIN was verified, specifically enough for someone else to repeat it |
| `note` | optional |

## `suppressions.json`

Applied at publish and at site build, and checked again by the Worker. A suppressed EIN
stays gone across rebuilds: a one-off delete from a published Parquet file would return
the next time the IRS corpus is republished.

Roles are explicit. `recipient` drops every grant row whose reported or resolved recipient
EIN matches, and the recipient gets no page, search hit, or sitemap entry. `funder` drops
every grant that EIN filed, and the funder gets no page. An EIN listed only as a recipient
can still appear as a funder if it files.

| field | meaning |
|---|---|
| `ein` | nine digits, with or without a dash |
| `roles` | `recipient`, `funder`, or both |
| `source` | why the EIN is suppressed, specifically enough to audit (a privacy request id) |
| `name` | optional, for humans reading the list |
| `reason` | optional |
