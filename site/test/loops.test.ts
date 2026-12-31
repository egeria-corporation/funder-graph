/**
 * Soft-sell loops: track POST, confirmation, ops-map exact match, badge, analytics events.
 */

import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import app, { cacheKey, resetOpsMapCache } from "../src/index";
import { analyticsSnippet } from "../src/lib/analytics";
import {
  applyPaidParams,
  collectPaidParams,
  paidParamsFromFormAndReferrer,
} from "../src/lib/attribution";
import { badgeSnippet, badgeSvg } from "../src/lib/badge";
import {
  openGrantsFunder,
  openGrantsGrant,
  openGrantsGrantSearch,
  openGrantsSignup,
} from "../src/lib/opengrants";
import { parseOpsMap } from "../src/lib/opsmap";
import { type Env, resetPointerCache } from "../src/lib/store";
import { isSuppressedRecipient } from "../src/lib/suppressions";
import { mintUnsubscribeToken } from "../src/lib/track";
import type { FunderPayload, RecipientPayload } from "../src/lib/types";
import { Funder } from "../src/views/funder";
import { APPROVED_OPEN_COUNT } from "../src/views/loops";
import { Recipient } from "../src/views/recipient";

const payload = JSON.parse(
  readFileSync(new URL("./fixtures/funder.json", import.meta.url), "utf-8"),
) as FunderPayload;

const ORIGIN = "https://funders.opengrants.io";

type FollowRow = {
  email: string;
  ein: string;
  role: string;
  page_path: string;
};

function html(node: unknown): string {
  return String(node);
}

function href(url: string): string {
  return url.replace(/&/g, "&amp;");
}

const recipient: RecipientPayload = {
  ein: "363673599",
  name: "FEEDING AMERICA",
  city: "CHICAGO",
  state: "IL",
  ntee_code: "K31",
  subsection_code: "03",
  totals: {
    received_usd: 1000,
    grant_count: 2,
    funder_count: 12,
    approved_future_usd: 0,
    first_tax_year: 2022,
    last_tax_year: 2024,
  },
  funders: [
    {
      funder_ein: "846725611",
      funder_name: "BRODERICK CHARITABLE FOUNDATION TRUST",
      funder_state: "IA",
      paid_usd: 1000,
      count: 2,
      last_tax_year: 2024,
      tiers: "A",
    },
  ],
  recent_grants: [],
  dataset_version: "2026.09.0",
  built_at: "2026-09-02T18:32:09+00:00",
};

function memoryEnv(
  opts: {
    follows?: FollowRow[];
    opsMap?: unknown;
    suppressions?: unknown;
    funder?: boolean;
    recipient?: boolean;
  } = {},
): { env: Env; follows: FollowRow[] } {
  const follows = opts.follows ?? [];
  const funderRow = {
    ein: payload.ein,
    name: payload.name,
    payload_key: `funders/${payload.ein}.json`,
    is_chunked: 0,
  };
  const recipientRow = {
    ein: recipient.ein,
    name: recipient.name,
    funder_count: recipient.totals.funder_count,
    payload_key: `recipients/${recipient.ein}.json`,
  };
  const DB = {
    prepare: (sql: string) => {
      const binds: unknown[] = [];
      const stmt = {
        bind: (...args: unknown[]) => {
          binds.push(...args);
          return stmt;
        },
        first: async () => {
          if (sql.includes("FROM funders")) {
            return opts.funder === false ? null : binds[0] === payload.ein ? funderRow : null;
          }
          if (sql.includes("FROM recipients")) {
            return opts.recipient === false
              ? null
              : binds[0] === recipient.ein
                ? recipientRow
                : null;
          }
          if (sql.includes("FROM follows")) {
            return follows.find((f) => f.email === binds[0] && f.ein === binds[1]) ?? null;
          }
          if (sql.includes("dataset_vintage")) return { version: "2026.09.0" };
          return null;
        },
        run: async () => {
          if (sql.startsWith("INSERT INTO follows")) {
            follows.push({
              email: String(binds[0]),
              ein: String(binds[1]),
              role: String(binds[2]),
              page_path: String(binds[3]),
            });
          }
          if (sql.startsWith("DELETE FROM follows")) {
            const i = follows.findIndex((f) => f.email === binds[0] && f.ein === binds[1]);
            if (i >= 0) follows.splice(i, 1);
          }
          return { success: true };
        },
        all: async () => ({ results: [] }),
      };
      return stmt;
    },
  };
  const DATA = {
    get: async (key: string) => {
      if (key.endsWith("/ops-map.json") && opts.opsMap) {
        return { json: async () => opts.opsMap };
      }
      if (key.endsWith("/suppressions.json") && opts.suppressions) {
        return { json: async () => opts.suppressions };
      }
      if (key.endsWith(`/funders/${payload.ein}.json`)) {
        return { json: async () => payload };
      }
      if (key.endsWith(`/recipients/${recipient.ein}.json`)) {
        return { json: async () => recipient };
      }
      return null;
    },
  };
  const env = {
    DATA: DATA as unknown as R2Bucket,
    DB: DB as unknown as D1Database,
    VINTAGE: { get: async () => "2026.09.0" } as unknown as KVNamespace,
    SITE_ORIGIN: ORIGIN,
    DATA_PREFIX: "funder-graph",
    PAYLOAD_BASE_URL: "",
    OPENGRANTS_SIGNUP_URL: "https://ops.opengrants.io/",
  } as Env;
  return { env, follows };
}

