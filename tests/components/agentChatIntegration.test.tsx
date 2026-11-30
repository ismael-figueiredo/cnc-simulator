import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentChatDock } from '../../src/renderer/components/AgentChatDock'
import type { Platform } from '../../src/renderer/platform'
import { renderApp } from './render'

afterEach(cleanup)

// AgentChatDock is the exact component App.tsx mounts: it owns the chat state and calls
// platform.agent.send. Only the platform's send is faked here (the main-process boundary).
describe('AgentChat wired to a fake platform.agent.send', () => {
  type Send = Platform['agent']['send']
  const fakeAgent = (send: Send): Partial<Platform> => ({
    agent: { start: vi.fn(), stop: vi.fn(), onStateChanged: () => () => undefined, getSettings: vi.fn(), saveSettings: vi.fn(), send }
  })

  it('appends the user message, then the assistant reply once the send resolves', async () => {
    const send = vi.fn<Send>().mockResolvedValue({ reply: 'the overtravel is on line 3', toolCalls: [{ name: 'get_diagnostics', summary: '' }] })
    renderApp(<AgentChatDock visionCapable onClose={() => undefined} />, fakeAgent(send))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'why does this alarm?' } })
    fireEvent.click(screen.getByRole('button', { name: /send/i }))
    expect(screen.getByText('why does this alarm?')).toBeTruthy()
    await waitFor(() => expect(screen.getByText('the overtravel is on line 3')).toBeTruthy())
    expect(send).toHaveBeenCalledWith({ text: 'why does this alarm?' })
    expect(screen.getByText(/get_diagnostics/)).toBeTruthy()
  })

  it('shows the provider error and keeps the user message', async () => {
    const send = vi.fn<Send>().mockRejectedValue(new Error('Ollama request failed: connection refused'))
    renderApp(<AgentChatDock visionCapable onClose={() => undefined} />, fakeAgent(send))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hello' } })
    fireEvent.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(screen.getByText(/connection refused/)).toBeTruthy())
    expect(screen.getByText('hello')).toBeTruthy()
  })
})
