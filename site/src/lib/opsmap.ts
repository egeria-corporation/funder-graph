/**
 * Exact-EIN map from funder-graph EINs to OpenGrants funder slugs and open grants.
 *
 * The object lives at `${DATA_PREFIX}/ops-map.json` in R2, beside the versioned payloads
 * rather than inside a vintage, so it can be refreshed without a dataset cutover. Cached
 * in isolate memory on the same 60s TTL as the KV vintage pointer.
 */

import { type Env, POINTER_TTL_MS } from "./store";

export type OpsGrant = {
  slug: string;
  title: string;
  deadline: string | null;
};

export type OpsFunder = {
  funder_slug: string;
  open_grants: OpsGrant[];
};

export type OpsMap = Record<string, OpsFunder>;

const OPS_MAP_TTL_MS = POINTER_TTL_MS;
let opsMapCache: { value: OpsMap | null; at: number; key: string } | null = null;

export function resetOpsMapCache(): void {
  opsMapCache = null;
}

function asGrant(raw: unknown): OpsGrant | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const slug = typeof row.slug === "string" ? row.slug.trim() : "";
  const title = typeof row.title === "string" ? row.title.trim() : "";
  if (!slug || !title) return null;
  const deadline =
    typeof row.deadline === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.deadline)
      ? row.deadline
      : null;
  return { slug, title, deadline };
}

export function parseOpsMap(raw: unknown): OpsMap | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: OpsMap = {};
  for (const [ein, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^\d{9}$/.test(ein) || !value || typeof value !== "object") continue;
    const row = value as Record<string, unknown>;
    const funder_slug = typeof row.funder_slug === "string" ? row.funder_slug.trim() : "";
    if (!funder_slug) continue;
    const grants = Array.isArray(row.open_grants)
      ? row.open_grants.map(asGrant).filter((g): g is OpsGrant => g != null)
      : [];
    out[ein] = { funder_slug, open_grants: grants };
  }
  return out;
}

async function readOpsMapObject(env: Env): Promise<OpsMap | null> {
  const key = `${env.DATA_PREFIX}/ops-map.json`;
  if (env.PAYLOAD_BASE_URL) {
    const res = await fetch(`${env.PAYLOAD_BASE_URL.replace(/\/$/, "")}/ops-map.json`);
    if (res.status === 404) return null;
    if (!res.ok) return null;
    return parseOpsMap(await res.json());
  }
  const obj = await env.DATA.get(key);
  if (!obj) return null;
  try {
    return parseOpsMap(await obj.json());
  } catch {
    return null;
  }
}

export async function loadOpsMap(env: Env, now = Date.now()): Promise<OpsMap | null> {
  const key = `${env.DATA_PREFIX}/ops-map.json`;
  if (opsMapCache && opsMapCache.key === key && now - opsMapCache.at < OPS_MAP_TTL_MS) {
    return opsMapCache.value;
  }
  let value: OpsMap | null = null;
  try {
    value = await readOpsMapObject(env);
  } catch {
    value = null;
  }
  opsMapCache = { value, at: now, key };
  return value;
}

export async function opsFunder(env: Env, ein: string): Promise<OpsFunder | null> {
  const map = await loadOpsMap(env);
  return map?.[ein] ?? null;
}