const cacheStore = new Map<string, Response>();

function installCaches() {
  cacheStore.clear();
  (globalThis as unknown as { caches: unknown }).caches = {
    default: {
      match: async (req: Request) => cacheStore.get(req.url)?.clone(),
      put: async (req: Request, res: Response) => {
        cacheStore.set(req.url, res.clone());
      },
    },
  };
}

const ctx = {
  waitUntil: (_p: Promise<unknown>) => undefined,
  passThroughOnException: () => undefined,
  props: {},
} as unknown as ExecutionContext;

beforeEach(() => {
  resetPointerCache();
  resetOpsMapCache();
  installCaches();
});

describe("track this funder", () => {
  it("renders a compact card on the funder page and a smaller one on the recipient page", () => {
    const funder = html(
      Funder({ payload, canonical: `${ORIGIN}/funders/${payload.ein}`, origin: ORIGIN }),
    );
    expect(funder).toContain(
      "Get an email when Broderick Charitable Foundation Trust posts an open grant",
    );
    expect(funder).toContain('action="/track"');
    expect(funder).toContain('href="/about#privacy"');
    expect(funder).not.toContain("ada@example.org");
    const rec = html(
      Recipient({
        payload: recipient,
        canonical: `${ORIGIN}/recipients/${recipient.ein}`,
        origin: ORIGIN,
      }),
    );
    expect(rec).toContain("Track funders like the ones who fund Feeding America");
    expect(rec).toContain('class="track compact"');
  });

  it("rejects an invalid email and ignores a filled honeypot without writing", async () => {
    const { env, follows } = memoryEnv();
    const bad = await app.request(
      "/track",
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "email=not-an-email&ein=846725611&role=funder&page_path=/funders/846725611",
      },
      env,
      ctx,
    );
    expect(bad.status).toBe(400);
    expect(bad.headers.get("cache-control")).toBe("no-store");
    expect(follows).toHaveLength(0);

    const honey = await app.request(
      "/track",
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "email=ok@example.org&ein=846725611&role=funder&website=http://spam.test",
      },
      env,
      ctx,
    );
    expect(honey.status).toBe(303);
    expect(follows).toHaveLength(0);
  });

  it("stores a follow, treats a duplicate as success, and never caches the POST", async () => {
    const { env, follows } = memoryEnv();
    const body = "email=Ada@Example.ORG&ein=846725611&role=funder&page_path=/funders/846725611";
    const first = await app.request(
      "/track",
      { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body },
      env,
      ctx,
    );
    expect(first.status).toBe(303);
    expect(first.headers.get("location")).toBe("/track/thanks?ein=846725611&role=funder");
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect(follows).toHaveLength(1);
    expect(follows[0]?.email).toBe("ada@example.org");

    const second = await app.request(
      "/track",
      { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body },
      env,
      ctx,
    );
    expect(second.status).toBe(303);
    expect(follows).toHaveLength(1);
  });

  it("shows the approved confirmation copy and a UTM-tagged signup link", async () => {
    const { env } = memoryEnv();
    const res = await app.request("/track/thanks?ein=846725611&role=funder", {}, env, ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const page = await res.text();
    expect(page).toContain("You&#39;re set.");
    expect(page).toContain(APPROVED_OPEN_COUNT);
    expect(page).toContain("Create a free account to see what&#39;s open now");
    expect(page).toContain(
      href(openGrantsSignup("https://ops.opengrants.io/", "846725611", "confirm-signup")),
    );
    expect(page).toContain("funder_ein=846725611");
    expect(page).toContain("utm_campaign=track");
    expect(page).toContain('data-generate-lead="track"');
    expect(page).not.toContain("ada@example.org");
    expect(page).not.toContain("$9");
  });

  it("unsubscribes with an HMAC token and skips the delete when TRACK_SECRET is unset", async () => {
    const { env, follows } = memoryEnv({
      follows: [{ email: "ada@example.org", ein: "846725611", role: "funder", page_path: "/" }],
    });
    const skipped = await app.request("/track/unsubscribe?token=anything", {}, env, ctx);
    expect(skipped.status).toBe(200);
    expect(await skipped.text()).toContain("not configured");
    expect(follows).toHaveLength(1);

    const secret = "test-track-secret";
    const token = await mintUnsubscribeToken(secret, "ada@example.org", "846725611");
    const gone = await app.request(
      `/track/unsubscribe?token=${encodeURIComponent(token)}`,
      {},
      { ...env, TRACK_SECRET: secret },
      ctx,
    );
    expect(gone.status).toBe(200);
    expect(await gone.text()).toContain("unsubscribed");
    expect(follows).toHaveLength(0);
  });

  it("hides the card for a suppressed funder EIN", () => {
    const page = html(
      Funder({
        payload,
        canonical: `${ORIGIN}/funders/${payload.ein}`,
        origin: ORIGIN,
        showTrack: false,
      }),
    );
    expect(page).not.toContain("Get an email when");
    expect(page).not.toContain('action="/track"');
  });
});

