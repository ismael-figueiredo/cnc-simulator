// Local provider client: talks to an Ollama server's /api/chat endpoint.
// Pure logic, no Electron imports — fetchImpl is injected so tests mock the network boundary only.
//
// Ollama's chat API has no `tool_use`/`tool_result` content-block types: images ride as a base64
// string array on the message's `images` field (not a content block like Anthropic's), tool
// definitions are `{ type: 'function', function: { name, description, parameters } }`, a model's
// tool call is reported on the assistant message's `tool_calls: [{ function: { name, arguments } }]`
// (no `id` field — Ollama does not assign one), and a tool's result is sent back as its own
// `{ role: 'tool', content, tool_name }` message rather than inlined in a user message.
// Verified against Ollama's own API reference (github.com/ollama/ollama docs/api.md, /api/chat
// section: message fields `role`/`content`/`thinking`/`images`/`tool_calls`/`tool_name`, the
// `tools` function-schema example, and the streamed/non-streamed response's `message` + `tool_calls`
// shape) on 2026-11-30.

import { randomUUID } from 'node:crypto'
import type { AgentContentBlock, AgentMessage, AgentResponse, AgentToolSchema } from './cloudClient'
import { AgentProviderError } from './cloudClient'

export interface LocalClientConfig {
  baseUrl: string
  model: string
}

/** Ollama loads a model on its first request (cold start), which can take a minute or more on a
 *  CPU-only machine before any token comes back: 120s is generous for that, yet still not forever. */
export const LOCAL_REQUEST_TIMEOUT_MS = 120_000

const VISION_MODEL_PATTERN = /llava|vision|vl\b/i

export function isVisionModel(model: string): boolean {
  return VISION_MODEL_PATTERN.test(model)
}

function toOllamaTool(tool: AgentToolSchema): unknown {
  return { type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.inputSchema } }
}

/** Flattens our provider-agnostic messages into Ollama's wire shape, including a `tool_name` lookup
 *  for `tool_result` blocks since Ollama's `tool`-role message needs the name, not just an id. */
function toOllamaMessages(messages: AgentMessage[]): unknown[] {
  const toolNameById = new Map<string, string>()
  for (const message of messages) {
    for (const block of message.content) {
      if (block.type === 'tool_use') toolNameById.set(block.id, block.name)
    }
  }

  const result: unknown[] = []
  for (const message of messages) {
    const text = message.content
      .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
      .map((block) => block.text)
      .join('\n')
    const images = message.content
      .filter((block): block is { type: 'image'; mimeType: string; dataBase64: string } => block.type === 'image')
      .map((block) => block.dataBase64)
    const toolCalls = message.content
      .filter((block): block is { type: 'tool_use'; id: string; name: string; input: unknown } => block.type === 'tool_use')
      .map((block) => ({ function: { name: block.name, arguments: block.input } }))

    if (text || images.length > 0 || toolCalls.length > 0) {
      result.push({
        role: message.role,
        content: text,
        ...(images.length > 0 ? { images } : {}),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {})
      })
    }

    for (const block of message.content) {
      if (block.type === 'tool_result') {
        result.push({
          role: 'tool',
          content: typeof block.result === 'string' ? block.result : JSON.stringify(block.result),
          tool_name: toolNameById.get(block.toolUseId) ?? block.toolUseId
        })
      }
    }
  }
  return result
}

interface OllamaToolCall {
  function: { name: string; arguments: unknown }
}

interface OllamaChatResponse {
  message: { role: string; content: string; tool_calls?: OllamaToolCall[] }
}

function fromOllamaResponse(json: OllamaChatResponse): AgentResponse {
  const toolCalls = json.message.tool_calls ?? []
  const content: AgentContentBlock[] = []
  if (json.message.content) content.push({ type: 'text', text: json.message.content })
  // Ollama assigns no call id; a per-response index would repeat across the responses of one
  // multi-step turn and make toOllamaMessages' id->tool_name lookup resolve the wrong tool
  toolCalls.forEach((call) => {
    content.push({ type: 'tool_use', id: `ollama-tool-${randomUUID()}`, name: call.function.name, input: call.function.arguments })
  })
  return { content, stopReason: toolCalls.length > 0 ? 'tool_use' : 'end_turn' }
}

export async function sendLocalMessage(
  config: LocalClientConfig,
  messages: AgentMessage[],
  tools: AgentToolSchema[],
  fetchImpl: typeof fetch = fetch
): Promise<AgentResponse> {
  const body = {
    model: config.model,
    messages: toOllamaMessages(messages),
    tools: tools.map(toOllamaTool),
    stream: false
  }

  let response: { ok: boolean; status?: number; text?: () => Promise<string>; json: () => Promise<unknown> }
  try {
    response = await fetchImpl(`${config.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(LOCAL_REQUEST_TIMEOUT_MS)
    })
  } catch (error) {
    throw new AgentProviderError(`Ollama request failed: ${error instanceof Error ? error.message : String(error)}`)
  }

  if (!response.ok) {
    const detail = response.text ? await response.text() : ''
    throw new AgentProviderError(`Ollama API error (${response.status}): ${detail}`)
  }

  let json: unknown
  try {
    json = await response.json()
  } catch (error) {
    throw new AgentProviderError(`Ollama returned malformed JSON: ${error instanceof Error ? error.message : String(error)}`)
  }

  return fromOllamaResponse(json as OllamaChatResponse)
}
