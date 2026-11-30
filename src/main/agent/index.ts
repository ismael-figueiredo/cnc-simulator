// The built-in chat panel's main-process side: loads the agent settings, picks exactly ONE provider
// (cloud or local, never both, never a fallback from one to the other), and runs a chat turn whose
// tools are the same six MCP tool functions, bound to the one agent bridge main.ts already built.
// No Electron imports: the bridge call, settings loader, safeStorage and fetch are all injected.

import type { AgentChatReply, AgentMethod } from '../../preload/api'
import type { AgentBridge } from '../mcp/bridge'
import { applyEdit, explainDiagnostic, getCollisions, getDiagnostics, getProgram, rerunSimulation, toolSchemas, type ToolDeps } from '../mcp/tools'
import { runChatTurn, type ChatTurnResult } from './chatLoop'
import { AgentProviderError, sendCloudMessage, type AgentContentBlock, type AgentMessage, type AgentResponse, type AgentToolSchema } from './cloudClient'
import { isVisionModel, sendLocalMessage } from './localClient'
import { decryptApiKey, type AgentSettings, type SafeStorageLike } from './settings'

export interface AgentChatDeps {
  call: AgentBridge['call']
  loadSettings: () => Promise<AgentSettings>
  safeStorage: SafeStorageLike
  fetchImpl?: typeof fetch
}

const TOOLS: AgentToolSchema[] = Object.entries(toolSchemas).map(([name, s]) => ({ name, description: s.description, inputSchema: s.inputSchema }))

const TOOL_HANDLERS: Record<AgentMethod, (deps: ToolDeps, input: unknown) => Promise<unknown>> = {
  get_program: (deps) => getProgram(deps),
  get_diagnostics: (deps) => getDiagnostics(deps),
  get_collisions: (deps) => getCollisions(deps),
  explain_diagnostic: (deps, input) => explainDiagnostic(deps, input as { code: string; line: number }),
  apply_edit: (deps, input) => applyEdit(deps, input as { text: string }),
  rerun_simulation: (deps) => rerunSimulation(deps)
}

export function createAgentChat({ call, loadSettings, safeStorage, fetchImpl = fetch }: AgentChatDeps) {
  const toolDeps: ToolDeps = { call }

  // A bad tool call (unknown name, invalid input, no open document) goes back to the model as the
  // tool's result so it can correct itself, instead of ending the whole turn.
  async function runTool(name: string, input: unknown): Promise<unknown> {
    const handler = Object.hasOwn(TOOL_HANDLERS, name) ? TOOL_HANDLERS[name as AgentMethod] : undefined
    if (!handler) return { error: `unknown tool: ${name}` }
    try {
      return (await handler(toolDeps, input)) ?? null
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  }

  async function handleSendMessage(text: string, image?: { dataBase64: string; mimeType: string }): Promise<ChatTurnResult> {
    const settings = await loadSettings()
    let send: (messages: AgentMessage[], tools: AgentToolSchema[]) => Promise<AgentResponse>

    // Strict branch: each side only ever builds its own provider's request. Errors propagate to the
    // user as-is; nothing here catches one and retries against the other provider.
    if (settings.provider === 'cloud') {
      if (!settings.cloud.apiKeyEncrypted) throw new AgentProviderError('No API key is set: add one in Settings > AI Agent.')
      const apiKey = decryptApiKey(safeStorage, settings.cloud.apiKeyEncrypted)
      send = (messages, tools) => sendCloudMessage({ apiKey }, messages, tools, fetchImpl)
    } else {
      const { baseUrl, model } = settings.local
      if (!model) throw new AgentProviderError('No Ollama model is set: pick one in Settings > AI Agent.')
      // Refuse rather than silently drop the image (the chat panel already disables attaching).
      if (image && !isVisionModel(model)) throw new AgentProviderError(`The local model "${model}" cannot read images.`)
      send = (messages, tools) => sendLocalMessage({ baseUrl, model }, messages, tools, fetchImpl)
    }

    // runChatTurn builds the user message itself (as messages[0], with no history): put the image in
    // front of its text in every request of the turn.
    const imageBlock: AgentContentBlock | undefined = image && { type: 'image', mimeType: image.mimeType, dataBase64: image.dataBase64 }
    const sendWithImage: typeof send = imageBlock ? (messages, tools) => send(messages.map((m, i) => (i === 0 ? { ...m, content: [imageBlock, ...m.content] } : m)), tools) : send

    // ponytail: each message is its own turn (no history kept between messages); keep the turn's
    // messages here and pass them as `history` if follow-up questions need earlier context.
    return runChatTurn({ send: sendWithImage, runTool }, [], text, TOOLS)
  }

  return { handleSendMessage }
}

/** What the chat panel shows: the reply and one line per tool call (its input), not the raw results. */
export function toChatReply(result: ChatTurnResult): AgentChatReply {
  return {
    reply: result.reply,
    toolCalls: result.toolCalls.map((c) => ({ name: c.name, summary: c.input === undefined || (typeof c.input === 'object' && c.input !== null && !Object.keys(c.input).length) ? '' : JSON.stringify(c.input).slice(0, 120) }))
  }
}
