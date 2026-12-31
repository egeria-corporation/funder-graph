/**
 * The site against the launch checklist, on a fixture payload: every fact in the HTML, the
 * markup a model needs, no placeholders, the two amounts never summed, canonical redirects.
 */

import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app, { cacheKey } from "../src/index";
import { analyticsSnippet, injectAnalytics } from "../src/lib/analytics";
import { canonicalEin, displayEin, isCanonical } from "../src/lib/ein";
import { faviconIco } from "../src/lib/favicon";
import { compactMoney, money, niceName, yearSpan } from "../src/lib/format";
import { openGrantsGrantSearch, openGrantsHome } from "../src/lib/opengrants";
import { resetOpsMapCache } from "../src/lib/opsmap";
import { clipMetaDescription, clippedOnWordBoundary } from "../src/lib/seo";
import {
  type Env,
  POINTER_TTL_MS,
  STAMP_KEY,
  VINTAGE_KEY,
  currentStamp,
  currentVintage,
  resetPointerCache,
} from "../src/lib/store";
import {
  SUPPRESSED_RECIPIENTS,
  isSuppressedFunder,
  isSuppressedHit,
  isSuppressedRecipient,
} from "../src/lib/suppressions";
import { TABLE_PAGE } from "../src/lib/tables";
import type { FunderPayload, RecipientPayload } from "../src/lib/types";
import {
  Funder,
  FunderYear,
  funderMetaDescription,
  funderSummary,
  funderTitle,
} from "../src/views/funder";
import { Recipient, recipientMetaDescription } from "../src/views/recipient";
import { llmsTxt } from "../src/views/text";

const payload = JSON.parse(
  readFileSync(new URL("./fixtures/funder.json", import.meta.url), "utf-8"),
) as FunderPayload;

const ORIGIN = "https://funders.opengrants.io";

beforeEach(() => {
  resetPointerCache();
  resetOpsMapCache();
});

afterEach(() => {
  vi.useRealTimers();
});

function html(node: unknown): string {
  return String(node);
}

function href(url: string): string {
  return url.replace(/&/g, "&amp;");
}

/** An Env whose KV answers the vintage and whose D1 is never reached. */
function env(overrides: Partial<Env> = {}): Env {
  const unreachable = () => {
    throw new Error("D1 must not be touched by this route");
  };
  return {
    DATA: {} as R2Bucket,
    DB: { prepare: unreachable } as unknown as D1Database,
    VINTAGE: { get: async () => "2026.09.0" } as unknown as KVNamespace,
    SITE_ORIGIN: ORIGIN,
    DATA_PREFIX: "funder-graph",
    PAYLOAD_BASE_URL: "",
    ...overrides,
  };
}

describe("EIN canonical form", () => {
  it("normalizes every written form to nine digits", () => {
    expect(canonicalEin("94-1156365")).toBe("941156365");
    expect(canonicalEin("941156365")).toBe("941156365");
    expect(canonicalEin("1156365")).toBe("001156365"); // a spreadsheet dropped the zeros
    expect(canonicalEin("")).toBeNull();
    expect(canonicalEin("1234567890")).toBeNull();
    expect(isCanonical("941156365")).toBe(true);
    expect(isCanonical("94-1156365")).toBe(false);
    expect(displayEin("941156365")).toBe("94-1156365");
  });
});

describe("formatting", () => {
  it("renders full and compact money, and never a bare NaN", () => {
    expect(money(2147500)).toBe("$2,147,500");
    expect(compactMoney(2147500)).toBe("$2.1M");
    expect(compactMoney(9987178460)).toBe("$10.0B");
    expect(money(null)).toBe("—");
    expect(yearSpan(2019, 2025)).toBe("2019–2025");
    expect(yearSpan(2022, 2022)).toBe("2022");
    expect(niceName("BOYS AND GIRLS CLUB OF SACRAMENTO")).toBe("Boys and Girls Club of Sacramento");
  });
});

