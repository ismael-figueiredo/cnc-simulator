// Agent settings (cloud/local provider choice, API key, local endpoint): pure logic, no Electron
// imports, so it's unit-testable without mocking the module. Persistence (app.getPath, safeStorage,
// fs) lives in main.ts, which injects the real `safeStorage` as a SafeStorageLike here.

export interface AgentSettings {
  provider: 'cloud' | 'local'
  cloud: { apiKeyEncrypted: string | null }
  local: { baseUrl: string; model: string }
}

/** Shape of Electron's `safeStorage`, narrowed to what encryptApiKey/decryptApiKey need. */
export interface SafeStorageLike {
  isEncryptionAvailable: () => boolean
  encryptString: (plain: string) => Buffer
  decryptString: (encrypted: Buffer) => string
}

export function defaultAgentSettings(): AgentSettings {
  return { provider: 'local', cloud: { apiKeyEncrypted: null }, local: { baseUrl: 'http://localhost:11434', model: '' } }
}

/** Encrypts an API key for storage on disk, as a base64 string (safeStorage returns a Buffer). */
export function encryptApiKey(storage: SafeStorageLike, apiKey: string): string {
  return storage.encryptString(apiKey).toString('base64')
}

export function decryptApiKey(storage: SafeStorageLike, encoded: string): string {
  return storage.decryptString(Buffer.from(encoded, 'base64'))
}
