import { describe, expect, it } from 'vitest'
import { decryptApiKey, defaultAgentSettings, encryptApiKey, type SafeStorageLike } from '../src/main/agent/settings'

const fakeStorage: SafeStorageLike = {
  isEncryptionAvailable: () => true,
  encryptString: (plain) => Buffer.from(`enc:${plain}`),
  decryptString: (encrypted) => encrypted.toString().replace(/^enc:/, '')
}

describe('agent settings', () => {
  it('defaults to the local provider with no key needed', () => {
    expect(defaultAgentSettings()).toEqual({ provider: 'local', cloud: { apiKeyEncrypted: null }, local: { baseUrl: 'http://localhost:11434', model: '' } })
  })

  it('round-trips an API key through the encrypt/decrypt pair', () => {
    const encoded = encryptApiKey(fakeStorage, 'sk-test-123')
    expect(decryptApiKey(fakeStorage, encoded)).toBe('sk-test-123')
  })
})
