import { useState } from 'react'
import type { AgentSettingsView, SaveAgentSettingsRequest } from '../../preload/api'
import { useI18n } from '../i18n'
import { Dialog } from './Dialog'

// The dialog's own words, kept here (like the examples' texts) rather than in the full catalogs.
const TEXT = {
  provider: { en: 'Provider', 'pt-BR': 'Provedor', es: 'Proveedor' },
  cloud: { en: 'Cloud (Anthropic, your API key)', 'pt-BR': 'Nuvem (Anthropic, sua chave de API)', es: 'Nube (Anthropic, tu clave de API)' },
  local: { en: 'Local (Ollama, nothing leaves this computer)', 'pt-BR': 'Local (Ollama, nada sai deste computador)', es: 'Local (Ollama, nada sale de este equipo)' },
  apiKey: { en: 'API key', 'pt-BR': 'Chave de API', es: 'Clave de API' },
  apiKeySaved: { en: 'A key is saved; type a new one to replace it', 'pt-BR': 'Há uma chave salva; digite outra para substituí-la', es: 'Hay una clave guardada; escribe otra para reemplazarla' },
  baseUrl: { en: 'Ollama address', 'pt-BR': 'Endereço do Ollama', es: 'Dirección de Ollama' },
  model: { en: 'Model', 'pt-BR': 'Modelo', es: 'Modelo' }
}

interface Props {
  settings: AgentSettingsView
  onSave: (request: SaveAgentSettingsRequest) => void
  onClose: () => void
}

/** Settings > AI Agent: cloud (API key) or local (Ollama). The key field is write-only: a stored key
 *  is never shown or sent back, and an empty field leaves it as it is. */
export function AgentSettingsDialog({ settings, onSave, onClose }: Props) {
  const { t, l } = useI18n()
  const [provider, setProvider] = useState(settings.provider)
  const [apiKey, setApiKey] = useState('')
  const [baseUrl, setBaseUrl] = useState(settings.local.baseUrl)
  const [model, setModel] = useState(settings.local.model)
  const key = apiKey.trim()
  const valid = provider === 'cloud' ? settings.hasApiKey || key !== '' : baseUrl.trim() !== '' && model.trim() !== ''

  return (
    <Dialog
      title={t('menu.agentSettings')}
      className="agent-settings"
      footer={
        <>
          <button className="btn" onClick={onClose}>{t('common.cancel')}</button>
          <button
            className="btn primary"
            disabled={!valid}
            onClick={() => onSave({ provider, local: { baseUrl: baseUrl.trim(), model: model.trim() }, ...(key ? { apiKey: key } : {}) })}
          >
            {t('menu.save')}
          </button>
        </>
      }
      onClose={onClose}
    >
      <div className="agent-settings-body">
        <fieldset>
          <legend>{l(TEXT.provider)}</legend>
          {(['cloud', 'local'] as const).map((p) => (
            <label key={p} className="radio">
              <input type="radio" name="agent-provider" checked={provider === p} onChange={() => setProvider(p)} />
              <span>{l(TEXT[p])}</span>
            </label>
          ))}
        </fieldset>
        {provider === 'cloud' ? (
          <label>
            <span>{l(TEXT.apiKey)}</span>
            <input type="password" autoComplete="off" value={apiKey} placeholder={settings.hasApiKey ? l(TEXT.apiKeySaved) : ''} onChange={(e) => setApiKey(e.target.value)} />
          </label>
        ) : (
          <>
            <label>
              <span>{l(TEXT.baseUrl)}</span>
              <input type="url" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
            </label>
            <label>
              <span>{l(TEXT.model)}</span>
              <input type="text" value={model} placeholder="llava, qwen2.5…" onChange={(e) => setModel(e.target.value)} />
            </label>
          </>
        )}
      </div>
    </Dialog>
  )
}
