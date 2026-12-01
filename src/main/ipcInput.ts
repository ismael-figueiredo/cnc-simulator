import { z } from 'zod'
import type { OpenedFile, SaveAgentSettingsRequest, SaveProjectRequest, SendAgentMessageRequest } from '../preload/api'

// Arguments of the IPC handlers come from the window: their types are a promise, not a guarantee.

const OpenedFileInput = z.object({ name: z.string(), path: z.string(), text: z.string() })

const SaveProjectInput = z.object({
  project: z.record(z.string(), z.unknown()),
  projectPath: z.string(),
  programPath: z.string()
})

const SaveAgentSettingsInput = z.object({
  provider: z.enum(['cloud', 'local']),
  apiKey: z.string().min(1).optional(), // omitted keeps the stored key; an empty string is never a key
  local: z.object({ baseUrl: z.string(), model: z.string() })
})

const SendAgentMessageInput = z.object({
  text: z.string().min(1),
  image: z.object({ dataBase64: z.string(), mimeType: z.enum(['image/png', 'image/jpeg']) }).optional()
})

/** The program to save, or null if the window sent something else. */
export function parseOpenedFile(value: unknown): OpenedFile | null {
  const r = OpenedFileInput.safeParse(value)
  return r.success ? r.data : null
}

export function parseSaveProjectRequest(value: unknown): SaveProjectRequest | null {
  const r = SaveProjectInput.safeParse(value)
  return r.success ? r.data : null
}

export function parseSaveAgentSettingsRequest(value: unknown): SaveAgentSettingsRequest | null {
  const r = SaveAgentSettingsInput.safeParse(value)
  return r.success ? r.data : null
}

export function parseSendAgentMessageRequest(value: unknown): SendAgentMessageRequest | null {
  const r = SendAgentMessageInput.safeParse(value)
  return r.success ? r.data : null
}
