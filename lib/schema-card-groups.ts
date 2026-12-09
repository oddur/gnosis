import { isMigrationPath, type SchemaReportRequest } from './schema-diff';
import type { ReviewGuide } from './types';
import { sourceForPath } from './workbench';

/** A request's identity: its revisions are immutable SHAs, so equal keys read the same report. */
export const schemaRequestKey = (request: SchemaReportRequest) =>
  JSON.stringify([
    request.url,
    request.baseRepo ?? '',
    request.headRepo ?? '',
    request.baseSha,
    request.headSha,
    [...request.files].sort((a, b) => a.path.localeCompare(b.path)).map((file) => [file.path, file.previousPath ?? '', file.status]),
  ]);

/** One PR's request, and the section's migration files in it: the path the report uses and the path the review uses. */
export interface SchemaCardGroup {
  request: SchemaReportRequest;
  files: { reportPath: string; reviewPath: string }[];
}

/**
 * The section's Postgres migrations, for its schema card (components/SchemaDiagramCard.tsx): grouped by PR, since a
 * stack's members each have their own revisions, each group's request naming every changed migration of its PR (the
 * other files in a folder change the order a migration replays in). The Explanation tab and an export
 * (lib/explanation-snapshot-build.ts) both read them here.
 */
export function sectionSchemaGroups(review: ReviewGuide | undefined, affectedFiles: readonly string[], prUrl: string): SchemaCardGroup[] {
  const own = affectedFiles.filter(isMigrationPath);
  if (!own.length || !review) return [];
  const changed = review.changedFiles?.length
    ? review.changedFiles.map((file) => ({ path: file.filename, previousPath: file.previousFilename, status: file.status }))
    : affectedFiles.map((path) => ({ path, previousPath: undefined, status: 'modified' }));
  const groups = new Map<string, SchemaCardGroup>();
  for (const reviewPath of own) {
    const { member, path } = sourceForPath(review, reviewPath);
    const url = member?.url ?? prUrl;
    const baseSha = member?.baseSha ?? review.baseSha;
    const headSha = member?.headSha ?? review.headSha;
    if (!baseSha || !headSha) continue;
    let group = groups.get(url);
    if (!group) {
      const files = changed.flatMap((file) => {
        const source = sourceForPath(review, file.path);
        if ((source.member?.url ?? prUrl) !== url || !isMigrationPath(source.path)) return [];
        const previous = file.previousPath && sourceForPath(review, file.previousPath).path;
        return [{ path: source.path, ...(previous ? { previousPath: previous } : {}), status: file.status }];
      });
      group = {
        request: {
          url,
          baseRepo: member?.baseRepo ?? review.baseRepo,
          headRepo: member?.headRepo ?? review.headRepo,
          baseSha,
          headSha,
          files,
        },
        files: [],
      };
      groups.set(url, group);
    }
    group.files.push({ reportPath: path, reviewPath });
  }
  return [...groups.values()];
}
