import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAgentBridge } from '../src/main/mcp/bridge'

describe('createAgentBridge', () => {
  afterEach(() => vi.useRealTimers())

  function setup() {
    const send = vi.fn()
    let reply: (id: string, result: unknown, error?: string) => void = () => undefined
    const bridge = createAgentBridge(() => ({ webContents: { send } }), (h) => { reply = h }, 1000)
    return { bridge, send, reply: (id: string, result: unknown, error?: string) => reply(id, result, error) }
  }

  it('resolves with the renderer reply for the same id', async () => {
    const { bridge, send, reply } = setup()
    const p = bridge.call('get_program')
    const { id } = send.mock.calls[0]?.[1] as { id: string }
    reply(id, { text: 'G0' })
    await expect(p).resolves.toEqual({ text: 'G0' })
  })

  it('rejects with a timeout when the renderer never replies, and ignores a late reply', async () => {
    vi.useFakeTimers()
    const { bridge, send, reply } = setup()
    const p = bridge.call('get_diagnostics')
    const assertion = expect(p).rejects.toThrow('agent request timed out')
    vi.advanceTimersByTime(1000)
    await assertion
    const { id } = send.mock.calls[0]?.[1] as { id: string }
    expect(() => reply(id, [])).not.toThrow()
  })
})
