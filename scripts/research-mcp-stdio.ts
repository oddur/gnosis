import { runResearchMcpServer } from '../lib/research-mcp-server';

/**
 * The gnosis_research MCP server under plain Node, for `npm run eval:research` (scripts/research-eval.ts). The app runs
 * the same server from its own executable in research mode (src/research-mcp-start.ts). Stdout carries JSON-RPC.
 */
void runResearchMcpServer({ input: process.stdin, output: process.stdout, env: process.env }).then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(`[research] ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
);
