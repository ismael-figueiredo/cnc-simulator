// Dispatches agent requests (pushed from the main process; see src/main/mcp/bridge.ts) to the
// active tab's WorkspaceHandle, and replies over the same correlation id.

import type { DiagnosticCode } from '@core/index'
// AgentMethod/AgentCapableHandle's pieces are imported from plain .ts modules (preload/api.ts,
// agentBridge.ts), never from Workspace.tsx itself, so this file and its test stay out of any
// JSX-aware tooling that WorkspaceHandle's own (.tsx) module would otherwise pull in.
import type { AgentMethod } from '../preload/api'
import type { AgentCollisionPayload, AgentDiagnosticPayload, AgentProgramSnapshot, AgentRerunResult } from './agentBridge'

/** The agent-callable slice of WorkspaceHandle (src/renderer/Workspace.tsx) that this router dispatches to. */
export interface AgentCapableHandle {
  agentGetProgram: () => AgentProgramSnapshot
  agentGetDiagnostics: () => Promise<AgentDiagnosticPayload[]>
  agentGetCollisions: () => Promise<AgentCollisionPayload>
  agentExplainDiagnostic: (input: { code: DiagnosticCode; line: number }) => Promise<AgentDiagnosticPayload | null>
  agentApplyEdit: (text: string) => void
  agentRerun: () => Promise<AgentRerunResult>
}

export interface AgentRequest {
  id: string
  method: AgentMethod
  params?: unknown
}

export interface AgentRouterDeps {
  getActiveHandle: () => AgentCapableHandle | undefined
  onRequest: (listener: (req: AgentRequest) => void) => () => void
  reply: (id: string, result: unknown, error?: string) => void
}

const DISPATCH: Record<AgentMethod, (handle: AgentCapableHandle, params: unknown) => unknown> = {
  get_program: (handle) => handle.agentGetProgram(),
  get_diagnostics: (handle) => handle.agentGetDiagnostics(),
  get_collisions: (handle) => handle.agentGetCollisions(),
  explain_diagnostic: (handle, params) => handle.agentExplainDiagnostic(params as { code: DiagnosticCode; line: number }),
  apply_edit: (handle, params) => handle.agentApplyEdit((params as { text: string }).text),
  rerun_simulation: (handle) => handle.agentRerun()
}

/** Mounts the router: subscribes to incoming requests and returns the unsubscribe function. */
export function createAgentRouter(deps: AgentRouterDeps): () => void {
  return deps.onRequest((req) => handle(deps, req))
}

// get_program and apply_edit answer synchronously (a throw becomes an error reply below); the
// diagnostics/collisions reads and rerun_simulation return a promise, awaited before replying.
function handle(deps: AgentRouterDeps, req: AgentRequest): void {
  const active = deps.getActiveHandle()
  if (!active) {
    deps.reply(req.id, undefined, 'no active document')
    return
  }
  try {
    const result = DISPATCH[req.method](active, req.params)
    if (result instanceof Promise) {
      result.then((value) => deps.reply(req.id, value, undefined)).catch((error: unknown) => deps.reply(req.id, undefined, String(error)))
    } else {
      deps.reply(req.id, result, undefined)
    }
  } catch (error) {
    deps.reply(req.id, undefined, String(error))
  }
}