describe("ops-map exact EIN rendering", () => {
  const opsMap = {
    "846725611": {
      funder_slug: "broderick-charitable-foundation-trust",
      open_grants: [
        { slug: "broderick-arts", title: "Arts Grants", deadline: "2026-04-15" },
        { slug: "broderick-edu", title: "Education Grants", deadline: null },
      ],
    },
  };

  it("parses the map and renders direct grant and funder links", () => {
    expect(parseOpsMap(opsMap)?.["846725611"]?.funder_slug).toBe(
      "broderick-charitable-foundation-trust",
    );
    const page = html(
      Funder({
        payload,
        canonical: `${ORIGIN}/funders/${payload.ein}`,
        origin: ORIGIN,
        ops: opsMap["846725611"],
      }),
    );
    expect(page).toContain(href(openGrantsGrant("broderick-arts", "open-grants", "exact-grant")));
    expect(page).toContain(
      href(
        openGrantsFunder("broderick-charitable-foundation-trust", "open-grants", "exact-funder"),
      ),
    );
    expect(page).toContain("Arts Grants");
    expect(page).not.toContain("Search open opportunities mentioning");
  });

  it("falls back to name search when the map is missing", () => {
    const page = html(
      Funder({ payload, canonical: `${ORIGIN}/funders/${payload.ein}`, origin: ORIGIN }),
    );
    expect(page).toContain(
      href(
        openGrantsGrantSearch("Broderick Charitable Foundation Trust", "open-grants", "cta-grants"),
      ),
    );
  });

  it("serves exact links from R2 on the funder route", async () => {
    const { env } = memoryEnv({ opsMap });
    const res = await app.request(`/funders/${payload.ein}`, {}, env, ctx);
    expect(res.status).toBe(200);
    const page = await res.text();
    expect(page).toContain("https://ops.opengrants.io/grants/broderick-arts");
    expect(page).toContain("utm_campaign=open-grants");
    expect(page).not.toContain("Search open opportunities mentioning");
  });
});

