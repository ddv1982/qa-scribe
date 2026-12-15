import { useCallback, useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type PointerEvent } from 'react'

const STORAGE_KEY = 'qa-scribe-side-panel-width'
const MIN_WIDTH = 320
const MAX_WIDTH = 680
const DEFAULT_ARIA_WIDTH = 440
const MAX_CONTAINER_RATIO = 0.65
const KEYBOARD_STEP = 24

function readSavedWidth(): number | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? clampWidth(parsed, MAX_WIDTH) : null
  } catch {
    return null
  }
}

function effectiveMaxWidth(panel: HTMLElement | null): number {
  const containerWidth = panel?.parentElement?.getBoundingClientRect().width ?? 0
  if (containerWidth > 0) {
    return Math.max(MIN_WIDTH, Math.round(Math.min(MAX_WIDTH, containerWidth * MAX_CONTAINER_RATIO)))
  }
  return MAX_WIDTH
}

function clampWidth(width: number, maxWidth: number): number {
  return Math.round(Math.min(maxWidth, Math.max(MIN_WIDTH, width)))
}

export function useSidePanelWidth() {
  const [width, setWidth] = useState<number | null>(() => readSavedWidth())
  const [measuredWidth, setMeasuredWidth] = useState<number>(DEFAULT_ARIA_WIDTH)
  const [maxWidth, setMaxWidth] = useState<number>(MAX_WIDTH)
  const observedPanelsRef = useRef<Set<HTMLElement>>(new Set())
  const observerRef = useRef<ResizeObserver | null>(null)

  useEffect(() => {
    if (width === null) return
    try {
      window.localStorage.setItem(STORAGE_KEY, String(width))
    } catch {
      // Ignore storage failures in restricted contexts.
    }
  }, [width])

  const syncFromPanel = useCallback((panel: HTMLElement | null) => {
    if (!panel || panel.hidden) return
    const nextMax = effectiveMaxWidth(panel)
    setMaxWidth(nextMax)
    const rendered = Math.round(panel.getBoundingClientRect().width)
    if (rendered > 0) setMeasuredWidth(clampWidth(rendered, nextMax))
  }, [])

  const syncVisiblePanels = useCallback(() => {
    for (const panel of observedPanelsRef.current) {
      if (panel.isConnected && !panel.hidden) {
        syncFromPanel(panel)
        return
      }
    }
  }, [syncFromPanel])

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      syncVisiblePanels()
    })
    observerRef.current = observer
    for (const panel of observedPanelsRef.current) {
      observer.observe(panel)
      if (panel.parentElement) observer.observe(panel.parentElement)
    }
    syncVisiblePanels()
    return () => {
      observer.disconnect()
      observerRef.current = null
    }
  }, [syncVisiblePanels])

  const observePanel = useCallback((panel: HTMLElement | null) => {
    if (!panel) return () => {}
    const parent = panel.parentElement
    if (!observedPanelsRef.current.has(panel)) {
      observedPanelsRef.current.add(panel)
      observerRef.current?.observe(panel)
      if (parent) observerRef.current?.observe(parent)
    }
    syncFromPanel(panel)
    return () => {
      observedPanelsRef.current.delete(panel)
      observerRef.current?.unobserve(panel)
      if (parent) {
        const parentStillObserved = Array.from(observedPanelsRef.current).some((other) => other.parentElement === parent)
        if (!parentStillObserved) observerRef.current?.unobserve(parent)
      }
    }
  }, [syncFromPanel])

  const onFocus = useCallback((event: FocusEvent<HTMLDivElement>) => {
    syncFromPanel(event.currentTarget.parentElement)
  }, [syncFromPanel])

  const onPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const handle = event.currentTarget
    const panel = handle.parentElement
    if (!panel) return
    event.preventDefault()
    const startX = event.clientX
    const nextMax = effectiveMaxWidth(panel)
    const startWidth = panel.getBoundingClientRect().width || width || DEFAULT_ARIA_WIDTH
    setMaxWidth(nextMax)
    handle.setPointerCapture?.(event.pointerId)

    function handleMove(moveEvent: globalThis.PointerEvent) {
      const cap = effectiveMaxWidth(panel)
      const next = clampWidth(startWidth + (startX - moveEvent.clientX), cap)
      setMaxWidth(cap)
      setMeasuredWidth(next)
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
  }, [width])

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    const panel = event.currentTarget.parentElement
    const cap = effectiveMaxWidth(panel)
    const rendered = panel ? Math.round(panel.getBoundingClientRect().width) : 0
    const current = rendered > 0 ? clampWidth(rendered, cap) : clampWidth(width ?? measuredWidth, cap)
    event.preventDefault()
    const next = event.key === 'Home'
      ? cap
      : event.key === 'End'
        ? MIN_WIDTH
        : event.key === 'ArrowLeft'
          ? clampWidth(current + KEYBOARD_STEP, cap)
          : clampWidth(current - KEYBOARD_STEP, cap)
    setMaxWidth(cap)
    setMeasuredWidth(next)
    setWidth(next)
  }, [measuredWidth, width])

  const resetWidth = useCallback(() => {
    setWidth(null)
    try {
      window.localStorage.removeItem(STORAGE_KEY)
    } catch {
      // Ignore storage failures.
    }
    window.requestAnimationFrame(() => {
      syncVisiblePanels()
    })
  }, [syncVisiblePanels])

  const ariaWidth = width !== null ? clampWidth(width, maxWidth) : clampWidth(measuredWidth, maxWidth)

  return { width, ariaWidth, minWidth: MIN_WIDTH, maxWidth, observePanel, onFocus, onPointerDown, onKeyDown, resetWidth }
}
