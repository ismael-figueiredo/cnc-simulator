import { describe, expect, it, vi } from 'vitest'
import { AgentProviderError } from '../src/main/agent/cloudClient'
import { isVisionModel, sendLocalMessage } from '../src/main/agent/localClient'

// Mocks stand in for the global `fetch` the brief's test cases describe, typed through `unknown`
// (the repo's established pattern, e.g. tests/cloudClient.test.ts) rather than `as any`, so the
// strict eslint config stays clean.
const mockFetch = (response: { ok: boolean; status?: number; text?: () => Promise<string>; json?: () => Promise<unknown> }): typeof fetch =>
  vi.fn(() => Promise.resolve(response)) as unknown as typeof fetch

describe('isVisionModel', () => {
  it.each([
    ['llava:13b', true],
    ['qwen2-vl', true],
    ['llama3', false],
    ['mistral', false]
  ])('%s -> %s', (model, expected) => {
    expect(isVisionModel(model)).toBe(expected)
  })
})

describe('sendLocalMessage', () => {
  it('maps a successful Ollama /api/chat response to AgentResponse', async () => {
    const fetchImpl = mockFetch({ ok: true, json: () => Promise.resolve({ message: { role: 'assistant', content: 'hi', tool_calls: [] } }) })
    const result = await sendLocalMessage({ baseUrl: 'http://localhost:11434', model: 'llama3' }, [], [], fetchImpl)
    expect(result).toEqual({ content: [{ type: 'text', text: 'hi' }], stopReason: 'end_turn' })
  })

  it('throws AgentProviderError when Ollama is unreachable', async () => {
    const fetchImpl = vi.fn(() => Promise.reject(new Error('ECONNREFUSED'))) as unknown as typeof fetch
    await expect(sendLocalMessage({ baseUrl: 'http://localhost:11434', model: 'llama3' }, [], [], fetchImpl)).rejects.toThrow(AgentProviderError)
  })

  it('sends a timeout signal and turns its abort into AgentProviderError', async () => {
    const fetchImpl = vi.fn((_url: string, init: RequestInit) => {
      expect(init.signal).toBeInstanceOf(AbortSignal)
      return Promise.reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
    }) as unknown as typeof fetch
    await expect(sendLocalMessage({ baseUrl: 'http://x', model: 'm' }, [], [], fetchImpl)).rejects.toThrow(AgentProviderError)
  })

  it('gives every tool call a distinct id across the responses of one turn, so each tool_result resolves its own tool_name', async () => {
    const config = { baseUrl: 'http://x', model: 'm' }
    const call = (...names: string[]) => mockFetch({ ok: true, json: () => Promise.resolve({ message: { role: 'assistant', content: '', tool_calls: names.map((name) => ({ function: { name, arguments: {} } })) } }) })
    const first = await sendLocalMessage(config, [], [], call('get_diagnostics', 'get_collisions'))
    const second = await sendLocalMessage(config, [], [], call('apply_edit'))
    const uses = [...first.content, ...second.content].filter((b) => b.type === 'tool_use')
    expect(new Set(uses.map((b) => b.id)).size).toBe(3)

    const capture = vi.fn((_url: string, _init: RequestInit) => Promise.resolve({ ok: true, json: () => Promise.resolve({ message: { role: 'assistant', content: 'done' } }) }))
    const results = (content: typeof uses) => ({ role: 'user' as const, content: content.map((b) => ({ type: 'tool_result' as const, toolUseId: b.id, result: 'ok' })) })
    await sendLocalMessage(config, [
      { role: 'assistant', content: first.content }, results(first.content.filter((b) => b.type === 'tool_use')),
      { role: 'assistant', content: second.content }, results(second.content.filter((b) => b.type === 'tool_use'))
    ], [], capture as unknown as typeof fetch)
    const sent = JSON.parse(capture.mock.calls[0]?.[1].body as string) as { messages: { role: string; tool_name?: string }[] }
    expect(sent.messages.filter((m) => m.role === 'tool').map((m) => m.tool_name)).toEqual(['get_diagnostics', 'get_collisions', 'apply_edit'])
  })
})
