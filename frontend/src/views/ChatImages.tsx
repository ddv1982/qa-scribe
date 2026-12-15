import { createContext, useContext, useEffect, useId, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { getAttachmentPreviewDataUrl } from '../tauri'
import { ActionButton } from '../components/ActionButton'
import { useModalDialog } from '../hooks/useModalDialog'
import type { ChatImageFailure } from '../app/sessionChat.types'
import '../styles/chat-images.css'

type ImageReference = { attachmentId: string; filename: string }

export function ChatImageFailures({ failures, images, disabled, onRetry, onRemove, onRemoveImage }: {
  failures: readonly ChatImageFailure[]
  images: readonly ImageReference[]
  disabled: boolean
  onRetry?: (id: string) => Promise<void>
  onRemove?: (id: string) => Promise<void>
  onRemoveImage?: (id: string) => void
}) {
  if (!failures.length) return null
  return <ul className="chat-image-failures" aria-label="Failed images">
    {failures.map(failure => <li key={failure.id}>
      <p>{failure.filename}: {failure.message}</p>
      {failure.recovery?.kind === 'refresh_pending' ? <p>Reloading the conversation is required to check whether this image was saved. Retry or Remove failed will check again.</p> : null}
      {failure.recovery?.kind === 'verification_pending' ? <>
        <p>These attachments could belong to this failed import or another client. Retry verification, or remove each unverified attachment below and then choose Remove failed. Sending stays blocked until this is resolved.</p>
        <ul aria-label={`Unverified attachments for ${failure.filename}`}>
          {failure.recovery.images.map(image => <li key={image.attachmentId}>
            <ActionButton variant="secondary" disabled={disabled || !images.some(value => value.attachmentId === image.attachmentId)}
              onClick={() => onRemoveImage?.(image.attachmentId)}>Remove unverified {image.filename}</ActionButton>
            {!images.some(value => value.attachmentId === image.attachmentId) ? <span> Removed from message</span> : null}
          </li>)}
        </ul>
      </> : null}
      <ActionButton variant="secondary" disabled={disabled} onClick={() => void onRetry?.(failure.id)}>Retry {failure.filename}</ActionButton>
      <ActionButton variant="quiet" disabled={disabled} onClick={() => void onRemove?.(failure.id)}>Remove failed {failure.filename}</ActionButton>
    </li>)}
  </ul>
}

export function ChatImages({ images, disabled, onRemove, unverifiedIds = [] }: {
  images: readonly ImageReference[]
  disabled?: boolean
  onRemove?: (attachmentId: string) => void
  unverifiedIds?: readonly string[]
}) {
  if (!images.length) return null
  return <ul className="chat-images" aria-label={onRemove ? 'Attached images' : 'Message images'}>
    {images.map(image => <ChatImage key={image.attachmentId} image={image} disabled={disabled} onRemove={onRemove}
      unverified={unverifiedIds.includes(image.attachmentId)} />)}
  </ul>
}

const MAX_CHAT_IMAGE_PREVIEWS = 48

type ChatImagePreviewCache = {
  get: (attachmentId: string) => string | undefined
  set: (attachmentId: string, preview: string) => void
  clear: () => void
}

function createChatImagePreviewCache(): ChatImagePreviewCache {
  const entries = new Map<string, string>()
  return {
    get(attachmentId) {
      const value = entries.get(attachmentId)
      if (value !== undefined) {
        entries.delete(attachmentId)
        entries.set(attachmentId, value)
      }
      return value
    },
    set(attachmentId, preview) {
      entries.delete(attachmentId)
      entries.set(attachmentId, preview)
      if (entries.size > MAX_CHAT_IMAGE_PREVIEWS) {
        const oldest = entries.keys().next().value
        if (oldest !== undefined) entries.delete(oldest)
      }
    },
    clear() {
      entries.clear()
    },
  }
}

const ChatImagePreviewCacheContext = createContext<ChatImagePreviewCache | null>(null)

export function ChatImagePreviewCacheProvider({ children }: { children: ReactNode }) {
  const [cache] = useState(createChatImagePreviewCache)
  useEffect(() => () => cache.clear(), [cache])
  return <ChatImagePreviewCacheContext.Provider value={cache}>{children}</ChatImagePreviewCacheContext.Provider>
}

function ChatImage({ image, disabled, onRemove, unverified }: {
  image: ImageReference
  disabled?: boolean
  onRemove?: (attachmentId: string) => void
  unverified?: boolean
}) {
  const cache = useContext(ChatImagePreviewCacheContext)
  const [attempt, setAttempt] = useState(0)
  const cached = attempt === 0 ? cache?.get(image.attachmentId) ?? null : null
  const [fetched, setFetched] = useState<{ attachmentId: string; preview: string | null } | null>(null)
  const [expanded, setExpanded] = useState(false)
  useEffect(() => {
    if (cached) return
    let current = true
    void getAttachmentPreviewDataUrl(image.attachmentId).then(url => {
      if (!current) return
      if (url) cache?.set(image.attachmentId, url)
      setFetched({ attachmentId: image.attachmentId, preview: url })
    }).catch(() => {
      if (current) setFetched({ attachmentId: image.attachmentId, preview: null })
    })
    return () => { current = false }
  }, [cache, cached, image.attachmentId, attempt])
  const preview = cached ?? (fetched?.attachmentId === image.attachmentId ? fetched.preview : null)
  const loaded = cached !== null || fetched?.attachmentId === image.attachmentId
  return <li className="chat-image" data-attachment-id={image.attachmentId}>
    {preview ? <button className="chat-image-preview" type="button" aria-label={`Preview ${image.filename}`} onClick={() => setExpanded(true)}>
      <img src={preview} alt={image.filename} />
    </button> : <div className="chat-image-placeholder">
      <span>{loaded ? 'Preview unavailable' : 'Loading image…'}</span>
      {loaded ? <ActionButton variant="quiet" onClick={() => setAttempt(value => value + 1)}>Retry preview</ActionButton> : null}
    </div>}
    <span className="chat-image-name" title={image.filename}>{image.filename}</span>
    {onRemove ? <span className="chat-image-status">{unverified ? 'Verification pending' : 'Ready to send'}</span> : null}
    {onRemove ? <ActionButton className="chat-image-remove" variant="secondary" size="compact" iconOnly icon={X}
      aria-label={`Remove ${image.filename}`} disabled={disabled} onClick={() => onRemove(image.attachmentId)} /> : null}
    {expanded && preview ? <ImageDialog filename={image.filename} preview={preview} onClose={() => setExpanded(false)} /> : null}
  </li>
}

export function ImageDialog({ filename, preview, onClose }: { filename: string; preview: string; onClose: () => void }) {
  const ref = useModalDialog(onClose, { dismissOnBackdrop: true })
  const id = useId()
  return <dialog ref={ref} className="chat-image-dialog" aria-labelledby={id}>
    <header><h2 id={id}>{filename}</h2><ActionButton iconOnly icon={X} aria-label="Close image preview" onClick={onClose} /></header>
    <img src={preview} alt={filename} />
  </dialog>
}
