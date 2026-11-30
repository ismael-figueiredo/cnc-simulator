import { describe, expect, it, vi } from 'vitest'
import { createAgentChat, toChatReply } from '../src/main/agent/index'
import { AgentProviderError } from '../src/main/agent/cloudClient'
import type { AgentSettings, SafeStorageLike } from '../src/main/agent/settings'

const storage: SafeStorageLike = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s),
  decryptString: (b) => b.toString()
}
const cloud: AgentSettings = { provider: 'cloud', cloud: { apiKeyEncrypted: Buffer.from('sk-test').toString('base64') }, local: { baseUrl: 'http://localhost:11434', model: 'llava' } }
const local = (model: string): AgentSettings => ({ provider: 'local', cloud: cloud.cloud, local: { baseUrl: 'http://localhost:11434', model } })
const ok = (json: unknown) => ({ ok: true, json: () => Promise.resolve(json) }) as unknown as Response
const urls = (fetchImpl: ReturnType<typeof vi.fn>) => fetchImpl.mock.calls.map((c) => String(c[0]))
const bodyOf = (fetchImpl: ReturnType<typeof vi.fn>, i = 0) => JSON.parse((fetchImpl.mock.calls[i]?.[1] as { body: string }).body) as Record<string, unknown>

function chat(settings: AgentSettings, fetchImpl: ReturnType<typeof vi.fn>, call = vi.fn()) {
  return createAgentChat({ call, loadSettings: () => Promise.resolve(settings), safeStorage: storage, fetchImpl: fetchImpl as unknown as typeof fetch })
}

describe('createAgentChat', () => {
  it('cloud: a failing request is reported, never retried against Ollama', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('offline'))
    await expect(chat(cloud, fetchImpl).handleSendMessage('hi')).rejects.toBeInstanceOf(AgentProviderError)
    expect(urls(fetchImpl)).toEqual(['https://api.anthropic.com/v1/messages'])
    expect((fetchImpl.mock.calls[0]?.[1] as RequestInit).headers).toMatchObject({ 'x-api-key': 'sk-test' })
  })

  it('local: a failing request is reported, never retried against the cloud', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('connection refused'))
    await expect(chat(local('qwen2.5'), fetchImpl).handleSendMessage('hi')).rejects.toBeInstanceOf(AgentProviderError)
    expect(urls(fetchImpl)).toEqual(['http://localhost:11434/api/chat'])
  })

  it('local: refuses an image for a non-vision model without sending anything', async () => {
    const fetchImpl = vi.fn()
    await expect(chat(local('qwen2.5'), fetchImpl).handleSendMessage('look', { dataBase64: 'AAAA', mimeType: 'image/png' })).rejects.toThrow(/cannot read images/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('local vision model: the image rides on the user message, to Ollama only', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(ok({ message: { role: 'assistant', content: 'a chipped corner' } }))
    const r = await chat(local('llava'), fetchImpl).handleSendMessage('look', { dataBase64: 'AAAA', mimeType: 'image/png' })
    expect(r.reply).toBe('a chipped corner')
    expect(urls(fetchImpl)).toEqual(['http://localhost:11434/api/chat'])
    expect(bodyOf(fetchImpl).messages).toEqual([{ role: 'user', content: 'look', images: ['AAAA'] }])
  })

  it('cloud: no key set is an error, with no request made', async () => {
    const fetchImpl = vi.fn()
    await expect(chat({ ...cloud, cloud: { apiKeyEncrypted: null } }, fetchImpl).handleSendMessage('hi')).rejects.toThrow(/API key/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('runs tools through the bridge call and feeds bad tool calls back as errors', async () => {
    const call = vi.fn().mockResolvedValue([{ code: 'overtravel', line: 3 }])
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(ok({ content: [{ type: 'tool_use', id: 't1', name: 'get_diagnostics', input: {} }, { type: 'tool_use', id: 't2', name: 'rm_rf', input: {} }], stop_reason: 'tool_use' }))
      .mockResolvedValueOnce(ok({ content: [{ type: 'text', text: 'line 3 overtravels' }], stop_reason: 'end_turn' }))
    const r = await chat(cloud, fetchImpl, call).handleSendMessage('why?')
    expect(call).toHaveBeenCalledWith('get_diagnostics', undefined)
    expect(r.toolCalls.map((c) => c.result)).toEqual([[{ code: 'overtravel', line: 3 }], { error: 'unknown tool: rm_rf' }])
    expect(toChatReply(r)).toEqual({ reply: 'line 3 overtravels', toolCalls: [{ name: 'get_diagnostics', summary: '' }, { name: 'rm_rf', summary: '' }] })
  })
})

describe('createAgentChat apply_edit', () => {
  it('feeds a malformed apply_edit back to the model without reaching the bridge', async () => {
    const call = vi.fn()
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(ok({ content: [{ type: 'tool_use', id: 't1', name: 'apply_edit', input: { text: 5 } }], stop_reason: 'tool_use' }))
      .mockResolvedValueOnce(ok({ content: [{ type: 'text', text: 'sorry' }], stop_reason: 'end_turn' }))
    const r = await chat(cloud, fetchImpl, call).handleSendMessage('fix it')
    expect(call).not.toHaveBeenCalled()
    expect(JSON.stringify(r.toolCalls[0]?.result)).toMatch(/"error"/)
  })
})
