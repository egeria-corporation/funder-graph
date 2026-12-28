/**
 * Optional analytics snippets. Blank env vars mean no script is emitted, so the default
 * site stays free of third-party JavaScript. Values are validated before interpolation.
 */

const GA_ID = /^G-[A-Z0-9]+$/i;
const CF_TOKEN = /^[A-Za-z0-9_-]{8,128}$/;

export type AnalyticsEnv = {
  GA_MEASUREMENT_ID?: string;
  CF_ANALYTICS_TOKEN?: string;
};

export function analyticsSnippet(env: AnalyticsEnv): string {
  const parts: string[] = [];
  const ga = env.GA_MEASUREMENT_ID?.trim() ?? "";
  const cf = env.CF_ANALYTICS_TOKEN?.trim() ?? "";
  if (GA_ID.test(ga)) {
    parts.push(
      `<script async src="https://www.googletagmanager.com/gtag/js?id=${ga}"></script>`,
      `<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag("js",new Date());gtag("config","${ga}");</script>`,
    );
  }
  if (CF_TOKEN.test(cf)) {
    parts.push(
      `<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token":"${cf}"}'></script>`,
    );
  }
  return parts.join("");
}

/** Insert the snippet into a rendered HTML document. Cached HTML stays snippet-free. */
export function injectAnalytics(html: string, snippet: string): string {
  if (!snippet) return html;
  if (html.includes("</head>")) return html.replace("</head>", `${snippet}</head>`);
  if (html.includes("</body>")) return html.replace("</body>", `${snippet}</body>`);
  return `${html}${snippet}`;
}

export function isHtmlResponse(res: Response): boolean {
  return (res.headers.get("content-type") ?? "").includes("text/html");
}
