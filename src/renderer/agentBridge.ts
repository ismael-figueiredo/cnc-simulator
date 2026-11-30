import type { AlarmCatalog, Diagnostic, DiagnosticCode } from '@core/index'
import { machineAlarm } from '@core/interp/alarms'
import type { Collisions } from './collisions'

/** The agent's view of the open program: its text and the machine/control it runs on. */
export interface AgentProgramSnapshot {
  text: string
  machineId: string
  controlId: string
}

/** A diagnostic with its translated text and (when the control's catalog maps it) its alarm message. */
export interface AgentDiagnosticPayload extends Diagnostic {
  message: string
  alarmMessage?: string
}

export type AgentCollisionPayload = Collisions

export interface AgentRerunResult {
  diagnostics: AgentDiagnosticPayload[]
  collisions: AgentCollisionPayload
}

/** Diagnostics as text for the agent: translated, with the control's own alarm message when mapped. */
export function diagnosticPayloads(
  diagnostics: readonly Diagnostic[],
  translate: (key: string, params?: Record<string, string | number>) => string,
  catalog: AlarmCatalog | null
): AgentDiagnosticPayload[] {
  return diagnostics.map((d) => {
    const alarmMessage = machineAlarm(catalog, d.code, d.params)?.message
    const payload: AgentDiagnosticPayload = { ...d, message: translate(`diag.${d.code}`, d.params) }
    if (alarmMessage !== undefined) payload.alarmMessage = alarmMessage
    return payload
  })
}

/** The diagnostic the agent asked to explain, or null when none matches. */
export function explainDiagnosticPayload(diagnostics: readonly AgentDiagnosticPayload[], code: DiagnosticCode, line: number): AgentDiagnosticPayload | null {
  return diagnostics.find((d) => d.code === code && d.line === line) ?? null
}
