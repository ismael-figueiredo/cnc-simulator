import { describe, expect, it, vi } from 'vitest'
import { applyEdit, explainDiagnostic, getCollisions, getDiagnostics, getProgram, rerunSimulation } from '../src/main/mcp/tools'

describe('mcp tools', () => {
  it('getProgram forwards to the bridge', async () => {
    const call = vi.fn().mockResolvedValue({ text: 'G0X0', machineId: 'm', controlId: 'c' })
    expect(await getProgram({ call })).toEqual({ text: 'G0X0', machineId: 'm', controlId: 'c' })
    expect(call).toHaveBeenCalledWith('get_program', undefined)
  })

  it('getDiagnostics and getCollisions forward to the bridge', async () => {
    const call = vi.fn().mockResolvedValue([])
    await getDiagnostics({ call })
    expect(call).toHaveBeenCalledWith('get_diagnostics', undefined)
    await getCollisions({ call })
    expect(call).toHaveBeenCalledWith('get_collisions', undefined)
  })

  it('explainDiagnostic rejects an unknown diagnostic code without calling the bridge', async () => {
    const call = vi.fn()
    await expect(explainDiagnostic({ call }, { code: 'not-a-real-code', line: 1 })).rejects.toThrow()
    expect(call).not.toHaveBeenCalled()
  })

  it('applyEdit rejects input without a string text, without calling the bridge', async () => {
    const call = vi.fn()
    await expect(applyEdit({ call }, {})).rejects.toThrow()
    await expect(applyEdit({ call }, { text: 5 })).rejects.toThrow()
    expect(call).not.toHaveBeenCalled()
  })

  it('applyEdit accepts an empty string and still forwards it', async () => {
    const call = vi.fn().mockResolvedValue(undefined)
    await applyEdit({ call }, { text: '' })
    expect(call).toHaveBeenCalledWith('apply_edit', { text: '' })
  })

  it('rerunSimulation forwards to the bridge and returns fresh counts', async () => {
    const call = vi.fn().mockResolvedValue({ diagnostics: [], collisions: { holder: [], fixture: [] } })
    expect(await rerunSimulation({ call })).toEqual({ diagnostics: [], collisions: { holder: [], fixture: [] } })
  })
})
