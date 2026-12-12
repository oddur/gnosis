import type { Context } from './env';

/**
 * Anonymous view counts for gnosis.to's usage statistics: one Aptabase event, `share_view`, each time the Worker serves
 * a link's envelope (the fetch that counts a view). It is sent from here, the Worker, never from the reader's browser:
 * Aptabase sees gnosis.to's server, not the reader's address or browser. Nothing from the request goes into it (no link
 * id, address, user agent or referrer), and each event has a new random session id, so two views can't be tied together.
 *
 * Aptabase's ingestion API (the format @aptabase/electron sends, and aptabase/aptabase's EventsController):
 * `POST https://<region>.aptabase.com/api/v0/event`, headers `App-Key` and `Content-Type: application/json`, body
 * `{timestamp, sessionId, eventName, systemProps, props}`. The key's middle part names the region (`A-EU-…`).
 *
 * At most one event per link per hour (getVersionBlob claims it in D1), so a script that loops on a link can't flood
 * the counts. `first` is still the link's first view: that view always makes the claim.
 *
 * Off when `APTABASE_APP_KEY` is empty. Sent after the response (`waitUntil`); a failure is logged by its name and
 * message only, and never changes the response.
 */

const REGIONS: Record<string, string> = { EU: 'https://eu.aptabase.com', US: 'https://us.aptabase.com' };
/** Aptabase requires an SDK version; this names the sender. An OS name keeps Aptabase from reading a User-Agent. */
const SYSTEM_PROPS = { isDebug: false, osName: 'gnosis.to', engineName: 'share-worker', sdkVersion: 'gnosis-share-worker@1' } as const;

export interface ViewProps {
  /** `latest` when the reader opened the link's newest version, `pinned` for an older one (a `v=` link). */
  version: 'latest' | 'pinned';
  /** Whether this was the link's first counted view. */
  first: boolean;
}

/** The ingestion URL for an app key, or null when the key names no known region. */
export function aptabaseEventUrl(appKey: string): string | null {
  const region = /^A-([A-Z]+)-\d+$/.exec(appKey)?.[1];
  return region && REGIONS[region] ? `${REGIONS[region]}/api/v0/event` : null;
}

export function trackView(ctx: Context, props: ViewProps): void {
  const appKey = ctx.env.APTABASE_APP_KEY?.trim();
  if (!appKey) return;
  const url = aptabaseEventUrl(appKey);
  const body = {
    timestamp: new Date(ctx.now()).toISOString(),
    sessionId: crypto.randomUUID(),
    eventName: 'share_view',
    systemProps: SYSTEM_PROPS,
    props: { version: props.version, first: props.first },
  };
  const sending = (async () => {
    if (!url) throw new Error('APTABASE_APP_KEY names no known region.');
    const response = await ctx.fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'App-Key': appKey },
      body: JSON.stringify(body),
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error(`Aptabase answered ${response.status}.`);
  })().catch((error: unknown) => {
    // Only the error's kind and message.
    console.warn('share usage event not sent:', error instanceof Error ? `${error.name}: ${error.message}` : 'unknown');
  });
  if (ctx.waitUntil) ctx.waitUntil(sending);
}
