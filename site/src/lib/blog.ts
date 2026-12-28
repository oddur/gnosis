// Shared by the blog pages and the feed.

/** "28 December 2026". Dates are calendar days, so they are read and written in UTC. */
export function formatPostDate(date: Date): string {
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** Posts newest first. */
export function newestFirst<T extends { data: { date: Date } }>(posts: T[]): T[] {
  return [...posts].sort((a, b) => b.data.date.getTime() - a.data.date.getTime());
}
