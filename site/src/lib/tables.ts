/**
 * HTML table paging. Large recipient payloads carry up to 250 funders and 2,000 grant rows;
 * rendering every row produced ~1.26 MB pages. The first page stays crawlable, later pages
 * stay reachable, and the JSON/Parquet remain the complete record.
 */

export const TABLE_PAGE = 50;

export function pageCount(total: number, perPage = TABLE_PAGE): number {
  return Math.max(1, Math.ceil(total / perPage));
}

export function pageSlice<T>(rows: T[], page: number, perPage = TABLE_PAGE): T[] {
  const start = (page - 1) * perPage;
  return rows.slice(start, start + perPage);
}

export function clampPage(page: number, total: number, perPage = TABLE_PAGE): number {
  const pages = pageCount(total, perPage);
  if (!Number.isFinite(page) || page < 1) return 1;
  return Math.min(Math.floor(page), pages);
}
