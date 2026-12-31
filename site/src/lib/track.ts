/**
 * Track-this-funder: validate a follow, store it, rate-limit, and mint unsubscribe tokens.
 *
 * POST responses are never cached. Cached HTML never includes a submitted email or any
 * other per-user state: the form is identical for every visitor.
 */

import { canonicalEin } from "./ein";
import type { Env } from "./store";

export const TRACK_RATE_LIMIT = 8;
export const TRACK_RATE_WINDOW_SEC = 600;
export const HONEYPOT_FIELD = "website";

const EMAIL = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;

export type FollowRole = "funder" | "recipient";

export type FollowInput = {
  email: string;
  ein: string;
  role: FollowRole;
  page_path: string;
  referrer: string;
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  utm_content: string;
};

export type TrackResult =
  | { ok: true; ein: string; role: FollowRole; duplicate: boolean }
  | { ok: false; status: 400 | 404 | 429; error: string };

export function normalizeEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  if (email.length < 6 || email.length > 254) return null;
  if (!EMAIL.test(email)) return null;
  return email;
}

export function parseRole(raw: string): FollowRole | null {
  return raw === "funder" || raw === "recipient" ? raw : null;
}

function clip(value: string, max: number): string {
  return value.trim().slice(0, max);
}

export function clientIp(req: Request): string {
  return (
    req.headers.get("cf-connecting-ip") ||
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown"
  );
}

type CacheLike = {
  match: (req: Request) => Promise<Response | undefined>;
  put: (req: Request, res: Response) => Promise<void>;
};

function cacheStore(): CacheLike | null {
  try {
    return caches.default as unknown as CacheLike;
  } catch {
    return null;
  }
}

/** Per-IP counter in the Cache API. Missing Cache API skips the limit rather than failing closed. */
export async function rateLimitExceeded(ip: string, now = Date.now()): Promise<boolean> {
  const store = cacheStore();
  if (!store) return false;
  const key = new Request(`https://funders.opengrants.io/__rate/track/${encodeURIComponent(ip)}`);
  const hit = await store.match(key);
  let count = 0;
  let start = now;
  if (hit) {
    try {
      const body = (await hit.json()) as { count?: number; start?: number };
      count = Number(body.count) || 0;
      start = Number(body.start) || now;
    } catch {
      count = 0;
    }
  }
  if (now - start > TRACK_RATE_WINDOW_SEC * 1000) {
    count = 0;
    start = now;
  }
  count += 1;
  const res = new Response(JSON.stringify({ count, start }), {
    headers: {
      "content-type": "application/json",
      "cache-control": `max-age=${TRACK_RATE_WINDOW_SEC}`,
    },
  });
  await store.put(key, res);
  return count > TRACK_RATE_LIMIT;
}

function bytesToB64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function b64UrlToBytes(s: string): Uint8Array | null {
  try {
    const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function mintUnsubscribeToken(
  secret: string,
  email: string,
  ein: string,
): Promise<string> {
  const payload = `${email}|${ein}`;
  const key = await hmacKey(secret);
  const sig = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload)),
  );
  return `${bytesToB64Url(new TextEncoder().encode(payload))}.${bytesToB64Url(sig)}`;
}

export async function readUnsubscribeToken(
  secret: string,
  token: string,
): Promise<{ email: string; ein: string } | null> {
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;
  const payloadBytes = b64UrlToBytes(body);
  const sig = b64UrlToBytes(mac);
  if (!payloadBytes || !sig) return null;
  const payload = new TextDecoder().decode(payloadBytes);
  const key = await hmacKey(secret);
  const ok = await crypto.subtle.verify("HMAC", key, sig, new TextEncoder().encode(payload));
  if (!ok) return null;
  const [email, ein] = payload.split("|");
  if (!email || !ein || !canonicalEin(ein)) return null;
  return { email, ein: canonicalEin(ein) as string };
}

export async function recordFollow(env: Env, input: FollowInput): Promise<boolean> {
  const existing = await env.DB.prepare("SELECT id FROM follows WHERE email = ? AND ein = ?")
    .bind(input.email, input.ein)
    .first<{ id: number }>();
  if (existing) return true;
  try {
    await env.DB.prepare(
      `INSERT INTO follows (email, ein, role, page_path, referrer, utm_source, utm_medium, utm_campaign, utm_content, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        input.email,
        input.ein,
        input.role,
        input.page_path,
        input.referrer,
        input.utm_source,
        input.utm_medium,
        input.utm_campaign,
        input.utm_content,
        new Date().toISOString(),
      )
      .run();
  } catch {
    return true;
  }
  return false;
}

export async function deleteFollow(env: Env, email: string, ein: string): Promise<void> {
  await env.DB.prepare("DELETE FROM follows WHERE email = ? AND ein = ?").bind(email, ein).run();
}

export async function handleTrackPost(
  env: Env,
  req: Request,
  form: FormData,
  knownEin: (ein: string, role: FollowRole) => Promise<boolean>,
): Promise<TrackResult> {
  if (clip(String(form.get(HONEYPOT_FIELD) ?? ""), 200)) {
    const ein = canonicalEin(String(form.get("ein") ?? "")) ?? "000000000";
    const role = parseRole(String(form.get("role") ?? "")) ?? "funder";
    return { ok: true, ein, role, duplicate: false };
  }
  if (await rateLimitExceeded(clientIp(req))) {
    return { ok: false, status: 429, error: "Too many requests. Try again in a few minutes." };
  }
  const email = normalizeEmail(String(form.get("email") ?? ""));
  if (!email) return { ok: false, status: 400, error: "Enter a valid email address." };
  const ein = canonicalEin(String(form.get("ein") ?? ""));
  const role = parseRole(String(form.get("role") ?? ""));
  if (!ein || !role) return { ok: false, status: 400, error: "This form is missing a funder." };
  if (!(await knownEin(ein, role))) {
    return { ok: false, status: 404, error: "That organization is not in this dataset." };
  }
  const duplicate = await recordFollow(env, {
    email,
    ein,
    role,
    page_path: clip(String(form.get("page_path") ?? ""), 200),
    referrer: clip(req.headers.get("referer") ?? "", 400),
    utm_source: clip(String(form.get("utm_source") ?? ""), 80),
    utm_medium: clip(String(form.get("utm_medium") ?? ""), 80),
    utm_campaign: clip(String(form.get("utm_campaign") ?? ""), 80),
    utm_content: clip(String(form.get("utm_content") ?? ""), 80),
  });
  return { ok: true, ein, role, duplicate };
}
