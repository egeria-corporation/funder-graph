/**
 * The persistent suppression list, shared with the dataset pipeline.
 *
 * Publish and site build already drop these EINs from Parquet, payloads, D1, and
 * sitemaps. The Worker checks the same file so a suppressed entity still 404s if an
 * older index or a cached payload is still in place after a deploy.
 */

import list from "../../../data/overrides/suppressions.json";

type Role = "recipient" | "funder";

type Entry = {
  ein: string;
  roles: string[];
};

function canonical(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  if (digits.length !== 9 || digits === "000000000") return null;
  return digits;
}

function einsFor(role: Role): Set<string> {
  const eins = new Set<string>();
  for (const entry of list.entries as Entry[]) {
    if (!entry.roles.includes(role)) continue;
    const ein = canonical(entry.ein);
    if (ein) eins.add(ein);
  }
  return eins;
}

export const SUPPRESSED_RECIPIENTS = einsFor("recipient");
export const SUPPRESSED_FUNDERS = einsFor("funder");

export function isSuppressedRecipient(ein: string): boolean {
  return SUPPRESSED_RECIPIENTS.has(ein);
}

export function isSuppressedFunder(ein: string): boolean {
  return SUPPRESSED_FUNDERS.has(ein);
}

export function isSuppressedHit(ein: string, kind: string): boolean {
  if (kind === "funder") return isSuppressedFunder(ein);
  if (kind === "recipient") return isSuppressedRecipient(ein);
  return isSuppressedFunder(ein) || isSuppressedRecipient(ein);
}
