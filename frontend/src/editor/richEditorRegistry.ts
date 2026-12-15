import { useEffect, useState } from 'react'
import type { Editor } from '@tiptap/react'

export type RichEditorImageInserter = (attachmentId: string | null, filename: string, previewSrc?: string) => boolean

export type RichEditorImageUpload = {
  editorId: string
  file: File
  insertImage: RichEditorImageInserter
}

export type RichEditorController = {
  editor: Editor
  insertImage: RichEditorImageInserter
  readOnly: boolean
}

const editorRegistry = new Map<string, RichEditorController>()
const imageUploadRequests = new Map<string, () => void>()
const scopedListeners = new Map<string, Set<() => void>>()
const activeListeners = new Set<() => void>()
let activeRichEditorId: string | null = null

export function registerRichEditor(editorId: string, controller: RichEditorController): () => void {
  editorRegistry.set(editorId, controller)
  notifyRichEditorRegistry(editorId)

  return () => {
    if (editorRegistry.get(editorId)?.editor === controller.editor) {
      editorRegistry.delete(editorId)
      const wasActive = activeRichEditorId === editorId
      if (wasActive) activeRichEditorId = null
      notifyRichEditorRegistry(editorId, wasActive)
    }
  }
}

export function setActiveRichEditor(editorId: string) {
  if (activeRichEditorId === editorId) return
  activeRichEditorId = editorId
  activeListeners.forEach((listener) => listener())
}

export function notifyRichEditorRegistry(editorId?: string, notifyActive = false) {
  if (editorId) {
    scopedListeners.get(editorId)?.forEach((listener) => listener())
    if (notifyActive || activeRichEditorId === editorId) {
      activeListeners.forEach((listener) => listener())
    }
    return
  }
  scopedListeners.forEach((listeners) => listeners.forEach((listener) => listener()))
  activeListeners.forEach((listener) => listener())
}

export function useRichEditorController(editorId?: string): RichEditorController | null {
  const [, setRevision] = useState(0)

  useEffect(() => {
    const listener = () => setRevision((revision) => revision + 1)
    if (editorId) {
      let set = scopedListeners.get(editorId)
      if (!set) {
        set = new Set()
        scopedListeners.set(editorId, set)
      }
      set.add(listener)
      return () => {
        set.delete(listener)
        if (set.size === 0) scopedListeners.delete(editorId)
      }
    }
    activeListeners.add(listener)
    return () => {
      activeListeners.delete(listener)
    }
  }, [editorId])

  if (editorId) return editorRegistry.get(editorId) ?? null
  return activeRichEditorId ? (editorRegistry.get(activeRichEditorId) ?? null) : null
}

export function richEditorImageInserterForElement(element: HTMLElement): RichEditorImageInserter | null {
  const editor = element.closest<HTMLElement>('.rich-editor')
  if (!editor?.id) return null
  return editorRegistry.get(editor.id)?.insertImage ?? null
}

export function richEditorControllerForId(editorId: string): RichEditorController | null {
  return editorRegistry.get(editorId) ?? null
}

export function richEditorImageInserterForId(editorId: string): RichEditorImageInserter | null {
  return richEditorControllerForId(editorId)?.insertImage ?? null
}

/**
 * The toolbar's upload flow for an editor, so the slash menu's Image opens the same file picker.
 * Registered while the toolbar can upload into that editor.
 */
export function registerImageUploadRequest(editorId: string, request: () => void): () => void {
  imageUploadRequests.set(editorId, request)
  return () => {
    if (imageUploadRequests.get(editorId) === request) imageUploadRequests.delete(editorId)
  }
}

export function imageUploadRequestForId(editorId: string): (() => void) | null {
  return imageUploadRequests.get(editorId) ?? null
}