describe("embeddable badge", () => {
  it("serves an SVG for a known recipient and 404s unknown or suppressed EINs", async () => {
    const { env } = memoryEnv();
    const ok = await app.request(`/badge/${recipient.ein}.svg`, {}, env, ctx);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toContain("image/svg+xml");
    expect(ok.headers.get("cache-control")).toContain("max-age=604800");
    const svg = await ok.text();
    expect(svg).toContain("#12594a");
    expect(svg).toContain("12 funders on funder-graph");
    expect(svg).toBe(badgeSvg(12));

    const missing = await app.request("/badge/000000001.svg", {}, env, ctx);
    expect(missing.status).toBe(404);

    expect(isSuppressedRecipient("823479028")).toBe(true);
    const suppressed = await app.request("/badge/823479028.svg", {}, env, ctx);
    expect(suppressed.status).toBe(404);
  });

  it("puts a copyable snippet on the recipient page", () => {
    const page = html(
      Recipient({
        payload: recipient,
        canonical: `${ORIGIN}/recipients/${recipient.ein}`,
        origin: ORIGIN,
      }),
    );
    expect(badgeSnippet(ORIGIN, recipient.ein, "12 funders on funder-graph")).toContain(
      "utm_source=badge",
    );
    expect(page).toContain("Add this to your website");
    expect(page).toContain("/badge/363673599.svg");
    expect(page).toContain("&lt;a href=");
    expect(page).toContain("utm_source=badge");
    expect(page).toContain("utm_medium=embed");
  });
});

describe("analytics events and cached HTML", () => {
  it("emits event helpers only when GA_MEASUREMENT_ID is set", async () => {
    expect(analyticsSnippet({})).toBe("");
    expect(analyticsSnippet({ GA_MEASUREMENT_ID: "G-TEST1234" })).toContain("generate_lead");
    expect(analyticsSnippet({ GA_MEASUREMENT_ID: "G-TEST1234" })).toContain("click_opengrants");
    expect(analyticsSnippet({ GA_MEASUREMENT_ID: "G-TEST1234" })).toContain("badge_copy");

    const { env } = memoryEnv();
    const blank = await (await app.request("/about", {}, env, ctx)).text();
    expect(blank).not.toContain("generate_lead");
    const tagged = await (
      await app.request("/about", {}, { ...env, GA_MEASUREMENT_ID: "G-TEST1234" }, ctx)
    ).text();
    expect(tagged).toContain("generate_lead");
    expect(tagged).toContain("G-TEST1234");
  });

  it("keeps cached funder HTML free of per-user data", async () => {
    const { env } = memoryEnv();
    const res = await app.request(`/funders/${payload.ein}`, {}, env, ctx);
    const page = await res.text();
    expect(page).toContain('name="email"');
    expect(page).not.toContain("You're set");
    expect(page).not.toContain("ada@example.org");
    expect(page).not.toContain("data-generate-lead");
    expect(page).toContain("utm_source=funders");
    expect(page).toContain('name="utm_source"');
    expect(page).not.toContain("utm_source=google");
    const key = cacheKey(new URL(`${ORIGIN}/funders/${payload.ein}`), "2026.09.0", "");
    expect(key).toContain("e=7");
  });
});

