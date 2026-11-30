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
})