describe("the funder page", () => {
  const page = html(Funder({ payload, canonical: `${ORIGIN}/funders/846725611`, origin: ORIGIN }));

  it("puts every grant row and every source filing in the initial HTML", () => {
    for (const g of payload.recent_grants) {
      expect(page).toContain(g.object_id);
      expect(page).toContain(money(g.amount_usd));
    }
    expect(page).toContain("Iowa State University Alumni Association");
    expect(page).toContain("2022v5.0");
    expect(page).toContain(
      '<link rel="canonical" href="https://funders.opengrants.io/funders/846725611"',
    );
  });

  it("opens with a quotable summary carrying name, EIN, totals, form and vintage", () => {
    const s = funderSummary(payload);
    expect(s).toContain("Broderick Charitable Foundation Trust");
    expect(s).toContain("EIN 84-6725611");
    expect(s).toContain("4 grants paid totaling $50,000");
    expect(s).toContain("Form 990-PF, Part XV");
    expect(s).toContain("dataset version 2026.09.0");
    expect(s).toContain("not included in the total");
    expect(page).toContain(s);
  });

  it("never sums paid and approved-for-future", () => {
    expect(page).toContain("$50,000"); // paid total
    expect(page).toContain("$12,000"); // future, on its own card and row
    expect(page).not.toContain("$62,000"); // the sum, nowhere
    expect(page).toContain("not included in grants paid");
  });

  it("marks inferred matches and links unresolved ones nowhere", () => {
    expect(page).toContain('class="tier tier-b"');
    expect(page).toContain('class="tier tier-u"');
    expect(page).toContain('href="/recipients/420987654"');
    expect(page).not.toContain('href="/recipients/null"');
    expect(page).toContain("Mccalester College Alumni Association");
    expect(page).toContain("independent");
  });

  it("tags every OpenGrants link and offers an understated live-opportunity search", () => {
    expect(page).toContain("utm_source=funders");
    expect(page).toContain("utm_medium=referral");
    expect(page).toContain(href(openGrantsHome("footer", "sponsor")));
    expect(page).toContain(
      href(
        openGrantsGrantSearch("Broderick Charitable Foundation Trust", "open-grants", "cta-grants"),
      ),
    );
    expect(page).toContain("Search is free and does not require an account");
    expect(page).not.toContain('href="https://opengrants.io"');
  });

  it("emits a word-safe meta description of about 145–160 characters", () => {
    const description = funderMetaDescription(payload);
    expect(description.length).toBeLessThanOrEqual(160);
    expect(description.length).toBeGreaterThan(40);
    expect(page).toContain(`<meta name="description" content="${description}"`);
    expect(clippedOnWordBoundary(description, description)).toBe(true);
    const long = `${"Feeding America Community Network of Greater Chicago ".repeat(8)}end`;
    const clipped = clipMetaDescription(long);
    expect(clipped.length).toBeLessThanOrEqual(158);
    expect(clippedOnWordBoundary(long, clipped)).toBe(true);
    expect(clipped.endsWith("…")).toBe(true);
  });

  it("links a favicon in the document head", () => {
    expect(page).toContain('href="/favicon.svg"');
    expect(page).toContain('href="/favicon.ico"');
  });

  it("carries schema.org markup: the organization with taxID, MonetaryGrant rows, breadcrumbs", () => {
    expect(page).toContain('"@type":"NGO"');
    expect(page).toContain('"taxID":"84-6725611"');
    expect(page).toContain('"@type":"MonetaryGrant"');
    expect(page).toContain('"@type":"BreadcrumbList"');
    expect(page).toContain('"currency":"USD"');
  });

  it("has a factual title and no placeholder anywhere", () => {
    const title = funderTitle(payload);
    expect(title).toBe(
      "Grants paid by Broderick Charitable Foundation Trust (EIN 84-6725611) — 4 grants, $50K, 2022",
    );
    for (const bad of ["undefined", "NaN", "null", "[object Object]", "${"]) {
      expect(page).not.toContain(bad);
    }
  });

  it("renders a tax-year page from the payload when the funder is not chunked", () => {
    const year = html(
      FunderYear({
        payload,
        year: 2022,
        yearPage: null,
        page: 1,
        canonical: `${ORIGIN}/funders/846725611/2022`,
        origin: ORIGIN,
      }),
    );
    expect(year).toContain("tax year 2022");
    expect(year).toContain("202343189349100114");
    expect(year).not.toContain("undefined");
  });
});

