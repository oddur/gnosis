import { normalizeEffort } from '../effort';
import { harnessEnvironment } from './environment';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { CODEX_MODELS } from '../models';
import type { GenerateOptions, LLMProvider } from '../provider';
import { resolveBinaryPath, spawnCliStreaming } from './shared';
import { codexItemToolCall } from '../chat-trace';
import { codexUsage, type ModelUsage } from '../model-usage';
import { beginModelCall } from '../model-usage-scope';

const INSTALL_HINT = 'Install with `npm install -g @openai/codex`, then sign in with `codex login`.';

/** Codex exec emits complete items, rather than Claude's text deltas. */
export function createCodexEventHandler(
  onChunk?: GenerateOptions['onChunk'],
  onToolCall?: GenerateOptions['onToolCall'],
  onToolResult?: GenerateOptions['onToolResult']
) {
  let failure: string | undefined;
  let hasAgentMessage = false;
  /**
   * The last `turn.completed` usage: input includes the cached input. Recent Codex reports each turn's own usage, older
   * versions the session's running total; `exec` ends after one turn, and the last value never counts twice either way.
   */
  let usage: ModelUsage | undefined;
  const seen = new Set<string>();
  const calls = new Set<string>();
  return {
    processLine: (line: string) => {
      let event: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(line);
        if (!parsed || typeof parsed !== 'object') return;
        event = parsed as Record<string, unknown>;
      } catch {
        return; // Ignore non-JSON diagnostics from CLI wrappers.
      }
      if (event.type === 'turn.completed') usage = codexUsage(event.usage) ?? usage;
      if (event.type === 'turn.failed') {
        const error = event.error as { message?: unknown } | undefined;
        failure = typeof error?.message === 'string' ? error.message : 'Codex generation failed.';
      }
      // Work items report at start so the trace grows live; completion repeats the same id.
      if (
        (event.type === 'item.started' || event.type === 'item.completed') &&
        event.item &&
        typeof event.item === 'object'
      ) {
        const call = codexItemToolCall(event.item as Record<string, unknown>);
        if (call && !(call.id && calls.has(call.id))) {
          if (call.id) calls.add(call.id);
          onToolCall?.(call);
        }
        const item = event.item as Record<string, unknown>;
        if (call?.id && event.type === 'item.completed') {
          const output = typeof item.aggregated_output === 'string' ? item.aggregated_output : '';
          const failed = item.status === 'failed' || (typeof item.exit_code === 'number' && item.exit_code !== 0);
          onToolResult?.({ id: call.id, output, isError: failed });
        }
      }
      // Top-level error events can be transient retries; turn.failed is terminal.
      if (event.type !== 'item.completed' || !event.item || typeof event.item !== 'object') return;
      const item = event.item as Record<string, unknown>;
      if (typeof item.id === 'string') {
        if (seen.has(item.id)) return;
        seen.add(item.id);
      }
      if (typeof item.text !== 'string' || !item.text) return;
      if (item.type === 'agent_message') {
        // Each completed item is a whole message, not a text delta. Keep
        // Markdown blocks separate while the renderer shows progress.
        onChunk?.(`${hasAgentMessage ? '\n\n' : ''}${item.text}`, false);
        hasAgentMessage = true;
      }
      if (item.type === 'reasoning') onChunk?.(item.text, true);
    },
    getFailure: () => failure,
    getUsage: () => usage,
  };
}

async function generate(opts: GenerateOptions): Promise<string> {
  if (opts.signal?.aborted) throw new Error('GNOSIS_CANCELLED');
  // Keep review prompts out of the application directory and the target repo.
  // Each writer gets its own directory so parallel reviews cannot share output.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gnosis-codex-'));
  try {
    const instructionsPath = path.join(dir, 'instructions.md');
    const outputPath = path.join(dir, 'answer.txt');
    await fs.writeFile(instructionsPath, opts.systemPrompt, { mode: 0o600 });
    const imageArgs: string[] = [];
    for (const [index, image] of (opts.images ?? []).entries()) {
      const imagePath = path.join(dir, `frame-${index}.png`);
      await fs.writeFile(imagePath, Buffer.from(image.base64, 'base64'), { mode: 0o600 });
      imageArgs.push('--image', imagePath);
    }
    const schemaArgs: string[] = [];
    if (opts.jsonSchema) {
      const schemaPath = path.join(dir, 'schema.json');
      await fs.writeFile(schemaPath, JSON.stringify(opts.jsonSchema), { mode: 0o600 });
      schemaArgs.push('--output-schema', schemaPath);
    }
    const events = createCodexEventHandler(opts.onChunk, opts.onToolCall, opts.onToolResult);
    const env = { ...(await harnessEnvironment('codex')), ...opts.researchTools?.env };
    const effortArg = normalizeEffort('codex', opts.model, opts.effort, opts.thinking);
    const report = beginModelCall({ ...opts, provider: 'codex', effort: effortArg });
    await spawnCliStreaming({
      binPath: resolveBinaryPath('codex', [path.join(os.homedir(), '.volta/bin/codex')]),
      cliName: 'Codex',
      args: [
        'exec',
        ...imageArgs,
        '--json',
        '--ephemeral',
        '--skip-git-repo-check',
        '--ignore-user-config',
        '--ignore-rules',
        '--sandbox',
        'read-only',
        '--model',
        opts.model,
        '--color',
        'never',
        '--output-last-message',
        outputPath,
        ...schemaArgs,
        '-c',
        `model_instructions_file=${JSON.stringify(instructionsPath)}`,
        '-c',
        `model_reasoning_effort="${effortArg}"`,
        '-c',
        'approval_policy="never"',
        '-c',
        'web_search="disabled"',
        '-c',
        'project_doc_max_bytes=0',
        '--disable',
        'shell_tool',
        '--disable',
        'apps',
        '--disable',
        'plugins',
        '--disable',
        'hooks',
        '--disable',
        'multi_agent',
        // The research server (src/research-service.ts), when this run has research tools.
        ...(opts.researchTools?.args ?? []),
        '-',
      ],
      stdinContent: opts.content,
      cwd: dir,
      env,
      installHint: INSTALL_HINT,
      processLine: events.processLine,
      signal: opts.signal,
      debugLog: false,
      handleExitError: (stderr: string) => {
        const failure = events.getFailure();
        if (failure) return new Error(failure);
        // An older Codex rejects --output-schema before it starts; its usage error names the flag.
        return opts.jsonSchema && /--output-schema/.test(stderr) ? new Error(stderr.trim().slice(0, 300)) : undefined;
      },
      // A failed or cancelled call used tokens too: whatever its events reported is counted.
    }).catch((error: unknown) => {
      report(events.getUsage(), error ?? new Error('The call failed.'));
      throw error;
    });
    const failure = events.getFailure();
    report(events.getUsage(), failure ? new Error(failure) : undefined);
    if (failure) throw new Error(failure);
    // The final-message file excludes commentary and reasoning, which must
    // never be concatenated into the JSON expected by the review pipeline.
    const result = await fs.readFile(outputPath, 'utf8').catch((err: unknown) => {
      if (err instanceof Error && 'code' in err && err.code === 'ENOENT') return '';
      throw err;
    });
    if (!result.trim()) throw new Error('Codex returned no final response. Check your Codex login and model access.');
    return result.trim();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

export const codexProvider: LLMProvider = {
  name: 'codex',
  models: [...CODEX_MODELS],
  generate,
  quick: (opts) => generate({ ...opts, thinking: false }),
};
