// Pure, dependency-injected MCP tool handlers: each forwards to `deps.call` (the agent bridge's
// `AgentBridge['call']`) with the matching `AgentMethod`. No Electron, no MCP SDK types here —
// `server.ts` is where SDK-specific request/response adaptation belongs.
import { z } from 'zod'
import { DIAGNOSTIC_CODES } from '@core/index'
import type { AgentCollisionPayload, AgentDiagnosticPayload, AgentProgramSnapshot, AgentRerunResult } from '../../renderer/agentBridge'
import type { AgentBridge, AgentMethod } from './bridge'

export interface ToolDeps {
  call: AgentBridge['call']
}

export async function getProgram(deps: ToolDeps): Promise<AgentProgramSnapshot> {
  return deps.call('get_program', undefined)
}

export async function getDiagnostics(deps: ToolDeps): Promise<AgentDiagnosticPayload[]> {
  return deps.call('get_diagnostics', undefined)
}

export async function getCollisions(deps: ToolDeps): Promise<AgentCollisionPayload> {
  return deps.call('get_collisions', undefined)
}

const explainDiagnosticInput = z.object({
  code: z.enum(DIAGNOSTIC_CODES),
  line: z.number().int().positive()
})

export async function explainDiagnostic(deps: ToolDeps, input: { code: string; line: number }): Promise<AgentDiagnosticPayload | null> {
  const parsed = explainDiagnosticInput.parse(input)
  return deps.call('explain_diagnostic', parsed)
}

const applyEditInput = z.object({ text: z.string() })

/** Validates here (not only in the MCP SDK schema) so every caller, including the chat loop, is checked. */
export async function applyEdit(deps: ToolDeps, input: unknown): Promise<void> {
  return deps.call('apply_edit', applyEditInput.parse(input))
}

export async function rerunSimulation(deps: ToolDeps): Promise<AgentRerunResult> {
  return deps.call('rerun_simulation', undefined)
}

/** JSON-schema-shaped descriptions of the six tools, for Task 9's MCP `tools` list. */
export const toolSchemas: Record<AgentMethod, { description: string; inputSchema: unknown }> = {
  get_program: {
    description: "Get the active tab's program text and the machine/control it runs on.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  get_diagnostics: {
    description: "Get the active tab's current diagnostics (interpreter errors/warnings), with translated text and alarm messages where mapped.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  get_collisions: {
    description: "Get the active tab's current holder/fixture collisions.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  explain_diagnostic: {
    description: 'Look up a specific diagnostic by code and line, returning its full payload or null if not present.',
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string', enum: [...DIAGNOSTIC_CODES] },
        line: { type: 'integer', minimum: 1 }
      },
      required: ['code', 'line'],
      additionalProperties: false
    }
  },
  apply_edit: {
    description: "Replace the active tab's program text.",
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
      additionalProperties: false
    }
  },
  rerun_simulation: {
    description: 'Re-run the simulation for the active tab and return fresh diagnostics and collisions.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  }
}
