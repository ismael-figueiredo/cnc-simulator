import { describe, expect, it, vi } from 'vitest'
import { AgentProviderError, sendCloudMessage } from '../src/main/agent/cloudClient'

describe('sendCloudMessage', () => {
  it('maps a successful Anthropic response to AgentResponse', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn' }) })
    const result = await sendCloudMessage({ apiKey: 'k' }, [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }], [], fetchImpl as any)
    expect(result).toEqual({ content: [{ type: 'text', text: 'hi' }], stopReason: 'end_turn' })
  })

  it('throws AgentProviderError on a non-ok response instead of hanging', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, status: 401, text: async () => 'invalid api key' })
    await expect(sendCloudMessage({ apiKey: 'bad' }, [], [], fetchImpl as any)).rejects.toThrow(AgentProviderError)
  })

  it('throws AgentProviderError when the network call itself rejects', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('ENOTFOUND'))
    await expect(sendCloudMessage({ apiKey: 'k' }, [], [], fetchImpl as any)).rejects.toThrow(AgentProviderError)
  })
})
