import { describe, expect, it } from 'vitest'
import { diagnosticPayloads, explainDiagnosticPayload } from '../src/renderer/agentBridge'
import { alarmConfig } from './helpers/configs'

describe('diagnosticPayloads', () => {
  it('translates each diagnostic and attaches its alarm message when mapped', () => {
    const translate = (key: string, params?: Record<string, string | number>) => `${key}${JSON.stringify(params ?? {})}`
    const catalog = alarmConfig('fanuc-0i')
    const diags = [{ line: 3, severity: 'alarm' as const, code: 'overtravel' as const }]
    const payloads = diagnosticPayloads(diags, translate, catalog)
    expect(payloads[0]).toMatchObject({ line: 3, severity: 'alarm', code: 'overtravel' })
    expect(payloads[0]?.message).toBe('diag.overtravel{}')
  })

  it('returns null when no diagnostic matches the code/line', () => {
    expect(explainDiagnosticPayload([], 'overtravel', 3)).toBeNull()
  })

  it('finds the matching diagnostic by code and line', () => {
    const payload = { line: 3, severity: 'alarm' as const, code: 'overtravel' as const, message: 'x' }
    expect(explainDiagnosticPayload([payload], 'overtravel', 3)).toBe(payload)
  })
})
