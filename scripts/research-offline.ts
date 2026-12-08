import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Octokit } from '@octokit/rest';
import * as TreeSitter from 'web-tree-sitter';
import { getProvider } from '../lib/provider';
import type { RawFindings } from '../lib/research-findings';
import type { ResearchDeps } from '../lib/research-pipeline';
import { createSyntaxEngine, syntaxLanguage } from '../lib/syntax-scope';
import { createResearchRepos } from '../src/research-repo';
import { createResearchRunner, type ResearchToolCall } from '../src/research-runner';
import { createResearchService } from '../src/research-service';

/**
 * The real research step for the evals, offline: the research service, clone and MCP server (`src/research-*.ts`),
 * with the MCP server under Node through scripts/research-mcp-stdio.ts, and GitHub reads off (the `gh_*` tools answer
 * "not found"). The repositories are local ones the eval makes (scripts/research-eval-lib.ts
 * `materializeResearchCase`); `remote` maps a repository name to its `file://` URL. Used by the research eval and the
 * comprehension eval's research mode. Model calls go through the provider, so a wrapped provider counts them.
 */

const notFound = () => Promise.reject(Object.assign(new Error('Not Found'), { status: 404 }));
/** No GitHub: GraphQL and every REST method (`rest.<namespace>.<method>`) answer "not found". */
const offline = {
  graphql: notFound,
  rest: new Proxy({}, { get: () => new Proxy({}, { get: () => notFound }) }),
} as unknown as Octokit;

export interface OfflineResearch {
  deps: ResearchDeps;
  /** Where the research clone fetches `repo` from. */
  setRemote(repo: string, url: string): void;
  dispose(): Promise<void>;
}

export function createOfflineResearch(options: {
  /** A folder for the research clones. */
  root: string;
  onToolCall?: (topicId: string, call: ResearchToolCall) => void;
  /** Sees every researcher's raw answer. */
  onRaw?: (raw: RawFindings) => void;
}): OfflineResearch {
  const assets = path.resolve(__dirname, '../src/assets/tree-sitter');
  const engine = createSyntaxEngine(TreeSitter, {
    runtime: async () => new Uint8Array(await fs.readFile(require.resolve('web-tree-sitter/web-tree-sitter.wasm'))),
    grammar: async (language) => new Uint8Array(await fs.readFile(path.join(assets, `${language}.wasm`))),
    tags: (name) => fs.readFile(path.join(assets, `${name}-tags.scm`), 'utf8'),
  });
  const remotes = new Map<string, string>();
  const repos = createResearchRepos({
    directory: () => path.join(options.root, 'research'),
    context: () => ({ account: 'eval', token: '' }),
    remote: (repo) => remotes.get(repo) ?? 'file:///nowhere',
  });
  const service = createResearchService({
    repos,
    github: () => offline,
    references: async (file, text, symbol) => {
      const language = syntaxLanguage(file);
      return language ? engine.references(language, text, symbol) : undefined;
    },
    // The server under Node with tsx, by absolute paths: the CLI starts it in its own folder.
    server: () => ({
      command: process.execPath,
      args: ['--import', pathToFileURL(require.resolve('tsx')).href, path.join(__dirname, 'research-mcp-stdio.ts')],
    }),
  });
  const runner = createResearchRunner({
    service,
    repos,
    github: () => offline,
    generate: (name) => (generateOptions) => getProvider(name).generate(generateOptions),
    ...(options.onToolCall ? { onToolCall: options.onToolCall } : {}),
  });
  return {
    deps: {
      readAtRev: runner.readAtRev,
      blobIds: runner.blobIds,
      runResearch: async (...args: Parameters<typeof runner.runResearch>) => {
        const raw = await runner.runResearch(...args);
        options.onRaw?.(raw);
        return raw;
      },
    },
    setRemote: (repo, url) => remotes.set(repo, url),
    dispose: () => service.dispose(),
  };
}
