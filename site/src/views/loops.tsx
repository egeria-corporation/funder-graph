/**
 * Soft-sell conversion loops: track-this-funder, confirmation, unsubscribe, badge embed.
 * Tone stays editorial. Cached HTML never includes a submitted email.
 */

import type { FC } from "hono/jsx";
import { niceName } from "../lib/format";
import { type FollowRole, HONEYPOT_FIELD } from "../lib/track";
import { Page } from "./layout";

export const APPROVED_OPEN_COUNT = "43,000+ open opportunities (grants and contracts)";

export const TrackCard: FC<{
  ein: string;
  name: string;
  followRole: FollowRole;
  pagePath: string;
  compact?: boolean;
}> = ({ ein, name, followRole, pagePath, compact }) => {
  const label = niceName(name);
  const heading =
    followRole === "funder"
      ? `Get an email when ${label} posts an open grant`
      : `Track funders like the ones who fund ${label}`;
  return (
    <aside class={compact ? "track compact" : "track"} id="track">
      <h2>{heading}</h2>
      <form class="track-form" method="post" action="/track">
        <input type="hidden" name="ein" value={ein} />
        <input type="hidden" name="role" value={followRole} />
        <input type="hidden" name="page_path" value={pagePath} />
        <input type="hidden" name="utm_source" value="" />
        <input type="hidden" name="utm_medium" value="" />
        <input type="hidden" name="utm_campaign" value="" />
        <input type="hidden" name="utm_term" value="" />
        <input type="hidden" name="gclid" value="" />
        <input type="hidden" name="li_fat_id" value="" />
        <input type="hidden" name="fbclid" value="" />
        <label class="hp" for={`hp-${ein}`}>
          Company
          <input
            id={`hp-${ein}`}
            type="text"
            name={HONEYPOT_FIELD}
            tabindex={-1}
            autocomplete="off"
          />
        </label>
        <label class="sr" for={`email-${ein}`}>
          Email
        </label>
        <input
          id={`email-${ein}`}
          type="email"
          name="email"
          required
          maxlength={254}
          autocomplete="email"
          placeholder="you@organization.org"
        />
        <button type="submit">Notify me</button>
      </form>
      <p class="privacy">
        We store the email and this EIN to send that alert.{" "}
        <a href="/about#privacy">Privacy note</a>.
      </p>
    </aside>
  );
};

export const TrackThanks: FC<{
  canonical: string;
  signupUrl: string;
  ein: string;
  followRole: FollowRole;
  name?: string | null;
}> = ({ canonical, signupUrl, ein, followRole, name }) => (
  <Page
    title="You're set — funder-graph"
    description="Your alert is saved. OpenGrants tracks currently open grants and contracts."
    canonical={canonical}
    noindex
  >
    <div data-generate-lead="track">
      <p class="crumbs">
        <a href="/">funder-graph</a>
        {" › "}Track
      </p>
      <h1>You're set.</h1>
      <p class="lede prose">
        {name
          ? `We'll use the address you entered if ${niceName(name)} posts an open grant.`
          : "We'll use the address you entered when a matching open grant is posted."}{" "}
        OpenGrants tracks {APPROVED_OPEN_COUNT}. Create a free account to see what's open now.
      </p>
      <p>
        <a href={signupUrl} data-og-loop="track" data-og-placement="confirm-signup">
          Create a free OpenGrants account
        </a>
      </p>
      <p class="hint">
        {ein ? (
          <a href={followRole === "recipient" ? `/recipients/${ein}` : `/funders/${ein}`}>
            Back to this {followRole}
          </a>
        ) : (
          <a href="/">Back to funder-graph</a>
        )}
      </p>
    </div>
  </Page>
);

export const TrackError: FC<{ message: string; statusHint?: string }> = ({ message }) => (
  <Page title="Could not save that alert — funder-graph" description={message} noindex>
    <p class="crumbs">
      <a href="/">funder-graph</a>
      {" › "}Track
    </p>
    <h1>Could not save that alert</h1>
    <p class="prose">{message}</p>
    <p>
      <a href="/">Back to funder-graph</a>
    </p>
  </Page>
);

export const TrackUnsubscribed: FC<{ ok: boolean; skipped?: boolean }> = ({ ok, skipped }) => (
  <Page
    title={ok ? "Unsubscribed — funder-graph" : "Unsubscribe — funder-graph"}
    description="Stop alerts for a tracked funder."
    noindex
  >
    <p class="crumbs">
      <a href="/">funder-graph</a>
      {" › "}Unsubscribe
    </p>
    <h1>{ok ? "You're unsubscribed." : "Unsubscribe"}</h1>
    {skipped ? (
      <p class="prose">
        Unsubscribe is not configured on this deployment. Reply to any alert email, or write to the
        maintainers listed on the <a href="/about#privacy">privacy note</a>, and the row will be
        removed.
      </p>
    ) : ok ? (
      <p class="prose">That email and funder pair is no longer stored for alerts.</p>
    ) : (
      <p class="prose">
        That unsubscribe link is missing or no longer valid. Reply to any alert email, or see the{" "}
        <a href="/about#privacy">privacy note</a>.
      </p>
    )}
  </Page>
);

export const BadgeEmbed: FC<{ snippet: string; previewSrc: string; alt: string }> = ({
  snippet,
  previewSrc,
  alt,
}) => (
  <details class="badge-embed">
    <summary>Add this to your website</summary>
    <p class="hint">
      A small badge that links back to this page. Copy the HTML; no account is required.
    </p>
    <p>
      <img src={previewSrc} alt={alt} width="220" height="36" />
    </p>
    <textarea readonly rows={3}>
      {snippet}
    </textarea>
    <button type="button" data-badge-copy={snippet}>
      Copy HTML
    </button>
  </details>
);
