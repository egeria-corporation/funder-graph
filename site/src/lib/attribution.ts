/**
 * Paid-campaign attribution. Cached HTML always carries the organic defaults
 * (`utm_source=funders`). When a visit arrives with utm_* or a click id, a tiny
 * first-party script rewrites OpenGrants links and fills the Track form so GA4
 * on *.opengrants.io does not lose the paid source.
 */

export const PAID_ATTR_KEYS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "gclid",
  "li_fat_id",
  "fbclid",
] as const;

export type PaidAttrKey = (typeof PAID_ATTR_KEYS)[number];
export type PaidAttr = Partial<Record<PaidAttrKey, string>>;

const CLICK_IDS: PaidAttrKey[] = ["gclid", "li_fat_id", "fbclid"];

export function collectPaidParams(
  input: URLSearchParams | Record<string, string | undefined | null>,
): PaidAttr | null {
  const get = (key: string): string => {
    if (input instanceof URLSearchParams) return (input.get(key) ?? "").trim();
    return String(input[key] ?? "").trim();
  };
  const out: PaidAttr = {};
  let hit = false;
  for (const key of PAID_ATTR_KEYS) {
    const value = get(key).slice(0, 200);
    if (!value) continue;
    out[key] = value;
    hit = true;
  }
  return hit ? out : null;
}

export function paidParamsFromFormAndReferrer(form: FormData, referrer: string | null): PaidAttr {
  const fromForm: Record<string, string> = {};
  for (const key of PAID_ATTR_KEYS) {
    fromForm[key] = String(form.get(key) ?? "");
  }
  const collected = collectPaidParams(fromForm);
  if (collected) return collected;
  if (!referrer) return {};
  try {
    return collectPaidParams(new URL(referrer).searchParams) ?? {};
  } catch {
    return {};
  }
}

export function hasPaidAttribution(attr: PaidAttr | null | undefined): boolean {
  if (!attr) return false;
  if (CLICK_IDS.some((k) => attr[k])) return true;
  return Boolean(attr.utm_source || attr.utm_medium || attr.utm_campaign || attr.utm_term);
}

/** Apply paid params to an OpenGrants URL. Placement stays in utm_content and og_placement. */
export function applyPaidParams(href: string, attr: PaidAttr, placement: string): string {
  const url = new URL(href);
  if (attr.utm_source) url.searchParams.set("utm_source", attr.utm_source);
  if (attr.utm_medium) url.searchParams.set("utm_medium", attr.utm_medium);
  if (attr.utm_campaign) url.searchParams.set("utm_campaign", attr.utm_campaign);
  if (attr.utm_term) url.searchParams.set("utm_term", attr.utm_term);
  for (const key of CLICK_IDS) {
    if (attr[key]) url.searchParams.set(key, attr[key] as string);
  }
  const place = placement || url.searchParams.get("utm_content") || "";
  if (place) {
    url.searchParams.set("utm_content", place);
    url.searchParams.set("og_placement", place);
  }
  return url.toString();
}

export function appendPaidParams(path: string, attr: PaidAttr): string {
  const url = new URL(path, "https://funders.opengrants.io");
  for (const key of PAID_ATTR_KEYS) {
    if (key === "utm_content") continue;
    if (attr[key]) url.searchParams.set(key, attr[key] as string);
  }
  return `${url.pathname}${url.search}`;
}

/**
 * Injected on every HTML response, including when GA is off. Cached HTML stays free of
 * this script; the Worker adds it on the way out. No-ops when the visit has no paid params.
 */
export const PAID_ATTR_SCRIPT = `<script>(function(){var K=["utm_source","utm_medium","utm_campaign","utm_term","utm_content","gclid","li_fat_id","fbclid"];var S="og_paid_attr";function read(q){var o={},h=0;for(var i=0;i<K.length;i++){var v=(q.get(K[i])||"").trim();if(v){o[K[i]]=v.slice(0,200);h=1;}}return h?o:null;}var landed=read(new URLSearchParams(location.search));var attr=landed;try{if(landed)sessionStorage.setItem(S,JSON.stringify(landed));else attr=JSON.parse(sessionStorage.getItem(S)||"null");}catch(e){}if(!attr)return;if(!(attr.utm_source||attr.utm_medium||attr.utm_campaign||attr.utm_term||attr.gclid||attr.li_fat_id||attr.fbclid))return;var as=document.querySelectorAll('a[href*="opengrants.io"]');for(var i=0;i<as.length;i++){try{var a=as[i];var u=new URL(a.href);if(attr.utm_source)u.searchParams.set("utm_source",attr.utm_source);if(attr.utm_medium)u.searchParams.set("utm_medium",attr.utm_medium);if(attr.utm_campaign)u.searchParams.set("utm_campaign",attr.utm_campaign);if(attr.utm_term)u.searchParams.set("utm_term",attr.utm_term);if(attr.gclid)u.searchParams.set("gclid",attr.gclid);if(attr.li_fat_id)u.searchParams.set("li_fat_id",attr.li_fat_id);if(attr.fbclid)u.searchParams.set("fbclid",attr.fbclid);var p=a.getAttribute("data-og-placement")||u.searchParams.get("utm_content")||"";if(p){u.searchParams.set("utm_content",p);u.searchParams.set("og_placement",p);}a.href=u.toString();}catch(e){}}var fs=document.querySelectorAll("form.track-form");for(var j=0;j<fs.length;j++){for(var k=0;k<K.length;k++){if(!attr[K[k]]||K[k]==="utm_content")continue;var inp=fs[j].querySelector('input[name="'+K[k]+'"]');if(!inp){inp=document.createElement("input");inp.type="hidden";inp.name=K[k];fs[j].appendChild(inp);}inp.value=attr[K[k]];}}})();</script>`;