describe("routes", () => {
  it("301s every non-canonical EIN form and slug to the canonical URL", async () => {
    const e = env();
    for (const [path, target] of [
      ["/funders/84-6725611", "/funders/846725611"],
      ["/funders/846725611/broderick-charitable", "/funders/846725611"],
      ["/funders/84-6725611/2022", "/funders/846725611/2022"],
      ["/recipients/42-0987654", "/recipients/420987654"],
      ["/recipients/420987654/anything/here", "/recipients/420987654"],
      ["/browse/state/ia", "/browse/state/IA"],
    ] as Array<[string, string]>) {
      const res = await app.request(path, {}, e);
      expect(res.status, path).toBe(301);
      expect(res.headers.get("location"), path).toBe(target);
    }
  });

  it("serves robots.txt pointing at the sitemap index, and llms.txt with the tiers", async () => {
    const e = env();
    const robots = await (await app.request("/robots.txt", {}, e)).text();
    expect(robots).toContain(`Sitemap: ${ORIGIN}/sitemap.xml`);
    const llms = await (await app.request("/llms.txt", {}, e)).text();
    expect(llms).toContain("Tier D, Probable name match");
    expect(llms).toContain("Do not add the two");
    expect(llms).toContain("2026.09.0");
    expect(llmsTxt(ORIGIN, null)).toContain("none published");
  });

  it("answers 503 with no dataset published rather than an empty page", async () => {
    const e = env({
      VINTAGE: { get: async () => null } as unknown as KVNamespace,
      DB: {
        prepare: () => ({ first: async () => null, bind: () => ({ first: async () => null }) }),
      } as unknown as D1Database,
    });
    const res = await app.request("/", {}, e);
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("No dataset version is published yet");
  });

  it("serves a real 404 for an unknown page", async () => {
    const res = await app.request("/nothing/here", {}, env());
    expect(res.status).toBe(404);
    expect(await res.text()).toContain("Page not found");
  });
});

describe("the suppression list", () => {
  const suppressed = "823479028";

  it("seeds the OG-0018 recipient and does not treat that EIN as a funder", () => {
    expect(SUPPRESSED_RECIPIENTS.has(suppressed)).toBe(true);
    expect(isSuppressedRecipient(suppressed)).toBe(true);
    expect(isSuppressedFunder(suppressed)).toBe(false);
  });

  it("returns 404 for a suppressed recipient even if D1 still has a row", async () => {
    const e = env({
      DB: {
        prepare: () => {
          throw new Error("suppressed EIN must 404 before the index is read");
        },
      } as unknown as D1Database,
    });
    const page = await app.request(`/recipients/${suppressed}`, {}, e);
    expect(page.status).toBe(404);
    expect(await page.text()).toContain("No resolved recipient");
    const dashed = await app.request("/recipients/82-3479028", {}, e);
    expect(dashed.status).toBe(301);
    expect(dashed.headers.get("location")).toBe(`/recipients/${suppressed}`);
    const canonical = await app.request(`/recipients/${suppressed}`, {}, e);
    expect(canonical.status).toBe(404);
  });

  it("does not redirect an EIN search onto a suppressed recipient", async () => {
    const e = env({
      DB: {
        prepare: () => ({
          bind: () => ({ first: async () => null }),
        }),
      } as unknown as D1Database,
    });
    const res = await app.request(`/search?q=${suppressed}`, {}, e);
    expect(res.status).toBe(404);
  });

  it("returns 404 for the suppressed recipient JSON API", async () => {
    const e = env({
      DB: {
        prepare: () => {
          throw new Error("suppressed EIN must 404 before the index is read");
        },
      } as unknown as D1Database,
    });
    const res = await app.request(`/api/recipients/${suppressed}.json`, {}, e);
    expect(res.status).toBe(404);
  });

  it("drops a suppressed recipient from search hits and leaves other recipients", () => {
    expect(isSuppressedHit(suppressed, "recipient")).toBe(true);
    expect(isSuppressedHit(suppressed, "funder")).toBe(false);
    expect(isSuppressedHit("363673599", "recipient")).toBe(false);
  });
});

