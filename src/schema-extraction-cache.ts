import fs from 'node:fs/promises';
import path from 'node:path';
import type { ModelExtraction } from '../lib/schema-dialects/model';
import type { ExtractionCache } from './schema-diff-service';

/**
 * The model reader's extractions on disk (src/schema-diff-service.ts), one JSON file per key (blob, provider, model and
 * prompt version). A merged migration never changes, so an extraction serves every later PR that replays it. Least
 * recently used entries go past `limit`: a read touches its file's time.
 */
export function createExtractionCache(dir: string, limit = 2_000, now = () => Date.now()): ExtractionCache & { size(): Promise<number> } {
  const file = (key: string) => path.join(dir, `${key.replace(/[^a-f0-9]/gi, '')}.json`);
  const valid = (value: unknown): value is ModelExtraction =>
    !!value &&
    typeof value === 'object' &&
    typeof (value as ModelExtraction).dialect === 'string' &&
    !!(value as Partial<ModelExtraction>).ops &&
    Array.isArray((value as ModelExtraction).ops.ops);
  let pruning: Promise<void> | undefined;
  const prune = async () => {
    const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((name) => name.endsWith('.json'));
    if (names.length <= limit) return;
    const stats = await Promise.all(
      names.map(async (name) => ({ name, time: (await fs.stat(path.join(dir, name)).catch(() => undefined))?.mtimeMs ?? 0 }))
    );
    stats.sort((a, b) => a.time - b.time || (a.name < b.name ? -1 : 1));
    await Promise.all(stats.slice(0, names.length - limit).map((entry) => fs.rm(path.join(dir, entry.name), { force: true })));
  };
  return {
    async get(key) {
      try {
        const value: unknown = JSON.parse(await fs.readFile(file(key), 'utf8'));
        if (!valid(value)) return undefined;
        const time = new Date(now());
        await fs.utimes(file(key), time, time).catch(() => {});
        return value;
      } catch {
        return undefined;
      }
    },
    async set(key, value) {
      await fs.mkdir(dir, { recursive: true });
      const target = file(key);
      const temp = `${target}.${process.pid}.tmp`;
      await fs.writeFile(temp, JSON.stringify(value));
      await fs.rename(temp, target);
      const time = new Date(now());
      await fs.utimes(target, time, time).catch(() => {});
      pruning ??= prune().finally(() => (pruning = undefined));
      await pruning;
    },
    size: async () => (await fs.readdir(dir).catch(() => [] as string[])).filter((name) => name.endsWith('.json')).length,
  };
}
