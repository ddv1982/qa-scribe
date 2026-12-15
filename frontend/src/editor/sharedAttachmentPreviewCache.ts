import { createManagedAttachmentPreviewCache, type ManagedAttachmentPreviewCache } from './editorHtml'

const MAX_SHARED_PREVIEWS = 48
const sharedPreviewOrder: string[] = []
let rawSharedCache: ManagedAttachmentPreviewCache | null = null

function getRawCache(): ManagedAttachmentPreviewCache {
  if (!rawSharedCache) rawSharedCache = createManagedAttachmentPreviewCache()
  return rawSharedCache
}

export const sharedAttachmentPreviewCache: ManagedAttachmentPreviewCache = {
  clear() {
    sharedPreviewOrder.length = 0
    rawSharedCache?.clear()
  },
  load(attachmentId) {
    touchPreviewId(attachmentId)
    return getRawCache().load(attachmentId)
  },
  retain(_attachmentIds) {
    // Shared cache keeps recent previews across views/reopens with bounded LRU eviction.
  },
  seed(attachmentId, preview) {
    touchPreviewId(attachmentId)
    getRawCache().seed(attachmentId, preview)
  },
}

function touchPreviewId(attachmentId: string) {
  const existing = sharedPreviewOrder.indexOf(attachmentId)
  if (existing >= 0) sharedPreviewOrder.splice(existing, 1)
  sharedPreviewOrder.push(attachmentId)
  if (sharedPreviewOrder.length > MAX_SHARED_PREVIEWS) {
    sharedPreviewOrder.splice(0, sharedPreviewOrder.length - MAX_SHARED_PREVIEWS)
    rawSharedCache?.retain(new Set(sharedPreviewOrder))
  }
}
