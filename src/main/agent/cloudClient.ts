// Cloud provider client: talks to Anthropic's Messages API (https://api.anthropic.com/v1/messages).
// Pure logic, no Electron imports — fetchImpl is injected so tests mock the network boundary only.
//
// Anthropic's Messages API has no `tool` role: a tool result goes back as a `tool_result` content
// block inside a `user`-role message (referencing the originating `tool_use` block's id), and an
// image is a content block of `{ type: 'image', source: { type: 'base64', media_type, data } }`.
// Verified against Anthropic's current API docs (Messages API reference, "Using the Messages API",
// and "Handle tool calls") on 2026-11-30.

export type AgentContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; mimeType: string; dataBase64: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; toolUseId: string; result: unknown }

export interface AgentMessage {
  role: 'user' | 'assistant'
  content: AgentContentBlock[]
}

export interface AgentToolSchema {
  name: string
  description: string
  inputSchema: unknown
}

export interface AgentResponse {
  content: AgentContentBlock[]
  stopReason: 'end_turn' | 'tool_use'
}

export class AgentProviderError extends Error {}

export interface CloudClientConfig {
  apiKey: string
  model?: string
}

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages'
const ANTHROPIC_VERSION = '2026-10-21'
const DEFAULT_MODEL = 'claude-sonnet-5-5'
const DEFAULT_MAX_TOKENS = 4096
/** A server that accepts the connection but never answers must not hang the chat forever. 120s
 *  covers a long tool-heavy reply; an abort surfaces as a TimeoutError caught below. */
export const CLOUD_REQUEST_TIMEOUT_MS = 120_000

/** Maps our provider-agnostic content block to an Anthropic request content block. */
function toAnthropicBlock(block: AgentContentBlock): unknown {
  switch (block.type) {
    case 'text':
      return { type: 'text', text: block.text }
    case 'image':
      return { type: 'image', source: { type: 'base64', media_type: block.mimeType, data: block.dataBase64 } }
    case 'tool_use':
      return { type: 'tool_use', id: block.id, name: block.name, input: block.input }
    case 'tool_result':
      return {
        type: 'tool_result',
        tool_use_id: block.toolUseId,
        content: typeof block.result === 'string' ? block.result : JSON.stringify(block.result)
      }
  }
}

function toAnthropicMessage(message: AgentMessage): unknown {
  return { role: message.role, content: message.content.map(toAnthropicBlock) }
}

function toAnthropicTool(tool: AgentToolSchema): unknown {
  return { name: tool.name, description: tool.description, input_schema: tool.inputSchema }
}

export async function sendCloudMessage(
  config: CloudClientConfig,
  messages: AgentMessage[],
  tools: AgentToolSchema[],
  fetchImpl: typeof fetch = fetch
): Promise<AgentResponse> {
  const body = {
    model: config.model ?? DEFAULT_MODEL,
    max_tokens: DEFAULT_MAX_TOKENS,
    messages: messages.map(toAnthropicMessage),
    tools: tools.map(toAnthropicTool)
  }

  let response: { ok: boolean; status?: number; text?: () => Promise<string>; json: () => Promise<unknown> }
  try {
    response = await fetchImpl(ANTHROPIC_URL, {
      method: 'POST',
      headers: {
        'x-api-key': config.apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
        'content-type': 'application/json'
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(CLOUD_REQUEST_TIMEOUT_MS)
    })
  } catch (error) {
    throw new AgentProviderError(`Anthropic request failed: ${error instanceof Error ? error.message : String(error)}`)
  }

  if (!response.ok) {
    const detail = response.text ? await response.text() : ''
    throw new AgentProviderError(`Anthropic API error (${response.status}): ${detail}`)
  }

  let json: { content: AgentContentBlock[]; stop_reason: 'end_turn' | 'tool_use' }
  try {
    json = (await response.json()) as typeof json
  } catch (error) {
    // Also where a timeout while reading the body lands
    throw new AgentProviderError(`Anthropic returned malformed JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  return { content: json.content, stopReason: json.stop_reason }
}
