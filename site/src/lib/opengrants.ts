/**
 * Outbound OpenGrants URLs, always tagged so a visit from this site is attributable.
 *
 * Historical 990 pages and live opportunity search are different products. These helpers
 * keep the handoff explicit: same UTM scheme everywhere, a campaign per surface, and a
 * content tag per link. Search itself is free and does not require an account.
 */

export const OPENGRANTS_HOME = "https://opengrants.io";
export const OPENGRANTS_GRANTS = "https://ops.opengrants.io/grants";
export const OPENGRANTS_FUNDERS = "https://ops.opengrants.io/funders";
export const OPENGRANTS_SIGNIN = "https://ops.opengrants.io/signin";
export const OPENGRANTS_SIGNUP_DEFAULT = "https://ops.opengrants.io/";

export type OpenGrantsCampaign =
  | "footer"
  | "funder"
  | "recipient"
  | "about"
  | "data"
  | "siblings"
  | "track"
  | "open-grants"
  | "badge";

export function openGrantsUrl(
  base: string,
  campaign: OpenGrantsCampaign,
  content: string,
  extra: Record<string, string> = {},
): string {
  const url = new URL(base);
  for (const [key, value] of Object.entries(extra)) {
    if (value) url.searchParams.set(key, value);
  }
  url.searchParams.set("utm_source", "funders");
  url.searchParams.set("utm_medium", "referral");
  url.searchParams.set("utm_campaign", campaign);
  url.searchParams.set("utm_content", content);
  return url.toString();
}

export function openGrantsHome(campaign: OpenGrantsCampaign, content: string): string {
  return openGrantsUrl(`${OPENGRANTS_HOME}/`, campaign, content);
}

export function openGrantsGrantSearch(
  query: string,
  campaign: OpenGrantsCampaign,
  content: string,
): string {
  return openGrantsUrl(OPENGRANTS_GRANTS, campaign, content, { search: query });
}

export function openGrantsFunderSearch(
  query: string,
  campaign: OpenGrantsCampaign,
  content: string,
): string {
  return openGrantsUrl(OPENGRANTS_FUNDERS, campaign, content, { search: query });
}

export function openGrantsGrant(
  slug: string,
  campaign: OpenGrantsCampaign,
  content: string,
): string {
  return openGrantsUrl(`${OPENGRANTS_GRANTS}/${encodeURIComponent(slug)}`, campaign, content);
}

export function openGrantsFunder(
  slug: string,
  campaign: OpenGrantsCampaign,
  content: string,
): string {
  return openGrantsUrl(`${OPENGRANTS_FUNDERS}/${encodeURIComponent(slug)}`, campaign, content);
}

export function openGrantsSignup(base: string, ein: string, content: string): string {
  const root = (base || OPENGRANTS_SIGNUP_DEFAULT).trim() || OPENGRANTS_SIGNUP_DEFAULT;
  return openGrantsUrl(root, "track", content, { funder_ein: ein });
}