describe("paid attribution passthrough", () => {
  it("keeps funders defaults when no paid params are present", () => {
    expect(collectPaidParams(new URLSearchParams())).toBeNull();
    const href = applyPaidParams(
      "https://ops.opengrants.io/grants?search=Ford&utm_source=funders&utm_medium=referral&utm_campaign=open-grants&utm_content=cta-grants",
      {},
      "cta-grants",
    );
    expect(href).toContain("utm_source=funders");
    expect(href).toContain("utm_medium=referral");
  });

  it("carries google and linkedin params and keeps placement in utm_content", () => {
    const google = collectPaidParams(
      new URLSearchParams("utm_source=google&utm_medium=cpc&utm_campaign=brand&gclid=abc123"),
    );
    expect(google?.utm_source).toBe("google");
    const rewritten = applyPaidParams(
      "https://ops.opengrants.io/grants?utm_source=funders&utm_medium=referral&utm_campaign=open-grants&utm_content=cta-grants",
      google ?? {},
      "cta-grants",
    );
    expect(rewritten).toContain("utm_source=google");
    expect(rewritten).toContain("utm_medium=cpc");
    expect(rewritten).toContain("utm_campaign=brand");
    expect(rewritten).toContain("gclid=abc123");
    expect(rewritten).toContain("utm_content=cta-grants");
    expect(rewritten).toContain("og_placement=cta-grants");
    expect(rewritten).not.toContain("utm_source=funders");

    const linkedin = collectPaidParams(
      new URLSearchParams("utm_source=linkedin&utm_medium=paid_social&li_fat_id=xyz"),
    );
    const li = applyPaidParams(
      "https://ops.opengrants.io/?utm_source=funders&utm_medium=referral&utm_campaign=track&utm_content=confirm-signup",
      linkedin ?? {},
      "confirm-signup",
    );
    expect(li).toContain("utm_source=linkedin");
    expect(li).toContain("li_fat_id=xyz");
    expect(li).toContain("og_placement=confirm-signup");
  });

  it("reads paid params from the form, then from the referrer, for the Track redirect", async () => {
    const form = new FormData();
    form.set("utm_source", "google");
    form.set("utm_medium", "cpc");
    form.set("gclid", "click-1");
    expect(paidParamsFromFormAndReferrer(form, null).utm_source).toBe("google");

    const empty = new FormData();
    empty.set("utm_source", "");
    const fromRef = paidParamsFromFormAndReferrer(
      empty,
      "https://funders.opengrants.io/funders/846725611?utm_source=linkedin&utm_medium=paid_social",
    );
    expect(fromRef.utm_source).toBe("linkedin");

    const { env, follows } = memoryEnv();
    const res = await app.request(
      "/track",
      {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          referer:
            "https://funders.opengrants.io/funders/846725611?utm_source=google&utm_medium=cpc&utm_campaign=q1&gclid=abc",
        },
        body: "email=ada@example.org&ein=846725611&role=funder&utm_source=google&utm_medium=cpc&utm_campaign=q1&gclid=abc",
      },
      env,
      ctx,
    );
    expect(res.status).toBe(303);
    const location = res.headers.get("location") ?? "";
    expect(location).toContain("/track/thanks?");
    expect(location).toContain("utm_source=google");
    expect(location).toContain("utm_medium=cpc");
    expect(location).toContain("gclid=abc");
    expect(follows[0]?.email).toBe("ada@example.org");

    const thanks = await app.request(location, {}, env, ctx);
    const page = await thanks.text();
    expect(page).toContain("utm_source=google");
    expect(page).toContain("gclid=abc");
    expect(page).toContain("utm_content=confirm-signup");
    expect(page).toContain("og_paid_attr");
  });

  it("leaves organic Track redirects on the funders defaults", async () => {
    const { env } = memoryEnv();
    const res = await app.request(
      "/track",
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "email=org@example.org&ein=846725611&role=funder",
      },
      env,
      ctx,
    );
    expect(res.headers.get("location")).toBe("/track/thanks?ein=846725611&role=funder");
    const thanks = await (
      await app.request("/track/thanks?ein=846725611&role=funder", {}, env, ctx)
    ).text();
    expect(thanks).toContain("utm_source=funders");
    expect(thanks).toContain("utm_medium=referral");
  });
});
