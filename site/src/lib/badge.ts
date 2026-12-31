/**
 * Embeddable recipient badge. Small SVG, site accent, no user state.
 */

const ACCENT = "#12594a";
const INK = "#ffffff";
const SOFT = "#e6f2ee";

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function badgeLabel(funderCount: number | null | undefined): string {
  if (funderCount != null && funderCount > 0) {
    const n = funderCount === 1 ? "1 funder" : `${funderCount} funders`;
    return `${n} on funder-graph`;
  }
  return "Funders: see who funds us";
}

export function badgeSvg(funderCount: number | null | undefined): string {
  const label = badgeLabel(funderCount);
  const width = Math.ceil(Math.max(220, 48 + label.length * 8.2));
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="36" viewBox="0 0 ${width} 36" role="img" aria-label="${escapeXml(label)}">
  <rect width="${width}" height="36" rx="6" fill="${ACCENT}"/>
  <rect x="8" y="12" width="4" height="12" rx="1" fill="${SOFT}"/>
  <rect x="14" y="8" width="4" height="16" rx="1" fill="${INK}"/>
  <rect x="20" y="14" width="4" height="10" rx="1" fill="${SOFT}"/>
  <text x="32" y="23" fill="${INK}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="13" font-weight="600">${escapeXml(label)}</text>
</svg>
`;
}

export function badgeSnippet(origin: string, ein: string, alt: string): string {
  const href = `${origin}/recipients/${ein}?utm_source=badge&utm_medium=embed`;
  const src = `${origin}/badge/${ein}.svg`;
  return `<a href="${href}"><img src="${src}" alt="${alt}"></a>`;
}
