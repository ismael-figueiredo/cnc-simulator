import { describe, expect, it, vi } from 'vitest'
import { createAgentRouter, type AgentCapableHandle, type AgentRequest } from '../src/renderer/agentRouter'

describe('createAgentRouter', () => {
  it('dispatches a request to the active handle and replies with its result', () => {
    const handle = { agentGetProgram: () => ({ text: 'G0X0', machineId: 'm', controlId: 'c' }) } as unknown as AgentCapableHandle
    const reply = vi.fn()
    let listener: (req: AgentRequest) => void = () => undefined
    createAgentRouter({ getActiveHandle: () => handle, onRequest: (l) => { listener = l; return () => undefined }, reply })
    listener({ id: '1', method: 'get_program' })
    expect(reply).toHaveBeenCalledWith('1', { text: 'G0X0', machineId: 'm', controlId: 'c' }, undefined)
  })

  it('replies with an error when there is no active document', () => {
    const reply = vi.fn()
    let listener: (req: AgentRequest) => void = () => undefined
    createAgentRouter({ getActiveHandle: () => undefined, onRequest: (l) => { listener = l; return () => undefined }, reply })
    listener({ id: '2', method: 'get_program' })
    expect(reply).toHaveBeenCalledWith('2', undefined, 'no active document')
  })

  it('unwraps apply_edit\'s { text } payload into the program text for the handle', () => {
    const agentApplyEdit = vi.fn()
    const handle = { agentApplyEdit } as unknown as AgentCapableHandle
    let listener: (req: AgentRequest) => void = () => undefined
    createAgentRouter({ getActiveHandle: () => handle, onRequest: (l) => { listener = l; return () => undefined }, reply: vi.fn() })
    listener({ id: '3', method: 'apply_edit', params: { text: 'G0 X1' } })
    expect(agentApplyEdit).toHaveBeenCalledWith('G0 X1')
  })

  it('replies with an error when apply_edit throws (e.g. the document is in MEM, not EDIT)', () => {
    const handle = { agentApplyEdit: () => { throw new Error('Cannot apply an edit: the active document is not in edit mode') } } as unknown as AgentCapableHandle
    const reply = vi.fn()
    let listener: (req: AgentRequest) => void = () => undefined
    createAgentRouter({ getActiveHandle: () => handle, onRequest: (l) => { listener = l; return () => undefined }, reply })
    listener({ id: '4', method: 'apply_edit', params: { text: 'G0 X1' } })
    expect(reply).toHaveBeenCalledWith('4', undefined, 'Error: Cannot apply an edit: the active document is not in edit mode')
  })

  it('awaits an async read (get_diagnostics) before replying', async () => {
    const handle = { agentGetDiagnostics: () => Promise.resolve([]) } as unknown as AgentCapableHandle
    const reply = vi.fn()
    let listener: (req: AgentRequest) => void = () => undefined
    createAgentRouter({ getActiveHandle: () => handle, onRequest: (l) => { listener = l; return () => undefined }, reply })
    listener({ id: '5', method: 'get_diagnostics' })
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith('5', [], undefined))
  })
})