describe("the data domain index", () => {
  it("renders the datasets from the bucket at the root of data.opengrants.io", async () => {
    const manifest = {
      dataset_version: "2026.09.0",
      generated_at: "2026-09-02T18:00:00+00:00",
      license: "Apache-2.0",
      filing_years: [2023],
      rows: { total: 2847781, paid: 2800708 },
      files: [
        {
          path: "grants/filing_year=2023/part-0000.parquet",
          bytes: 1,
          rows: 2847781,
          filing_year: 2023,
        },
      ],
    };
    const DATA = {
      list: async () => ({
        delimitedPrefixes: [
          "funder-graph/2026.09.0/",
          "funder-graph/latest/",
          "funder-graph/_smoke/",
        ],
      }),
      get: async (key: string) =>
        key.endsWith("/manifest.json") ? { json: async () => manifest } : null,
    } as unknown as R2Bucket;
    const res = await app.request("https://data.opengrants.io/", {}, env({ DATA }));
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("Open datasets, served as objects");
    expect(body).toContain("2026.09.0");
    expect(body).toContain("2,847,781");
    expect(body).toContain("latest/manifest.json");
    expect(body).toContain("grants/filing_year=2023/part-0000.parquet");
    expect(body).not.toContain("_smoke");
    expect(body).not.toContain("undefined");
  });

  it("does not touch the funders site's routing", async () => {
    const res = await app.request("/robots.txt", {}, env());
    expect(res.status).toBe(200);
  });
});

describe("recipient pages, analytics, and favicons", () => {
  const recipient: RecipientPayload = {
    ein: "363673599",
    name: "FEEDING AMERICA",
    city: "CHICAGO",
    state: "IL",
    ntee_code: "K31",
    subsection_code: "03",
    totals: {
      received_usd: 673149212,
      grant_count: 4885,
      funder_count: 1820,
      approved_future_usd: 25311751,
      first_tax_year: 2017,
      last_tax_year: 2026,
    },
    funders: Array.from({ length: 80 }, (_, i) => ({
      funder_ein: String(100000000 + i),
      funder_name: `FUNDER ${i + 1}`,
      funder_state: "IL",
      paid_usd: 1000 - i,
      count: 1,
      last_tax_year: 2024,
      tiers: "A",
    })),
    recent_grants: Array.from({ length: 120 }, (_, i) => ({
      grant_id: `g-${i}`,
      tax_year: 2024,
      amount_type: "paid" as const,
      amount_usd: 5000 - i,
      noncash_amount_usd: null,
      recipient_name: "FEEDING AMERICA",
      recipient_ein: "363673599",
      match_tier: "A" as const,
      match_confidence: 1,
      match_method: "reported_ein_in_bmf",
      purpose: "GENERAL SUPPORT",
      city: "CHICAGO",
      state: "IL",
      recipient_type: "organization",
      object_id: `obj-${i}`,
      funder_ein: "110303001",
      funder_name: "FIDELITY",
    })),
    dataset_version: "2026.09.0",
    built_at: "2026-09-02T18:32:09+00:00",
  };

  it("caps the first HTML page and keeps structured data on the payload", () => {
    const page = html(
      Recipient({
        payload: recipient,
        canonical: `${ORIGIN}/recipients/363673599`,
        origin: ORIGIN,
      }),
    );
    expect(page).toContain("Funder 1");
    expect(page).toContain(`Funder ${TABLE_PAGE}`);
    expect(page).not.toContain(`Funder ${TABLE_PAGE + 1}`);
    expect(page).toContain("obj-0");
    expect(page).toContain(`obj-${TABLE_PAGE - 1}`);
    expect(page).not.toContain(`obj-${TABLE_PAGE}`);
    expect(page).toContain("/api/recipients/363673599.json");
    expect(page).toContain('href="/recipients/363673599?page=2"');
    expect(page).toContain('"@type":"MonetaryGrant"');
    expect(page).toContain(
      href(openGrantsGrantSearch("Feeding America", "open-grants", "cta-grants")),
    );
    expect(page).toContain("Track funders like the ones who fund Feeding America");
    expect(page).toContain("Add this to your website");
    const description = recipientMetaDescription(recipient);
    expect(description.length).toBeLessThanOrEqual(160);
    expect(clippedOnWordBoundary(description, description)).toBe(true);
    expect(page.length).toBeLessThan(200_000);
  });

  it("serves later grant pages without repeating the funder table", () => {
    const page = html(
      Recipient({
        payload: recipient,
        canonical: `${ORIGIN}/recipients/363673599?page=2`,
        origin: ORIGIN,
        page: 2,
      }),
    );
    expect(page).toContain(`obj-${TABLE_PAGE}`);
    expect(page).not.toContain("obj-0");
    expect(page).not.toContain('id="funders"');
  });

  it("serves /favicon.ico and /favicon.svg", async () => {
    const ico = await app.request("/favicon.ico", {}, env());
    expect(ico.status).toBe(200);
    expect(ico.headers.get("content-type")).toContain("image/x-icon");
    const bytes = new Uint8Array(await ico.arrayBuffer());
    expect(bytes[0]).toBe(0);
    expect(bytes[1]).toBe(0);
    expect(bytes[2]).toBe(1);
    expect(bytes.length).toBe(faviconIco().length);
    const svg = await app.request("/favicon.svg", {}, env());
    expect(svg.status).toBe(200);
    expect(await svg.text()).toContain("#12594a");
  });

  it("omits analytics when env vars are blank and injects them when set", async () => {
    const blank = await (await app.request("/about", {}, env())).text();
    expect(blank).not.toContain("googletagmanager");
    expect(blank).not.toContain("cloudflareinsights");
    expect(blank).toContain("og_paid_attr");
    expect(analyticsSnippet({})).toBe("");
    const tagged = await (
      await app.request(
        "/about",
        {},
        env({ GA_MEASUREMENT_ID: "G-TEST1234", CF_ANALYTICS_TOKEN: "abc12345token" }),
      )
    ).text();
    expect(tagged).toContain("G-TEST1234");
    expect(tagged).toContain("abc12345token");
    expect(tagged).toContain("utm_source=funders");
    const injected = injectAnalytics(
      "<html><head></head><body></body></html>",
      "<script></script>",
    );
    expect(injected).toContain("<script></script></body>");
  });
});

