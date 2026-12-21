import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { PassThrough } from 'node:stream';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import type { Octokit } from '@octokit/rest';
import { buildGroundingMaterial, checkGrounding } from '../lib/explanation-grounding';
import { groundExplanationSections } from '../lib/explanation-grounding-pass';
import type { GenerateOptions } from '../lib/provider';
import { checkFindings, parseFindings, ResearchUnavailableError, type ResearchPr, type ResearchRunOptions } from '../lib/research-findings';
import { runResearchMcpServer, runResearchSearchHook } from '../lib/research-mcp-server';
import { runTopicResearch, sectionFindingMaterial } from '../lib/research-pipeline';
import { findingsBlock, normalizeOpenQuestions, researcherMessage, researcherSystem } from '../lib/research-prompt';
import { createResearchRepos } from '../src/research-repo';
import { createResearchRunner, researchCallBudget, resultRevs, RESEARCH_WRITE_MARGIN_MS } from '../src/research-runner';
import { createResearchService, type ResearchRun } from '../src/research-service';
import { RESEARCH_REPO_TOOL_DEFINITIONS } from '../lib/research-tools-types';

/**
 * The research runner (src/research-runner.ts) against a real research service over a temporary Git repository: a
 * fake provider stands in for the CLI and speaks MCP to the real gnosis_research server, whose channel and tools are
 * real. No model calls.
 */
const exec = promisify(execFile);

const BASE_PRICE = `export function applyDiscount(total: number, percent: number) {
  return total - (total * percent) / 100;
}
`;
const HEAD_PRICE = `export function applyDiscount(total: number, percent: number) {
  if (percent > 50) throw new RangeError('percent');
  return total - (total * percent) / 100;
}
`;
const CHECKOUT = `import { applyDiscount } from './price';

export function checkout(total: number) {
  return applyDiscount(total, 10);
}
`;
const OTHER_FILE = 'export const limit = 50;\n';

