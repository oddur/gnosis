/**
 * Imported first in `src/main.ts`, so the lock is requested and `open-url` is buffered before any other module runs
 * and before anything could change `userData`. See `single-instance.ts`. Research mode (`src/research-mcp-start.ts`)
 * is decided here too, before the lock: that instance is an MCP server, never the app.
 */
import { app } from 'electron';
import { startSingleInstance } from './single-instance';
import { RESEARCH_HOOK_FLAG, RESEARCH_MCP_FLAG, startResearchMcpMode } from './research-mcp-start';

export const instance = process.argv.includes(RESEARCH_MCP_FLAG)
  ? startResearchMcpMode(app)
  : process.argv.includes(RESEARCH_HOOK_FLAG)
    ? startResearchMcpMode(app, 'hook')
    : startSingleInstance(app, { env: process.env, argv: process.argv, execPath: process.execPath });
