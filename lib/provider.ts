import { claudeProvider } from './providers/claude';
import { codexProvider } from './providers/codex';
import type { ModelCallKind, ModelUsage, UsageFeature, UsageTarget } from './model-usage';
import { withUsageFallback, withUsageFeature } from './model-usage-scope';
import type { ModelId, Provider } from './types';

/** In-memory screenshots; providers own temporary attachment storage and cleanup. */
export interface GenerationImage {
  base64: string;
  mediaType: 'image/png';
}

export interface GenerateOptions {
  images?: GenerationImage[];
  content: string;
  systemPrompt: string;
  model: ModelId;
  thinking: boolean;
  effort?: import('./effort').Effort;
  onChunk?: (chunk: string, isThinking: boolean) => void;
  onToolUse?: (toolName: string) => void;
  /** Complete tool calls with their input, as the CLI stream reports them. */
  onToolCall?: (call: import('./chat-trace').AgentToolCall) => void;
  /** A tool's result, matched to its call by id. */
  onToolResult?: (result: import('./chat-trace').AgentToolResult) => void;
  mcpConfigPath?: string;
  allowedTools?: string[];
  /** Directory the CLI runs in. When set, project-local config
   *  (.mcp.json, .claude/settings.json, skills) is auto-discovered. */
  cwd?: string;
  /** When true, don't pass --strict-mcp-config — lets the CLI pick up
   *  the project's own `.mcp.json` in addition to any `mcpConfigPath`. */
  nonStrictMcp?: boolean;
  /** Use only supplied context, without built-in tools or user/project settings. */
  isolated?: boolean;
  /**
   * Ask for an answer of this JSON Schema (Claude's `--json-schema`, Codex's `--output-schema`). The result is the
   * answer's JSON text. A CLI without the flag fails with `unsupportedSchemaFlag`; callers fall back to plain JSON.
   */
  jsonSchema?: Record<string, unknown>;
  /**
   * The research tools for this run (src/research-service.ts `researchToolConfig`): the CLI's tool arguments, which
   * replace every other tool setting, and the environment the MCP server needs. Only these tools are available.
   */
  researchTools?: ResearchToolArgs;
  signal?: AbortSignal;
  /** What the call is for, to attribute its token usage (lib/model-usage.ts). Unset counts as `other`. */
  usageKind?: ModelCallKind;
  /** The call's token usage once it ends, as the CLI reported it; undefined when it reported none. */
  onUsage?: (usage: ModelUsage | undefined) => void;
}

/** A provider's arguments and environment for the `gnosis_research` MCP server. */
export interface ResearchToolArgs {
  args: string[];
  env: Record<string, string>;
}

/** Whether an error says the CLI does not know its structured-output flag (an older Claude or Codex). */
export function unsupportedSchemaFlag(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /--(?:json|output)-schema/.test(message) && /unknown|unexpected|unrecognized|not supported|invalid option/i.test(message);
}

export interface QuickOptions {
  content: string;
  systemPrompt: string;
  model: ModelId;
  cwd?: string;
  usageKind?: ModelCallKind;
  onUsage?: (usage: ModelUsage | undefined) => void;
}

export interface ModelInfo {
  id: ModelId;
  label: string;
  quick?: boolean;
}

export interface LLMProvider {
  name: Provider;
  models: ModelInfo[];

  /** Streaming call -- used for review generation */
  generate(opts: GenerateOptions): Promise<string>;

  /** Non-streaming call -- used for smart imports */
  quick(opts: QuickOptions): Promise<string>;
}

const providers: Record<Provider, LLMProvider> = {
  claude: claudeProvider,
  codex: codexProvider,
};

export function getProvider(name: Provider): LLMProvider {
  return providers[name];
}

/**
 * The provider, with each of its calls recorded in the usage history under `feature` (lib/model-usage-scope.ts). A
 * target replaces the one the call runs in; without one it is kept, as is the run being counted. App code reaches the
 * providers through this, so no call goes unattributed (tests/model-usage-coverage.test.ts).
 */
export function providerFor(name: Provider, feature: UsageFeature, target?: UsageTarget): LLMProvider {
  const provider = getProvider(name);
  return {
    name: provider.name,
    models: provider.models,
    generate: (options) => withUsageFeature(feature, target, () => provider.generate(options)),
    quick: (options) => withUsageFeature(feature, target, () => provider.quick(options)),
  };
}

/**
 * The provider, with each of its calls recorded under the feature it runs in, or `fallback` outside any: for passes an
 * entry point shares (an explanation's planner and writers also write a proactive review, a briefing).
 */
export function providerWithin(name: Provider, fallback: UsageFeature): LLMProvider {
  const provider = getProvider(name);
  return {
    name: provider.name,
    models: provider.models,
    generate: (options) => withUsageFallback(fallback, () => provider.generate(options)),
    quick: (options) => withUsageFallback(fallback, () => provider.quick(options)),
  };
}
