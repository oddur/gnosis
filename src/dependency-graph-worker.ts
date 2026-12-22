import fs from 'node:fs/promises';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import * as TreeSitter from 'web-tree-sitter';
import { createSyntaxEngine } from '../lib/syntax-scope';
import { TAGS } from '../lib/syntax-tags';
import { createGraphAnalyzer } from '../lib/dependency-graph-analyzer';
import type { GraphWorkerRequest, GraphWorkerResponse } from './dependency-graph-service';
import type { TreeSitterFiles } from './conflict-checks';

/**
 * The dependency graph's worker (src/dependency-graph-service.ts): parses the PR's files with tree-sitter, matches moved
 * definitions and builds the graph (lib/dependency-graph-analyzer.ts), off the main thread. It loads the runtime and
 * grammars the renderer ships, as the chat context worker does (src/chat-context-worker.ts), and keeps each text's facts
 * by its contents for the session.
 */
const port = parentPort;
if (!port) throw new Error('The dependency graph must be built in a worker.');
const files = workerData as TreeSitterFiles;
const engine = createSyntaxEngine(TreeSitter, {
  runtime: async () => new Uint8Array(await fs.readFile(files.runtime)),
  grammar: async (language) => new Uint8Array(await fs.readFile(path.join(files.grammars, `${language}.wasm`))),
  tags: (name) => Promise.resolve(TAGS[name] ?? ''),
});
const analyzer = createGraphAnalyzer(engine);
port.on('message', (message: GraphWorkerRequest) => {
  const work =
    message.type === 'facts' ? analyzer.facts(message.items, message.budgetMs) : message.type === 'moves' ? analyzer.moves(message.files) : analyzer.build(message.input);
  void work.then(
    (result) => port.postMessage({ id: message.id, result } satisfies GraphWorkerResponse),
    (error: unknown) => port.postMessage({ id: message.id, error: error instanceof Error ? error.message : String(error) } satisfies GraphWorkerResponse)
  );
});
