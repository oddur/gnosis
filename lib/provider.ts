import { claudeProvider } from './providers/claude';
import { codexProvider } from './providers/codex';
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
