import { useEffect, useRef } from 'react'

/**
 * Opens a native `<dialog>` as a modal and routes `Escape`/backdrop-cancel
 * semantics to `onCancel`. Native `showModal()` provides focus-in, Tab
 * cycling, and background inerting (W3C H102) without any hand-rolled focus
 * trap.
 *
 * The dialog's own `close()` is never called by this hook: closing is left to
 * the caller unmounting the dialog once `onCancel`/`onConfirm` updates state.
 * We intercept the `cancel` event (fired for Escape) and prevent its default
 * so the native close-the-dialog steps don't race the React unmount. Because
 * we prevent that default, the browser's own focus-return-on-close (which is
 * part of those steps) never runs either, so we restore focus to the
 * previously-focused element ourselves on cleanup.
 *
 * Attach the returned ref to the `<dialog>` element.
 */
export function useModalDialog<T extends HTMLDialogElement = HTMLDialogElement>(
  onCancel: () => void,
  options: { dismissOnBackdrop?: boolean } = {},
) {
  const { dismissOnBackdrop = false } = options
  const dialogRef = useRef<T | null>(null)
  // Read `onCancel` through a ref so the open effect does not re-run (and
  // re-open/re-steal focus) when the caller passes a fresh closure each render.
  const onCancelRef = useRef(onCancel)
  const dismissOnBackdropRef = useRef(dismissOnBackdrop)
  useEffect(() => {
    onCancelRef.current = onCancel
    dismissOnBackdropRef.current = dismissOnBackdrop
  }, [dismissOnBackdrop, onCancel])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    const previouslyFocused = document.activeElement as HTMLElement | null

    if (!dialog.open) dialog.showModal()

    const element = dialog
    let pointerStartedOnBackdrop = false
    function isOnBackdrop(event: MouseEvent): boolean {
      if (event.target !== element) return false
      const rect = element.getBoundingClientRect()
      // In environments without layout (e.g. jsdom), rect is 0x0; trust target === dialog there.
      if (rect.width === 0 && rect.height === 0) return true
      return (
        event.clientX < rect.left
        || event.clientX > rect.right
        || event.clientY < rect.top
        || event.clientY > rect.bottom
      )
    }
    function handleCancel(event: Event) {
      event.preventDefault()
      onCancelRef.current()
    }
    function handlePointerDown(event: PointerEvent) {
      pointerStartedOnBackdrop = isOnBackdrop(event)
    }
    function handleClick(event: MouseEvent) {
      if (!dismissOnBackdropRef.current) return
      if (pointerStartedOnBackdrop && isOnBackdrop(event)) {
        onCancelRef.current()
      }
      pointerStartedOnBackdrop = false
    }

    dialog.addEventListener('cancel', handleCancel)
    dialog.addEventListener('pointerdown', handlePointerDown)
    dialog.addEventListener('click', handleClick)
    return () => {
      dialog.removeEventListener('cancel', handleCancel)
      dialog.removeEventListener('pointerdown', handlePointerDown)
      dialog.removeEventListener('click', handleClick)
      // Return focus to the trigger that opened the dialog, if it still exists.
      if (previouslyFocused && previouslyFocused.isConnected) previouslyFocused.focus()
    }
  }, [])

  return dialogRef
}
