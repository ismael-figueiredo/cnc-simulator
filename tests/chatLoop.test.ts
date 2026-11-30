import { describe, expect, it, vi } from 'vitest'
import { AgentToolLoopError, runChatTurn } from '../src/main/agent/chatLoop'
import type { AgentResponse } from '../src/main/agent/cloudClient'

describe('runChatTurn', () => {
  it('runs a tool call then returns the final text reply', async () => {
    const send = vi
      .fn<(...args: unknown[]) => Promise<AgentResponse>>()
      .mockResolvedValueOnce({ content: [{ type: 'tool_use', id: '1', name: 'get_program', input: {} }], stopReason: 'tool_use' })
      .mockResolvedValueOnce({ content: [{ type: 'text', text: 'done' }], stopReason: 'end_turn' })
    const runTool = vi.fn().mockResolvedValue({ text: 'G0X0' })
    const result = await runChatTurn({ send, runTool }, [], 'what does this do?', [])
    expect(result).toEqual({ reply: 'done', toolCalls: [{ name: 'get_program', input: {}, result: { text: 'G0X0' } }] })
  })

  it('stops after maxToolCalls instead of looping forever', async () => {
    const send = vi
      .fn<(...args: unknown[]) => Promise<AgentResponse>>()
      .mockResolvedValue({ content: [{ type: 'tool_use', id: '1', name: 'get_program', input: {} }], stopReason: 'tool_use' })
    const runTool = vi.fn().mockResolvedValue({})
    await expect(runChatTurn({ send, runTool, maxToolCalls: 3 }, [], 'loop', [])).rejects.toThrow(AgentToolLoopError)
    expect(send).toHaveBeenCalledTimes(3)
  })

  it('stops after maxToolCalls even when a tool_use response has no tool_use blocks', async () => {
    // Degenerate provider response: stopReason says tool_use but content is empty, so there is no
    // tool_use block to ever run. The loop must still count this as a call toward the cap, not
    // spin forever waiting for a tool_use block that will never appear.
    const send = vi
      .fn<(...args: unknown[]) => Promise<AgentResponse>>()
      .mockResolvedValue({ content: [], stopReason: 'tool_use' })
    const runTool = vi.fn().mockResolvedValue({})
    await expect(runChatTurn({ send, runTool, maxToolCalls: 3 }, [], 'loop', [])).rejects.toThrow(AgentToolLoopError)
    expect(send).toHaveBeenCalledTimes(3)
    expect(runTool).not.toHaveBeenCalled()
  })
})
