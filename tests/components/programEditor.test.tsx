import { cleanup, fireEvent } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { createRef } from 'react'
import { ProgramEditor, type EditorHandle } from '../../src/renderer/components/ProgramEditor'
import { renderApp } from './render'

afterEach(cleanup)

describe('ProgramEditor.replaceAll', () => {
  it('replaces the whole document and keeps it undoable', () => {
    const ref = createRef<EditorHandle>()
    renderApp(<ProgramEditor ref={ref} text="G0X0" fontSize={14} onEdit={() => undefined} />)
    ref.current?.replaceAll('G1X10')
    expect(ref.current?.getText()).toBe('G1X10')
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'z', ctrlKey: true })
    expect(ref.current?.getText()).toBe('G0X0')
  })

  it('replaces with an empty string without throwing', () => {
    const ref = createRef<EditorHandle>()
    renderApp(<ProgramEditor ref={ref} text="G0X0" fontSize={14} onEdit={() => undefined} />)
    expect(() => ref.current?.replaceAll('')).not.toThrow()
    expect(ref.current?.getText()).toBe('')
  })
})