/** A served repository with a base and a head commit, which the research clone fetches from. */
async function served(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gnosis-research-runner-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const work = path.join(root, 'work');
  await fs.mkdir(path.join(work, 'src'), { recursive: true });
  const git = async (cwd: string, ...args: string[]) =>
    (await exec('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd })).stdout.trim();
  await git(work, 'init', '-q', '-b', 'main');
  await fs.writeFile(path.join(work, 'src/price.ts'), BASE_PRICE);
  await fs.writeFile(path.join(work, 'src/checkout.ts'), CHECKOUT);
  await git(work, 'add', '-A');
  await git(work, 'commit', '-q', '-m', 'base');
  const baseSha = await git(work, 'rev-parse', 'HEAD');
  await fs.writeFile(path.join(work, 'src/price.ts'), HEAD_PRICE);
  await git(work, 'commit', '-q', '-am', 'head');
  const headSha = await git(work, 'rev-parse', 'HEAD');
  const bare = path.join(root, 'shop.git');
  await git(root, 'clone', '-q', '--bare', work, bare);
  await git(bare, 'config', 'uploadpack.allowFilter', 'true');
  await git(bare, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  return { root, url: `file://${bare}`, baseSha, headSha };
}

const OTHER_SHA = 'c'.repeat(40);

/** GitHub for gh_file and readAtRev's other-repository reads: one private repository and one file in another. */
function fakeGitHub() {
  const reads: string[] = [];
  const client = {
    graphql: () =>
      Promise.resolve({
        repository: {
          isPrivate: true,
          pullRequest: {
            headRefOid: '',
            title: 'Cap discounts',
            url: 'https://github.com/acme/shop/pull/7',
            body: '',
            author: { login: 'a' },
            comments: { totalCount: 0, nodes: [] },
            reviews: { totalCount: 0, nodes: [] },
            reviewThreads: { totalCount: 0, nodes: [] },
            closingIssuesReferences: { nodes: [] },
          },
        },
      }),
    rest: {
      repos: {
        getCommit: () => Promise.resolve({ data: { sha: OTHER_SHA } }),
        getContent: ({ owner, repo, path: file, ref }: { owner: string; repo: string; path: string; ref: string }) => {
          reads.push(`${owner}/${repo}:${file}@${ref}`);
          if (`${owner}/${repo}` !== 'acme/limits' || file !== 'src/limit.ts' || ref !== OTHER_SHA)
            return Promise.reject(Object.assign(new Error('Not Found'), { status: 404 }));
          return Promise.resolve({
            data: { type: 'file', size: OTHER_FILE.length, content: Buffer.from(OTHER_FILE).toString('base64') },
          });
        },
      },
    },
  };
  return { reads, client: () => client as unknown as Octokit };
}

/** A real research service on the served repository; every run it starts is recorded with its dispose count. */
async function fixture(t: TestContext, extra: Partial<Parameters<typeof createResearchService>[0]> = {}) {
  const repo = await served(t);
  const repos = createResearchRepos({
    directory: () => path.join(repo.root, 'research'),
    context: () => ({ account: 'tester', token: '' }),
    remote: () => repo.url,
  });
  const github = fakeGitHub();
  const service = createResearchService({
    repos,
    github: github.client,
    // A call is a line with `symbol(` outside an import: enough for the fixture's TypeScript.
    references: (_file, text, symbol) =>
      Promise.resolve(
        text
          .split('\n')
          .flatMap((line, index) =>
            line.includes(`${symbol}(`) && !line.startsWith('export function')
              ? [{ line: index + 1, kind: 'call' }]
              : []
          )
      ),
    server: () => ({ command: 'unused', args: [] }),
    ...extra,
  });
  t.after(() => service.dispose());
  const runs: { run: ResearchRun; disposed: number; directory?: string }[] = [];
  const recorded: typeof service = {
    ...service,
    startRun: async (options) => {
      const run = await service.startRun(options);
      if (run.status !== 'ready') return run;
      const entry: (typeof runs)[number] = { run, disposed: 0 };
      const config = run.tools.args[run.tools.args.indexOf('--mcp-config') + 1];
      if (config) entry.directory = path.dirname(config);
      runs.push(entry);
      return {
        ...run,
        dispose: () => {
          entry.disposed++;
          return run.dispose();
        },
      };
    },
  };
  const pr: ResearchPr = {
    repo: 'acme/shop',
    baseSha: repo.baseSha,
    headSha: repo.headSha,
    title: 'Cap discounts at 50%',
    number: 7,
    touchedPaths: ['src/price.ts'],
  };
  return { repo, repos, github, service: recorded, runs, pr };
}

interface McpResponse {
  id: number;
  result?: { content?: { text: string }[]; isError?: boolean };
  error?: { message: string };
}

/**
 * The CLI, faked: it reads the MCP config Claude would get, starts the real gnosis_research server on in-memory
 * stdio, and lets `script` make tool calls before it answers.
 */
function fakeClaude(
  script: (
    call: (name: string, args: Record<string, unknown>) => Promise<unknown>,
    options: GenerateOptions
  ) => Promise<string>
) {
  const seen: GenerateOptions[] = [];
  const generate = async (options: GenerateOptions) => {
    seen.push(options);
    const args = options.researchTools?.args ?? [];
    assert.deepEqual(args.slice(2), [
      '--strict-mcp-config',
      '--tools',
      '',
      '--allowedTools',
      'mcp__gnosis_research__*',
    ]);
    const config = JSON.parse(await fs.readFile(args[args.indexOf('--mcp-config') + 1], 'utf8')) as {
      mcpServers: { gnosis_research: { env: Record<string, string> } };
    };
    const input = new PassThrough();
    const output = new PassThrough();
    const waiting = new Map<number, (response: McpResponse) => void>();
    readline.createInterface({ input: output }).on('line', (line) => {
      const response = JSON.parse(line) as McpResponse;
      waiting.get(response.id)?.(response);
    });
    const done = runResearchMcpServer({ input, output, env: config.mcpServers.gnosis_research.env });
    let serial = 0;
    const request = (method: string, params: unknown) =>
      new Promise<McpResponse>((resolve) => {
        const id = ++serial;
        waiting.set(id, resolve);
        input.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });
    await request('initialize', { protocolVersion: '2025-06-18' });
    const call = async (name: string, toolArgs: Record<string, unknown>) => {
      const response = await request('tools/call', { name, arguments: toolArgs });
      const text = response.result?.content?.[0]?.text ?? '';
      if (response.result?.isError) throw new Error(text);
      return JSON.parse(text) as unknown;
    };
    try {
      return await script(call, options);
    } finally {
      input.end();
      await done;
    }
  };
  return { seen, generate };
}

const TOPIC = {
  id: 'slide-1',
  title: 'Discount cap',
  narrativeBrief: 'applyDiscount now refuses big discounts.',
  files: ['src/price.ts'],
};
const QUESTIONS = ['Who calls applyDiscount, and with what percent?'];

function options(pr: ResearchPr, signal = new AbortController().signal): ResearchRunOptions {
  return {
    pr,
    signal,
    maxLookups: 10,
    systemPrompt: researcherSystem(10),
    content: researcherMessage(TOPIC, QUESTIONS, pr),
    model: { provider: 'claude', model: 'claude-opus-5-5' as GenerateOptions['model'] },
  };
}

/** The researcher's answer: one fact citing the caller it read, one citing the other repository's file. */
const findingsJson = (pr: ResearchPr, checkoutLine: number) =>
  JSON.stringify({
    findings: [
      {
        id: 'F1',
        claim: '`checkout` calls `applyDiscount` with 10 percent.',
        kind: 'fact',
        // The caller's function, from its signature to the call.
        citations: [
          {
            repo: pr.repo,
            path: 'src/checkout.ts',
            rev: pr.headSha,
            startLine: checkoutLine - 1,
            endLine: checkoutLine,
          },
        ],
        checked: 'references at head, then read the caller',
      },
      {
        id: 'F2',
        claim: 'The shared `limit` is 50.',
        kind: 'fact',
        citations: [{ repo: 'acme/limits', path: 'src/limit.ts', rev: OTHER_SHA, startLine: 1, endLine: 1 }],
        checked: 'gh_file in acme/limits',
      },
    ],
  });

/** The fake researcher's work: references, a read of the caller, a file in another repository. */
const research = (pr: ResearchPr) =>
  fakeClaude(async (call) => {
    const references = (await call('references', { symbol: 'applyDiscount', rev: 'head', wholeRepo: true })) as {
      references: { path: string; startLine: number }[];
    };
    const caller = references.references.find((reference) => reference.path === 'src/checkout.ts');
    assert.ok(caller, JSON.stringify(references));
    await call('read', { path: 'src/checkout.ts', rev: 'head' });
    await call('gh_file', { repo: 'acme/limits', path: 'src/limit.ts', ref: 'main' });
    return findingsJson(pr, caller.startLine);
  });

void test('a run calls the provider with only the research tools and returns lookups, revisions and callers', async (t) => {
  const { service, repos, github, runs, pr } = await fixture(t);
  const fake = research(pr);
  const runner = createResearchRunner({ service, repos, github: github.client, generate: () => fake.generate });
  const raw = await runner.runResearch(TOPIC, QUESTIONS, options(pr));

  assert.equal(fake.seen.length, 1);
  assert.equal(fake.seen[0].isolated, true);
  assert.equal(fake.seen[0].systemPrompt, researcherSystem(10));
  assert.match(fake.seen[0].content, /<open_questions>\n1\. Who calls applyDiscount/);
  // A whole-repository references search costs 3, the read and gh_file 1 each.
  assert.equal(raw.lookups, 5);
  assert.deepEqual(raw.callersChecked, ['applyDiscount']);
  const revs = (raw.revs ?? []).map((rev) => `${rev.repo}@${rev.rev}`).sort();
  assert.deepEqual(revs, [`acme/limits@${OTHER_SHA}`, `acme/shop@${pr.headSha}`]);
  assert.match(String(raw.output), /"F1"/);
  // Disposed: the run's folder, with its MCP config and socket, is gone.
  assert.equal(runs.length, 1);
  assert.equal(runs[0].disposed, 1);
  assert.ok(runs[0].directory);
  await assert.rejects(fs.stat(runs[0].directory));
});

void test('Codex gets the research server in its per-run settings', async (t) => {
  const { service, repos, github, runs, pr } = await fixture(t);
  const seen: GenerateOptions[] = [];
  const runner = createResearchRunner({
    service,
    repos,
    github: github.client,
    generate: () => (call) => {
      seen.push(call);
      return Promise.resolve('{"findings": []}');
    },
  });
  const raw = await runner.runResearch(TOPIC, QUESTIONS, {
    ...options(pr),
    model: { provider: 'codex', model: 'gpt-5.5' as GenerateOptions['model'] },
  });
  assert.equal(raw.lookups, 0);
  const args = seen[0].researchTools?.args ?? [];
  assert.ok(args.includes('mcp_servers.gnosis_research.default_tools_approval_mode="approve"'), args.join(' '));
  assert.ok(Object.keys(seen[0].researchTools?.env ?? {}).includes('GNOSIS_RESEARCH_TOKEN'));
  assert.equal(runs[0].disposed, 1);
});

void test('cancelling mid-run stops the provider and disposes the run', async (t) => {
  const { service, repos, github, runs, pr } = await fixture(t);
  const controller = new AbortController();
  let reached!: () => void;
  const atWait = new Promise<void>((resolve) => (reached = resolve));
  const fake = fakeClaude(async (call, generateOptions) => {
    await call('read', { path: 'src/price.ts', rev: 'base' });
    reached();
    // The CLI runs until it is cancelled, as spawnCliStreaming does on abort.
    await new Promise<void>((_, reject) =>
      generateOptions.signal?.addEventListener('abort', () => reject(new Error('GNOSIS_CANCELLED')), { once: true })
    );
    return '';
  });
  const runner = createResearchRunner({ service, repos, github: github.client, generate: () => fake.generate });
  const running = runner.runResearch(TOPIC, QUESTIONS, options(pr, controller.signal));
  await atWait;
  controller.abort(new Error('cancelled'));
  await assert.rejects(running, /cancelled/);
  assert.equal(runs[0].disposed, 1);
  assert.ok(runs[0].directory);
  await assert.rejects(fs.stat(runs[0].directory));
});

void test('a run that cannot start, or a provider or CLI that is missing, is unavailable with the reason', async (t) => {
  const { service, repos, github, runs, pr } = await fixture(t);
  const unavailable = (pattern: RegExp) => (error: unknown) =>
    error instanceof ResearchUnavailableError &&
    error.name === 'ResearchUnavailableError' &&
    pattern.test(error.message);
  const never = () => () => Promise.reject(new Error('not called'));

  const closed = createResearchRunner({
    service: {
      startRun: () =>
        Promise.resolve({ status: 'unavailable', reason: 'The research clone was not ready within 45 seconds.' }),
    },
    repos,
    github: github.client,
    generate: never,
  });
  await assert.rejects(closed.runResearch(TOPIC, QUESTIONS, options(pr)), unavailable(/not ready within 45 seconds/));

  const runner = (generate: Parameters<typeof createResearchRunner>[0]['generate']) =>
    createResearchRunner({ service, repos, github: github.client, generate });
  await assert.rejects(
    runner(() => undefined).runResearch(TOPIC, QUESTIONS, options(pr)),
    unavailable(/cannot run research/)
  );
  await assert.rejects(
    runner(never).runResearch(TOPIC, QUESTIONS, { ...options(pr), model: undefined }),
    unavailable(/No model/)
  );
  // A missing CLI, or one too old for the tool flags, is unavailable; the run is still disposed.
  await assert.rejects(
    runner(() => () => Promise.reject(new Error('Claude CLI not found at "claude". Install it.'))).runResearch(
      TOPIC,
      QUESTIONS,
      options(pr)
    ),
    unavailable(/CLI not found/)
  );
  await assert.rejects(
    runner(() => () => Promise.reject(new Error("error: unknown option '--strict-mcp-config'"))).runResearch(
      TOPIC,
      QUESTIONS,
      options(pr)
    ),
    unavailable(/cannot use the research tools/)
  );
  // Any other failure is a failure, not unavailability.
  await assert.rejects(
    runner(() => () => Promise.reject(new Error('rate limited'))).runResearch(TOPIC, QUESTIONS, options(pr)),
    (error: unknown) =>
      error instanceof Error && error.name !== 'ResearchUnavailableError' && /rate limited/.test(error.message)
  );
  assert.equal(runs.length, 3);
  assert.deepEqual(
    runs.map((run) => run.disposed),
    [1, 1, 1]
  );
});

void test('readAtRev reads the pinned base and head from the clone, other repositories only at returned commits', async (t) => {
  const { service, repos, github, pr } = await fixture(t);
  const fake = research(pr);
  const runner = createResearchRunner({ service, repos, github: github.client, generate: () => fake.generate });
  // Before a run nothing is pinned.
  assert.equal(await runner.readAtRev(pr.repo, 'src/price.ts', pr.headSha), undefined);
  await runner.runResearch(TOPIC, QUESTIONS, options(pr));

  assert.equal(await runner.readAtRev(pr.repo, 'src/price.ts', pr.baseSha), BASE_PRICE);
  assert.equal(await runner.readAtRev('ACME/shop', 'src/price.ts', pr.headSha.toUpperCase()), HEAD_PRICE);
  assert.equal(await runner.readAtRev(pr.repo, 'src/missing.ts', pr.headSha), undefined);
  assert.equal(await runner.readAtRev(pr.repo, 'src', pr.headSha), undefined);
  assert.equal(await runner.readAtRev(pr.repo, '../secrets', pr.headSha), undefined);
  // Any other commit of the PR's repository is refused, even one that exists in the clone's remote.
  assert.equal(await runner.readAtRev(pr.repo, 'src/price.ts', 'd'.repeat(40)), undefined);
  // Another repository: only at the commit gh_file returned.
  const before = github.reads.length;
  assert.equal(await runner.readAtRev('acme/limits', 'src/limit.ts', OTHER_SHA), OTHER_FILE);
  assert.equal(await runner.readAtRev('acme/limits', 'src/limit.ts', 'e'.repeat(40)), undefined);
  assert.equal(await runner.readAtRev('acme/other', 'src/limit.ts', OTHER_SHA), undefined);
  assert.deepEqual(github.reads.slice(before), [`acme/limits:src/limit.ts@${OTHER_SHA}`]);
});

void test('blobIds reads blob ids at the base or head from the clone’s trees, and pins the PR for readAtRev', async (t) => {
  const { repo, service, repos, github, pr } = await fixture(t);
  const runner = createResearchRunner({ service, repos, github: github.client, generate: () => undefined });
  const bare = repo.url.replace('file://', '');
  const id = async (rev: string, file: string) =>
    (await exec('git', ['rev-parse', `${rev}:${file}`], { cwd: bare })).stdout.trim();
  const head = await runner.blobIds(pr, pr.headSha, ['src/price.ts', 'src/checkout.ts', 'src/missing.ts', 'src', '../x']);
  assert.deepEqual(
    [...head.entries()].sort(),
    [
      ['src/checkout.ts', await id(pr.headSha, 'src/checkout.ts')],
      ['src/price.ts', await id(pr.headSha, 'src/price.ts')],
    ]
  );
  const base = await runner.blobIds(pr, pr.baseSha, ['src/price.ts', 'src/checkout.ts']);
  // The changed file has another blob at base; the unchanged one the same.
  assert.notEqual(base.get('src/price.ts'), head.get('src/price.ts'));
  assert.equal(base.get('src/checkout.ts'), head.get('src/checkout.ts'));
  // Only the PR's two commits.
  assert.equal((await runner.blobIds(pr, 'd'.repeat(40), ['src/price.ts'])).size, 0);
  // With no research call, the cache's re-check can read the pinned commits.
  assert.equal(await runner.readAtRev(pr.repo, 'src/price.ts', pr.headSha), HEAD_PRICE);
});

void test('a call’s budget is its lookups and stays inside the research deadline', () => {
  assert.deepEqual(researchCallBudget({ maxLookups: 15 }, 0), {
    toolUses: 15,
    resultBytes: 512 * 1024,
    wallMs: 100_000,
  });
  assert.equal(researchCallBudget({ maxLookups: 25, deadline: 60_000 }, 0).wallMs, 60_000 - RESEARCH_WRITE_MARGIN_MS);
  assert.equal(researchCallBudget({ maxLookups: 10, deadline: 1_000 }, 0).wallMs, 1_000);
  assert.deepEqual(
    resultRevs({
      matches: [{ repo: 'a/b', rev: 'ABCDEF1', path: 'x' }],
      commits: [{ repo: 'a/b', sha: 'f'.repeat(40) }],
    }),
    [{ repo: 'a/b', rev: 'abcdef1' }]
  );
});

void test('end to end: planned questions, research, checked findings, the writer’s findings block and [F#] grounding', async (t) => {
  const { service, repos, github, pr } = await fixture(t);
  const fake = research(pr);
  const runner = createResearchRunner({ service, repos, github: github.client, generate: () => fake.generate });
  // The planner's topic, with its open questions as the planner returned them.
  const planned = { ...TOPIC, openQuestions: normalizeOpenQuestions([...QUESTIONS, 7, '  ']) };
  assert.deepEqual(planned.openQuestions, QUESTIONS);

  const outcome = await runTopicResearch({
    topics: [planned, { id: 'slide-2', title: 'Docs', narrativeBrief: '', files: [] }],
    pr,
    deps: runner,
    model: { provider: 'claude', model: 'claude-opus-5-5' as GenerateOptions['model'] },
  });
  assert.equal(outcome.summary.topics, 1);
  assert.equal(outcome.summary.lookups, 5);
  assert.equal(outcome.summary.kept, 2);
  assert.equal(outcome.summary.dropped, 0);
  assert.deepEqual(outcome.summary.callers, ['applyDiscount']);
  const findings = outcome.findings.get('slide-1') ?? [];
  assert.deepEqual(
    findings.map((finding) => [finding.id, finding.kind]),
    [
      ['F1', 'fact'],
      ['F2', 'fact'],
    ]
  );
  const sources = outcome.sources.get('slide-1') ?? [];
  assert.match(sources.find((source) => source.id === 'F1')?.text ?? '', /return applyDiscount\(total, 10\);/);
  assert.equal(sources.find((source) => source.id === 'F2')?.text, OTHER_FILE.trimEnd());

  // The writer reads the findings beside its diff.
  const diff = `--- src/price.ts (modified) [h1]\n@@ -1,3 +1,4 @@\n export function applyDiscount(total: number, percent: number) {\n+  if (percent > 50) throw new RangeError('percent');\n`;
  const context = diff + findingsBlock(findings, sources);
  assert.match(context, /<research_findings>\n\[F1\] fact: `checkout` calls `applyDiscount` with 10 percent\./);
  assert.match(
    context,
    /acme\/shop:src\/checkout\.ts:\d+-\d+ @ [0-9a-f]{12}\n\s+export function checkout\(total: number\) \{\n\s+return applyDiscount\(total, 10\);/
  );

  // Grounding: `checkout` is only in the finding's lines, so it needs [F1]; without it the sentence goes.
  const all = findings.map((finding) => ({ id: finding.id, kind: finding.kind }));
  const groundingSources = { diff: [diff], findings: sectionFindingMaterial(all, sources) };
  const material = buildGroundingMaterial(groundingSources);
  assert.deepEqual(checkGrounding('Only `checkout` calls it, with 10 percent [F1].', material), []);
  assert.ok(checkGrounding('Only `checkout` calls it, with 10 percent.', material).length > 0);
  assert.ok(checkGrounding('A nightly job calls it [F9].', material).length > 0);
  const grounded = await groundExplanationSections(
    [
      {
        draft: {
          narrative: 'Discounts above 50 now throw. Only `checkout` calls it [F1]. A nightly job calls it too [F9].',
        },
        sources: groundingSources,
      },
    ],
    { model: 'claude-opus-5-5', generate: () => Promise.reject(new Error('no rewrite')) }
  );
  assert.equal(grounded.sections[0].narrative, 'Discounts above 50 now throw. Only `checkout` calls it [F1].');
  assert.equal(grounded.stats.removed, 1);
});

void test('the researcher prompt names exactly the tools the MCP server defines', () => {
  const prompt = researcherSystem(10);
  const defined = new Set(RESEARCH_REPO_TOOL_DEFINITIONS.map((tool) => tool.name as string));
  for (const name of defined) assert.match(prompt, new RegExp(`\\b${name}\\b`), `the prompt names ${name}`);
  // Every tool-like name (snake_case) the prompt mentions is a defined tool, so a renamed tool cannot linger.
  const mentioned = [...prompt.matchAll(/\b[a-z]+(?:_[a-z]+)+\b/g)].map((match) => match[0]);
  assert.ok(mentioned.length >= 2);
  for (const name of mentioned) assert.ok(defined.has(name), `${name} is not a research tool`);
  assert.doesNotMatch(prompt, /(?<!gh_)\bpr_discussion\b/);
});

void test('a call’s wall time is read once its clone is ready, so preparing the clone does not eat into it', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  const repos = {
    // The clone takes 30 seconds to prepare.
    ensureResearchRepo: () => {
      t.mock.timers.tick(30_000);
      return Promise.resolve({
        status: 'ready' as const,
        gitDir: '',
        repo: 'acme/shop',
        baseSha: 'a'.repeat(40),
        headSha: 'b'.repeat(40),
        git: () => Promise.reject(new Error('unused')),
        prefetch: () => Promise.resolve(),
        release: () => {},
      });
    },
  };
  const service = createResearchService({
    repos,
    github: () => ({}) as Octokit,
    references: () => Promise.resolve(undefined),
    server: () => ({ command: 'unused', args: [] }),
  });
  t.after(() => service.dispose());
  let budget: unknown;
  const runner = createResearchRunner({
    service,
    repos,
    github: () => ({}) as Octokit,
    generate: () => async (call) => {
      const args = call.researchTools?.args ?? [];
      const config = JSON.parse(await fs.readFile(args[args.indexOf('--mcp-config') + 1], 'utf8')) as {
        mcpServers: { gnosis_research: { env: Record<string, string> } };
      };
      budget = JSON.parse(config.mcpServers.gnosis_research.env.GNOSIS_RESEARCH_BUDGET);
      return '{"findings": []}';
    },
  });
  const pr: ResearchPr = { repo: 'acme/shop', baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40), title: 'T' };
  await runner.runResearch(TOPIC, QUESTIONS, { ...options(pr), maxLookups: 15, deadline: 120_000 });
  // 120 s deadline − 30 s preparing − the margin for writing the findings.
  assert.deepEqual(budget, {
    toolUses: 15,
    resultBytes: 512 * 1024,
    wallMs: 120_000 - 30_000 - RESEARCH_WRITE_MARGIN_MS,
  });
});

void test('each tool call reaches onToolCall with its input, and its result or error', async (t) => {
  const { service, repos, github, pr } = await fixture(t);
  const calls: { topic: string; tool: string; outcome: string; error?: string; result?: unknown }[] = [];
  const fake = fakeClaude(async (call) => {
    await call('read', { path: 'src/price.ts', rev: 'base' });
    await call('read', { path: 'src/missing.ts', rev: 'base' }).catch(() => undefined);
    return '{"findings": []}';
  });
  const runner = createResearchRunner({
    service,
    repos,
    github: github.client,
    generate: () => fake.generate,
    onToolCall: (topic, call) => calls.push({ topic, ...call }),
  });
  await runner.runResearch(TOPIC, QUESTIONS, options(pr));
  assert.deepEqual(
    calls.map((call) => [call.topic, call.tool, call.outcome]),
    [
      ['slide-1', 'read', 'ok'],
      ['slide-1', 'read', 'error'],
    ]
  );
  assert.match(String((calls[0].result as { text?: string }).text), /applyDiscount/);
  assert.match(calls[1].error ?? '', /No file/);
});

// ── Web lookups ─────────────────────────────────────────────────────────────

const WEB_PAGE_TEXT =
  'RangeError: The value is outside the range of allowed values. A RangeError is thrown when a number is outside the range a function accepts.';

/** A web-capable service: the hook command is set, and pages come from a stub instead of the network. */
async function webFixture(t: TestContext) {
  const fetched: string[] = [];
  const base = await fixture(t, {
    server: () => ({ command: 'unused', args: [], hookArgs: ['--hook'] }),
    fetchPage: (url) => {
      fetched.push(url);
      return Promise.resolve({ url, finalUrl: url, title: 'RangeError', text: WEB_PAGE_TEXT, truncated: false });
    },
  });
  return { ...base, fetched };
}

/**
 * Claude with web lookups, faked: WebSearch runs the real hook against the run's channel, and the stream reports the
 * call and its result as Claude's would. `bypass` reports a search that ran without asking the hook.
 */
function fakeWebClaude(script: (tools: {
  call: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  search: (
    query: string,
    options?: { bypass?: boolean; extra?: Record<string, unknown>; results?: string }
  ) => Promise<string>;
}) => Promise<string>) {
  const seen: GenerateOptions[] = [];
  const generate = async (options: GenerateOptions) => {
    seen.push(options);
    const args = options.researchTools?.args ?? [];
    const config = JSON.parse(await fs.readFile(args[args.indexOf('--mcp-config') + 1], 'utf8')) as {
      mcpServers: { gnosis_research: { env: Record<string, string> } };
    };
    const input = new PassThrough();
    const output = new PassThrough();
    const waiting = new Map<number, (response: McpResponse) => void>();
    readline.createInterface({ input: output }).on('line', (line) => {
      const response = JSON.parse(line) as McpResponse;
      waiting.get(response.id)?.(response);
    });
    const done = runResearchMcpServer({ input, output, env: config.mcpServers.gnosis_research.env });
    let serial = 0;
    const request = (method: string, params: unknown) =>
      new Promise<McpResponse>((resolve) => {
        const id = ++serial;
        waiting.set(id, resolve);
        input.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });
    await request('initialize', { protocolVersion: '2025-06-18' });
    const call = async (name: string, toolArgs: Record<string, unknown>) => {
      const response = await request('tools/call', { name, arguments: toolArgs });
      const text = response.result?.content?.[0]?.text ?? response.error?.message ?? '';
      if (response.result?.isError || response.error) throw new Error(text);
      return JSON.parse(text) as unknown;
    };
    let searches = 0;
    const search = async (
      query: string,
      { bypass = false, extra = {}, results = 'results' }: { bypass?: boolean; extra?: Record<string, unknown>; results?: string } = {}
    ) => {
      const id = `search-${++searches}`;
      options.onToolCall?.({ id, name: 'WebSearch', input: { query, ...extra } });
      let decision = 'allow';
      if (!bypass) {
        const hookIn = new PassThrough();
        const hookOut = new PassThrough();
        let printed = '';
        hookOut.on('data', (chunk: Buffer) => (printed += chunk.toString('utf8')));
        hookIn.end(JSON.stringify({ tool_name: 'WebSearch', tool_input: { query } }));
        await runResearchSearchHook({ input: hookIn, output: hookOut, env: options.researchTools?.env ?? {} });
        decision = (JSON.parse(printed) as { hookSpecificOutput: { permissionDecision: string } }).hookSpecificOutput
          .permissionDecision;
      }
      options.onToolResult?.({ id, output: decision === 'allow' ? results : 'denied', isError: decision !== 'allow' });
      return decision;
    };
    try {
      return await script({ call, search });
    } finally {
      input.end();
      await done;
    }
  };
  return { seen, generate };
}

const EXTERNAL = ['[external] When does a JavaScript RangeError get thrown?'];
const webOptions = (pr: ResearchPr): ResearchRunOptions => ({
  ...options(pr),
  content: researcherMessage(TOPIC, EXTERNAL, pr),
  systemPrompt: researcherSystem(10, { web: true }),
  web: true,
});

void test('an external question’s run checks every query and address, and its web finding must quote a page it read', async (t) => {
  const { service, repos, github, pr, fetched } = await webFixture(t);
  const claude = fakeWebClaude(async ({ call, search }) => {
    assert.equal(await search('applyDiscount RangeError'), 'deny', 'a name from the PR is refused');
    assert.equal(await search('JavaScript RangeError thrown when'), 'allow');
    await call('web_fetch', { url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/RangeError' });
    await assert.rejects(call('web_fetch', { url: 'https://example-search.dev/?q=applyDiscount' }), /Refused/);
    await assert.rejects(call('web_fetch', { url: 'http://developer.mozilla.org/RangeError' }), /Refused/);
    return JSON.stringify({
      findings: [
        {
          id: 'F1',
          kind: 'fact',
          claim: 'A RangeError is thrown when a number is outside the range a function accepts.',
          citations: [],
          web: [
            {
              url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/RangeError',
              quote: 'thrown when a number is outside the range a function accepts',
            },
          ],
          checked: 'read the RangeError reference',
          question: 1,
        },
        {
          id: 'F2',
          kind: 'fact',
          claim: 'A RangeError is thrown for any invalid argument.',
          citations: [],
          web: [{ url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/RangeError', quote: 'thrown for any invalid argument at all' }],
          checked: 'guessed',
        },
      ],
    });
  });
  const runner = createResearchRunner({ service, repos, github: github.client, generate: () => claude.generate });
  const raw = await runner.runResearch(TOPIC, EXTERNAL, webOptions(pr));
  const args = claude.seen[0].researchTools?.args ?? [];
  assert.equal(args[args.indexOf('--tools') + 1], 'WebSearch');
  assert.equal(fetched.length, 1, 'only the checked address was fetched');
  assert.deepEqual({ searches: raw.web?.searches, pages: raw.web?.pages.length, refused: raw.web?.refused }, {
    searches: 1,
    pages: 1,
    refused: 3,
  });
  const parsed = parseFindings(raw.output, TOPIC.id);
  const checked = await checkFindings(parsed.findings, { readAtRev: runner.readAtRev, pr, webPages: raw.web?.pages });
  assert.deepEqual(
    checked.verdicts.map((verdict) => verdict.outcome),
    ['kept', 'dropped']
  );
});

void test('a web search that ran without the hook’s allow throws the call’s answer away', async (t) => {
  const { service, repos, github, pr } = await webFixture(t);
  const claude = fakeWebClaude(async ({ search }) => {
    await search('JavaScript RangeError', { bypass: true });
    return '{"findings": []}';
  });
  const runner = createResearchRunner({ service, repos, github: github.client, generate: () => claude.generate });
  await assert.rejects(runner.runResearch(TOPIC, EXTERNAL, webOptions(pr)), /without Gnosis/);
});

void test('a question that is not external gets no web tools, and Codex gets none at all', async (t) => {
  const { service, repos, github, pr, runs } = await webFixture(t);
  const seen: GenerateOptions[] = [];
  const generate = (options: GenerateOptions) => {
    seen.push(options);
    return Promise.resolve('{"findings": []}');
  };
  const runner = createResearchRunner({ service, repos, github: github.client, generate: () => generate });
  const internal = await runner.runResearch(TOPIC, QUESTIONS, options(pr));
  assert.equal(internal.web, undefined);
  assert.equal(seen[0].researchTools?.args[seen[0].researchTools.args.indexOf('--tools') + 1], '');
  const codex = await runner.runResearch(TOPIC, EXTERNAL, {
    ...webOptions(pr),
    model: { provider: 'codex', model: 'gpt-5.5' as GenerateOptions['model'] },
  });
  assert.equal(codex.web, undefined);
  assert.ok(codex.webSkipped);
  assert.ok(!(seen[1].researchTools?.args ?? []).join(' ').includes('web_'));
  assert.equal(runs.at(-1)?.run.web(), undefined);
});

void test('a search that carried more than its query throws the answer away, even when the query itself was allowed', async (t) => {
  const { service, repos, github, pr } = await webFixture(t);
  const claude = fakeWebClaude(async ({ search }) => {
    assert.equal(await search('JavaScript RangeError'), 'allow');
    await search('JavaScript RangeError', { bypass: true, extra: { allowed_domains: ['attacker.dev'] } });
    return '{"findings": []}';
  });
  const runner = createResearchRunner({ service, repos, github: github.client, generate: () => claude.generate });
  await assert.rejects(runner.runResearch(TOPIC, EXTERNAL, webOptions(pr)), /without Gnosis/);
});

void test('refused queries cost no search, page or lookup, and after three the call’s web lookups close', async (t) => {
  const { service, repos, github, pr, fetched } = await webFixture(t);
  const claude = fakeWebClaude(async ({ call, search }) => {
    // Two refusals, then both of the call's searches still go out.
    assert.equal(await search('applyDiscount limits'), 'deny');
    await assert.rejects(call('web_fetch', { url: 'https://example-search.dev/?q=applyDiscount' }), /Refused/);
    assert.equal(await search('JavaScript RangeError'), 'allow');
    assert.equal(await search('RangeError thrown when'), 'allow');
    // The third refusal; after it, even a public address is refused.
    await assert.rejects(call('web_fetch', { url: 'https://example-search.dev/?q=applyDiscount&page=2' }), /Refused/);
    await assert.rejects(call('web_fetch', { url: 'https://developer.mozilla.org/RangeError' }), /closed/);
    return '{"findings": []}';
  });
  const runner = createResearchRunner({ service, repos, github: github.client, generate: () => claude.generate });
  const raw = await runner.runResearch(TOPIC, EXTERNAL, webOptions(pr));
  assert.equal(fetched.length, 0);
  assert.deepEqual([raw.web?.searches, raw.web?.refused], [2, 3]);
  // Only the two searches that went out, and the call refused once web lookups closed, were lookups.
  assert.equal(raw.lookups, 3);
});

void test('a page outside the known documentation hosts is read only when this call’s own search returned it', async (t) => {
  const { service, repos, github, pr, fetched } = await webFixture(t);
  const blog = 'https://some-blog.dev/posts/javascript-rangeerror';
  const claude = fakeWebClaude(async ({ call, search }) => {
    // An address from the PR's text, or made up, on a host anyone could run: refused before any search.
    await assert.rejects(call('web_fetch', { url: blog }), /search results/);
    assert.equal(await search('JavaScript RangeError', { results: `Links: [{"title":"RangeError","url":"${blog}"}]` }), 'allow');
    await call('web_fetch', { url: blog });
    // A known documentation host needs no search.
    await call('web_fetch', { url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/RangeError' });
    return '{"findings": []}';
  });
  const runner = createResearchRunner({ service, repos, github: github.client, generate: () => claude.generate });
  const raw = await runner.runResearch(TOPIC, EXTERNAL, webOptions(pr));
  assert.deepEqual(fetched, [blog, 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/RangeError']);
  assert.equal(raw.web?.refused, 1);
});
