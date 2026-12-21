/**
 * Anonymous usage events for sharing and export, sent to Aptabase (`trackEvent`) only while Settings › Anonymous usage
 * analytics is on. Each event says how a feature was used, never what with: no link id, URL, title, PR or repository.
 * The props are fixed here, so a caller can't add one.
 *
 * - `share_link_created.commentRequested`: the user asked for a PR comment. Posts that happen are `share_comment_posted`.
 * - `share_link_deleted`: only when gnosis.to deleted the link, not for one it no longer had. `withComment` when its PR
 *   comment was deleted too.
 */
export type UsageEvent =
  | { name: 'share_signin'; props: { method: 'browser' | 'code' } }
  | { name: 'share_link_created'; props: { expiry: 7 | 30 | 90 | 'never'; preview: boolean; commentRequested: boolean } }
  | { name: 'share_comment_posted' }
  | { name: 'share_link_deleted'; props: { withComment: boolean } }
  | { name: 'export_html'; props: { encrypted: boolean } };

export type TrackUsage = (event: UsageEvent) => void;

/**
 * The app's tracker: asks `enabled` (the analytics preference) at each event, and sends nothing while it is off. A
 * send that fails is dropped: usage events never change what the user sees.
 */
export function createUsageTracker(enabled: () => boolean, send: (name: string, props?: Record<string, string | number | boolean>) => unknown): TrackUsage {
  return (event) => {
    try {
      if (!enabled()) return;
      const sent = send(event.name, 'props' in event ? { ...event.props } : undefined);
      if (sent instanceof Promise) sent.catch(() => {});
    } catch {
      // Dropped.
    }
  };
}
