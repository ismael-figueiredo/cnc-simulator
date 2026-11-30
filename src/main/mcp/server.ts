// MCP SDK glue: registers the six tools from `tools.ts` on an `McpServer` over stdio, inside the
// long-lived Electron main process. Untested, same convention as other Electron/SDK wiring in
// this repo (e.g. `src/main/main.ts`).
import { z } from 'zod'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { DIAGNOSTIC_CODES } from '@core/index'
import { applyEdit, explainDiagnostic, getCollisions, getDiagnostics, getProgram, rerunSimulation, toolSchemas, type ToolDeps } from './tools'

function textResult(value: unknown): CallToolResult {
  return { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] }
}

function createMcpServer(deps: ToolDeps): McpServer {
  const server = new McpServer({ name: 'cnc-simulator-agent', version: '1.0.0' })

  server.registerTool('get_program', { description: toolSchemas.get_program.description }, async () => textResult(await getProgram(deps)))
  server.registerTool('get_diagnostics', { description: toolSchemas.get_diagnostics.description }, async () => textResult(await getDiagnostics(deps)))
  server.registerTool('get_collisions', { description: toolSchemas.get_collisions.description }, async () => textResult(await getCollisions(deps)))
  server.registerTool(
    'explain_diagnostic',
    { description: toolSchemas.explain_diagnostic.description, inputSchema: { code: z.enum(DIAGNOSTIC_CODES), line: z.number().int().positive() } },
    async (args) => textResult(await explainDiagnostic(deps, args))
  )
  server.registerTool(
    'apply_edit',
    { description: toolSchemas.apply_edit.description, inputSchema: { text: z.string() } },
    async (args) => {
      await applyEdit(deps, args)
      return textResult('ok')
    }
  )
  server.registerTool('rerun_simulation', { description: toolSchemas.rerun_simulation.description }, async () => textResult(await rerunSimulation(deps)))

  return server
}

let server: McpServer | undefined
let transport: StdioServerTransport | undefined

/** Starts the MCP server over stdio, wired to `deps` (the agent bridge). Call once, from Task 5's main-process wiring. */
export async function start(deps: ToolDeps): Promise<void> {
  server = createMcpServer(deps)
  transport = new StdioServerTransport()
  await server.connect(transport)
}

/** Closes the MCP server and its transport. Safe to call even if `start` was never called. */
export async function stop(): Promise<void> {
  await server?.close()
  server = undefined
  transport = undefined
}