describe("the KV pointer cache", () => {
  it("reads current_dataset_version and current_dataset_stamp once per isolate per minute", async () => {
    const gets: string[] = [];
    const e = env({
      VINTAGE: {
        get: async (key: string) => {
          gets.push(key);
          return key === VINTAGE_KEY ? "2026.09.0" : "stamp-1";
        },
      } as unknown as KVNamespace,
    });
    expect(await currentVintage(e)).toBe("2026.09.0");
    expect(await currentVintage(e)).toBe("2026.09.0");
    expect(await currentStamp(e)).toBe("stamp-1");
    expect(await currentStamp(e)).toBe("stamp-1");
    expect(gets).toEqual([VINTAGE_KEY, STAMP_KEY]);
  });

  it("picks up a flipped vintage after POINTER_TTL_MS", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-22T00:00:00Z"));
    let version = "2026.09.0";
    let reads = 0;
    const e = env({
      VINTAGE: {
        get: async (key: string) => {
          reads += 1;
          return key === VINTAGE_KEY ? version : "";
        },
      } as unknown as KVNamespace,
    });
    expect(await currentVintage(e)).toBe("2026.09.0");
    version = "2026.10.0";
    expect(await currentVintage(e)).toBe("2026.09.0");
    expect(reads).toBe(1);
    vi.advanceTimersByTime(POINTER_TTL_MS);
    expect(await currentVintage(e)).toBe("2026.10.0");
    expect(reads).toBe(2);
  });
});

describe("the cache key", () => {
  it("changes with the vintage, the index stamp, and the code epoch", () => {
    const url = new URL("https://funders.opengrants.io/funders/941156365?page=2");
    const a = cacheKey(url, "2026.09.0", "2026-09-02T18:00:00");
    expect(a).toContain("/funders/941156365?page=2?v=2026.09.0&s=2026-09-02T18:00:00&e=");
    expect(cacheKey(url, "2026.09.0", "later")).not.toBe(a);
    expect(cacheKey(url, "2026.10.0", "2026-09-02T18:00:00")).not.toBe(a);
  });
});
