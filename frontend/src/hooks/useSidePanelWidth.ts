import { useCallback, useEffect, useState, type KeyboardEvent, type PointerEvent } from 'react'

const STORAGE_KEY = 'qa-scribe-side-panel-width'
const MIN_WIDTH = 320
const MAX_WIDTH = 680
const KEYBOARD_STEP = 24

function readSavedWidth(): number | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? clampWidth(parsed) : null
  } catch {
    return null
  }
}

function clampWidth(width: number): number {
  return Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width)))
}

export function useSidePanelWidth() {
  const [width, setWidth] = useState<number | null>(() => readSavedWidth())

  useEffect(() => {
    if (width === null) return
    try {
      window.localStorage.setItem(STORAGE_KEY, String(width))
    } catch {
      // Ignore storage failures in restricted contexts.
    }
  }, [width])

  const onPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const handle = event.currentTarget
    const panel = handle.parentElement
    if (!panel) return
    event.preventDefault()
    const startX = event.clientX
    const startWidth = panel.getBoundingClientRect().width
    handle.setPointerCapture?.(event.pointerId)

    function handleMove(moveEvent: globalThis.PointerEvent) {
      const next = clampWidth(startWidth + (startX - moveEvent.clientX))
      setWidth(next)
    }

    function handleEnd() {
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', handleEnd)
      window.removeEventListener('pointercancel', handleEnd)
    }

    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleEnd)
    window.addEventListener('pointercancel', handleEnd)
  }, [])

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    const panel = event.currentTarget.parentElement
    const current = width ?? (panel ? Math.round(panel.getBoundingClientRect().width) : 420)
    event.preventDefault()
    if (event.key === 'Home') setWidth(MAX_WIDTH)
    else if (event.key === 'End') setWidth(MIN_WIDTH)
    else if (event.key === 'ArrowLeft') setWidth(clampWidth(current + KEYBOARD_STEP))
    else setWidth(clampWidth(current - KEYBOARD_STEP))
  }, [width])

  const resetWidth = useCallback(() => {
    setWidth(null)
    try {
      window.localStorage.removeItem(STORAGE_KEY)
    } catch {
      // Ignore storage failures.
    }
  }, [])

  return { width, minWidth: MIN_WIDTH, maxWidth: MAX_WIDTH, onPointerDown, onKeyDown, resetWidth }
}
