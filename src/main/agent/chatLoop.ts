// Provider-agnostic tool-calling chat loop: drives `send`/`runTool` (either cloud or local
// provider client, injected by the caller) through a turn until the provider stops requesting
// tools or the call cap is hit. Knows nothing about Anthropic/Ollama transport details.

import type { AgentMessage, AgentResponse, AgentToolSchema } from './cloudClient'

export class AgentToolLoopError extends Error {}

export interface ChatLoopDeps {
  send: (messages: AgentMessage[], tools: AgentToolSchema[]) => Promise<AgentResponse>
  runTool: (name: string, input: unknown) => Promise<unknown>
  maxToolCalls?: number
}

export interface ChatTurnResult {
  reply: string
  toolCalls: Array<{ name: string; input: unknown; result: unknown }>
}

const DEFAULT_MAX_TOOL_CALLS = 8

export async function runChatTurn(
  deps: ChatLoopDeps,
  history: AgentMessage[],
  userText: string,
  tools: AgentToolSchema[]
): Promise<ChatTurnResult> {
  const maxToolCalls = deps.maxToolCalls ?? DEFAULT_MAX_TOOL_CALLS
  const messages = [...history, { role: 'user' as const, content: [{ type: 'text' as const, text: userText }] }]
  const toolCalls: ChatTurnResult['toolCalls'] = []

  // Each iteration costs exactly one call to deps.send, so this bounds the loop to maxToolCalls
  // calls no matter what the provider returns — including a 'tool_use' response with no actual
  // tool_use blocks in it, which would otherwise never produce a tool to run or a text reply.
  for (let i = 0; i < maxToolCalls; i++) {
    const response = await deps.send(messages, tools)

    if (response.stopReason !== 'tool_use') {
      const reply = response.content
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('')
      return { reply, toolCalls }
    }

    const toolUseBlocks = response.content.filter((block) => block.type === 'tool_use')
    for (const block of toolUseBlocks) {
      const result = await deps.runTool(block.name, block.input)
      messages.push({ role: 'assistant', content: [block] })
      messages.push({ role: 'user', content: [{ type: 'tool_result', toolUseId: block.id, result }] })
      toolCalls.push({ name: block.name, input: block.input, result })
    }
  }

  throw new AgentToolLoopError('agent exceeded the maximum number of tool calls')
}
