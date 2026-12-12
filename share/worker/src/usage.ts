import type { Context, Env } from './env';
import { base64Url } from './http';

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
 * the counts. `first` is best effort: the first view always makes the claim, but if that send fails, the link's
 * first-view event is lost (the claim is not released).
 *
 * Off when `APTABASE_APP_KEY` is empty or names no known region: then nothing is claimed or sent. Sent after the response (`waitUntil`); a failure is logged by its name and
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

/** The ingestion URL and key when usage events are on; null when the key is empty or names no known region. */
function usageTarget(env: Env): { url: string; appKey: string } | null {
  const appKey = env.APTABASE_APP_KEY?.trim();
  const url = appKey ? aptabaseEventUrl(appKey) : null;
  return url && appKey ? { url, appKey } : null;
}

/** Whether share_view events are on: decides whether a view claims its hour at all. */
export const usageEnabled = (env: Env) => usageTarget(env) !== null;

/**
 * The rate_limits key that claims a link's event for the hour. The link id is keyed with the session secret, as
 * clientKey does for addresses, so rate_limits never holds a raw link id.
 */
export async function viewClaimKey(ctx: Context, linkId: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(ctx.env.SESSION_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`view-event:${linkId}`));
  return `view-event:${base64Url(new Uint8Array(mac).slice(0, 16))}`;
}

export function trackView(ctx: Context, props: ViewProps): void {
  const target = usageTarget(ctx.env);
  if (!target) return;
  const { url, appKey } = target;
  const body = {
    timestamp: new Date(ctx.now()).toISOString(),
    sessionId: crypto.randomUUID(),
    eventName: 'share_view',
    systemProps: SYSTEM_PROPS,
    props: { version: props.version, first: props.first },
  };
  const sending = (async () => {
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
