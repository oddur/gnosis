import { normalizeEffort } from '../effort';
import { harnessEnvironment } from './environment';
import os from 'os';
import { CLAUDE_MODELS } from '../models';
import type { LLMProvider } from '../provider';
import { claudeJsonResult, createClaudeEventHandler, readClaudeJsonResult } from './claude-events';
import { beginModelCall } from '../model-usage-scope';
import type { ModelUsage } from '../model-usage';

export { createClaudeEventHandler };
import { resolveBinaryPath, spawnCliStreaming, spawnCliQuick } from './shared';

const INSTALL_HINT = 'Install it from claude.ai/code and authenticate with `claude auth`.';

/**
 * No tools and no MCP servers. `--tools ''` alone still loads every MCP server from the user's
 * Claude Code settings and plugins and sends their tool schemas with each call (~144k input tokens).
 */
const NO_TOOLS_ARGS = ['--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'];

function resolveClaudePath(): string {
  return resolveBinaryPath('claude', [`${os.homedir()}/.volta/bin/claude`]);
}

export const claudeProvider: LLMProvider = {
  name: 'claude',
  models: [...CLAUDE_MODELS],

  async generate({
    content,
    systemPrompt,
    model,
    thinking,
    effort,
    onChunk,
    onToolUse,
    onToolCall,
    onToolResult,
    mcpConfigPath,
    allowedTools,
    cwd,
    nonStrictMcp,
    signal,
    isolated,
    images,
    jsonSchema,
    researchTools,
    usageKind,
    onUsage,
  }) {
    const claudePath = resolveClaudePath();
    const events = createClaudeEventHandler({ onChunk, onToolUse, onToolCall, onToolResult });
    const processLine = (line: string) => events.processLine(line);

    const toolArgs: string[] = [];
    if (researchTools) {
      // Only the research server's tools: its own MCP config, no built-in tools (src/research-service.ts).
      toolArgs.push(...researchTools.args);
      if (isolated) toolArgs.push('--setting-sources', '');
    } else if (isolated) {
      toolArgs.push(...NO_TOOLS_ARGS, '--setting-sources', '');
    } else if (mcpConfigPath) {
      toolArgs.push('--mcp-config', mcpConfigPath);
      if (!nonStrictMcp) toolArgs.push('--strict-mcp-config');
    }
    if (researchTools) {
      // Set above.
    } else if (!isolated && allowedTools && allowedTools.length > 0) {
      toolArgs.push('--allowedTools', allowedTools.join(','));
    } else if (!isolated && !mcpConfigPath && !nonStrictMcp) {
      // No explicit tool set AND no project-local MCP discovery → lock tools and user MCP servers off.
      toolArgs.push(...NO_TOOLS_ARGS);
    }

    const env = { ...(await harnessEnvironment('claude')), ...researchTools?.env };
    const effortArg = normalizeEffort('claude', model, effort, thinking);
    const report = beginModelCall({ usageKind, onUsage, provider: 'claude', model, effort: effortArg, signal });
    await spawnCliStreaming({
      binPath: claudePath,
      cliName: 'Claude',
      cwd,
      args: [
        '-p',
        '--model',
        model,
        '--system-prompt',
        systemPrompt,
        ...toolArgs,
        ...(images?.length ? ['--input-format', 'stream-json'] : []),
        '--output-format',
        'stream-json',
        '--verbose',
        '--include-partial-messages',
        '--no-session-persistence',
        ...(jsonSchema ? ['--json-schema', JSON.stringify(jsonSchema)] : []),
        '--effort',
        effortArg,
      ],
      stdinContent: images?.length
        ? JSON.stringify({
            type: 'user',
            message: {
              role: 'user',
              content: [
                { type: 'text', text: content },
                ...images.map((image) => ({
                  type: 'image',
                  source: {
                    type: 'base64',
                    media_type: image.mediaType,
                    data: image.base64,
                  },
                })),
              ],
            },
          }) + '\n'
        : content,
      processLine,
      env,
      installHint: INSTALL_HINT,
      signal,
      handleExitError: (stderr: string) => {
        const stderrTrimmed = stderr.trim();
        const streamError = events.getError();
        if (streamError && stderrTrimmed && !stderrTrimmed.includes(streamError)) {
          return new Error(`${streamError} — ${stderrTrimmed.slice(0, 200)}`);
        }
        if (streamError) return new Error(streamError);
        if (stderrTrimmed) return new Error(stderrTrimmed.slice(0, 300));
        return undefined;
      },
      // A failed or cancelled call used tokens too: whatever its stream reported is counted.
    }).then(
      () => report(events.getUsage()),
      (error: unknown) => {
        report(events.getUsage(), error ?? new Error('The call failed.'));
        throw error;
      }
    );

    // A structured answer is returned as its JSON text, so callers parse one shape either way.
    const structured = jsonSchema ? events.getStructured() : undefined;
    return structured !== undefined ? JSON.stringify(structured) : events.getText().trim();
  },

  async quick({ content, systemPrompt, model, cwd, usageKind, onUsage }) {
    const claudePath = resolveClaudePath();
    const env = await harnessEnvironment('claude');
    const report = beginModelCall({ usageKind, onUsage, provider: 'claude', model, effort: 'low' });
    let usage: ModelUsage | undefined;
    let failure: unknown;
    try {
      // JSON rather than text: the same answer, with the call's usage beside it.
      const stdout = await spawnCliQuick({
        binPath: claudePath,
        cliName: 'Claude',
        cwd,
        args: [
          '-p',
          '--model',
          model,
          '--system-prompt',
          systemPrompt,
          ...NO_TOOLS_ARGS,
          '--output-format',
          'json',
          '--no-session-persistence',
          '--effort',
          'low',
        ],
        stdinContent: content,
        env,
        installHint: INSTALL_HINT,
        // A failed call's JSON result says why, on stdout.
        handleExitError: (stderr, stdout) => {
          const result = claudeJsonResult(stdout);
          usage = result?.usage;
          if (result?.error) return new Error(result.error);
          return stderr.trim() ? new Error(stderr.trim().slice(0, 300)) : undefined;
        },
      });
      usage = claudeJsonResult(stdout)?.usage;
      return readClaudeJsonResult(stdout).text;
    } catch (error) {
      failure = error ?? new Error('The call failed.');
      throw error;
    } finally {
      // Failed calls used tokens too: whatever the result reported is counted.
      report(usage, failure);
    }
  },
};
