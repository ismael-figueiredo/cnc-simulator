import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentChat } from '../../src/renderer/components/AgentChat'
import { renderApp } from './render'

afterEach(cleanup)

describe('AgentChat', () => {
  it('sends the typed text', () => {
    const onSend = vi.fn()
    renderApp(<AgentChat messages={[]} busy={false} error={null} visionCapable onSend={onSend} />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'why does this alarm?' } })
    fireEvent.click(screen.getByRole('button', { name: /send/i }))
    expect(onSend).toHaveBeenCalledWith('why does this alarm?', undefined)
  })

  it('disables the image attach button with an explanation when the model is not vision-capable', () => {
    renderApp(<AgentChat messages={[]} busy={false} error={null} visionCapable={false} onSend={() => undefined} />)
    const attach = screen.getByRole('button', { name: /attach/i })
    expect(attach.hasAttribute('disabled')).toBe(true)
    expect(screen.getByText(/vision/i)).toBeTruthy()
  })

  it('shows the error message when one is set', () => {
    renderApp(<AgentChat messages={[]} busy={false} error="agent unreachable" visionCapable onSend={() => undefined} />)
    expect(screen.getByText('agent unreachable')).toBeTruthy()
  })
})
