import { memo, useEffect, useMemo, useRef } from 'react'
import { renderToReactElement } from '@tiptap/static-renderer/pm/react'
import { normalizeRichEditorDocument, type RichEditorDocument } from './editorDocument'
import { richTextEditorExtensions } from './editorExtensions'
import { hydrateManagedAttachmentPreviews } from './editorHtml'
import { sharedAttachmentPreviewCache } from './sharedAttachmentPreviewCache'

type RichDocumentPreviewProps = {
  value: RichEditorDocument
  ariaLabel?: string
  className?: string
  placeholder?: string
}

export const RichDocumentPreview = memo(function RichDocumentPreview({
  value,
  ariaLabel = 'Document preview',
  className,
  placeholder,
}: RichDocumentPreviewProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const previewLoadRef = useRef(0)
  const previewRetryTimerRef = useRef<number | null>(null)
  const rendered = useMemo(() => {
    const normalized = normalizeRichEditorDocument(value)
    try {
      return renderToReactElement({
        extensions: richTextEditorExtensions(),
        content: normalized.doc,
        options: {
          nodeMapping: {
            taskItem: ({ node, children }) => {
              const checked = Boolean(node.attrs.checked)
              return (
                <li data-checked={checked ? 'true' : 'false'} data-type="taskItem">
                  <label>
                    <input key={checked ? '1' : '0'} type="checkbox" defaultChecked={checked} readOnly tabIndex={-1} />
                    <span />
                  </label>
                  <div>{children}</div>
                </li>
              )
            },
          },
        },
      })
    } catch {
      return null
    }
  }, [value])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const loadId = previewLoadRef.current + 1
    previewLoadRef.current = loadId
    if (previewRetryTimerRef.current !== null) {
      window.clearTimeout(previewRetryTimerRef.current)
      previewRetryTimerRef.current = null
    }
    const hydrate = () => {
      if (!container.isConnected || previewLoadRef.current !== loadId) return
      void hydrateManagedAttachmentPreviews(
        container,
        () => container.isConnected && previewLoadRef.current === loadId,
        sharedAttachmentPreviewCache,
      ).then((retryAfterMs) => {
        if (retryAfterMs === null || !container.isConnected || previewLoadRef.current !== loadId) return
        previewRetryTimerRef.current = window.setTimeout(() => {
          previewRetryTimerRef.current = null
          hydrate()
        }, retryAfterMs)
      })
    }
    hydrate()
    return () => {
      previewLoadRef.current += 1
      if (previewRetryTimerRef.current !== null) {
        window.clearTimeout(previewRetryTimerRef.current)
        previewRetryTimerRef.current = null
      }
    }
  }, [rendered])

  return (
    <div
      ref={containerRef}
      className={['rich-editor', 'rich-document-preview', className].filter(Boolean).join(' ')}
      role="region"
      aria-label={ariaLabel}
      data-placeholder={placeholder}
    >
      {rendered}
    </div>
  )
})
