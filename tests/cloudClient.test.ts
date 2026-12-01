import { describe, expect, it, vi } from 'vitest'
import { AgentProviderError, sendCloudMessage } from '../src/main/agent/cloudClient'

// Mocks stand in for the global `fetch` the brief's test cases describe, typed through `unknown`
// (the repo's established pattern for partial test doubles, e.g. tests/agentRouter.test.ts) rather
// than `as any`, so the strict eslint config stays clean.
const mockFetch = (response: { ok: boolean; status?: number; text?: () => Promise<string>; json?: () => Promise<unknown> }): typeof fetch =>
  vi.fn(() => Promise.resolve(response)) as unknown as typeof fetch

describe('sendCloudMessage', () => {
  it('maps a successful Anthropic response to AgentResponse', async () => {
    const fetchImpl = mockFetch({ ok: true, json: () => Promise.resolve({ content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn' }) })
    const result = await sendCloudMessage({ apiKey: 'k' }, [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }], [], fetchImpl)
    expect(result).toEqual({ content: [{ type: 'text', text: 'hi' }], stopReason: 'end_turn' })
  })

  it('throws AgentProviderError on a non-ok response instead of hanging', async () => {
    const fetchImpl = mockFetch({ ok: false, status: 401, text: () => Promise.resolve('invalid api key') })
    await expect(sendCloudMessage({ apiKey: 'bad' }, [], [], fetchImpl)).rejects.toThrow(AgentProviderError)
  })

  it('throws AgentProviderError when the network call itself rejects', async () => {
    const fetchImpl = vi.fn(() => Promise.reject(new Error('ENOTFOUND'))) as unknown as typeof fetch
    await expect(sendCloudMessage({ apiKey: 'k' }, [], [], fetchImpl)).rejects.toThrow(AgentProviderError)
  })

  it('throws AgentProviderError when a 200 response has an unparseable body', async () => {
    const fetchImpl = mockFetch({ ok: true, json: () => Promise.reject(new SyntaxError('Unexpected token <')) })
    await expect(sendCloudMessage({ apiKey: 'k' }, [], [], fetchImpl)).rejects.toThrow(AgentProviderError)
  })

  it('sends a timeout signal and turns its abort into AgentProviderError', async () => {
    const fetchImpl = vi.fn((_url: string, init: RequestInit) => {
      expect(init.signal).toBeInstanceOf(AbortSignal)
      return Promise.reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
    }) as unknown as typeof fetch
    await expect(sendCloudMessage({ apiKey: 'k' }, [], [], fetchImpl)).rejects.toThrow(AgentProviderError)
  })
})
