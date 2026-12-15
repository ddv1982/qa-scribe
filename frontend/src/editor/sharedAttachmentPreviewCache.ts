import { createManagedAttachmentPreviewCache, type ManagedAttachmentPreviewCache } from './editorHtml'

const MAX_SHARED_PREVIEWS = 48
const sharedPreviewOrder: string[] = []
const inFlightCounts = new Map<string, number>()
let rawSharedCache: ManagedAttachmentPreviewCache | null = null

function getRawCache(): ManagedAttachmentPreviewCache {
  if (!rawSharedCache) rawSharedCache = createManagedAttachmentPreviewCache()
  return rawSharedCache
}

export const sharedAttachmentPreviewCache: ManagedAttachmentPreviewCache = {
  clear() {
    sharedPreviewOrder.length = 0
    inFlightCounts.clear()
    rawSharedCache?.clear()
  },
  load(attachmentId) {
    touchPreviewId(attachmentId, false)
    inFlightCounts.set(attachmentId, (inFlightCounts.get(attachmentId) ?? 0) + 1)
    return getRawCache().load(attachmentId).finally(() => {
      const remaining = (inFlightCounts.get(attachmentId) ?? 1) - 1
      if (remaining <= 0) inFlightCounts.delete(attachmentId)
      else inFlightCounts.set(attachmentId, remaining)
      evictSettledOverflow()
    })
  },
  retain(_attachmentIds) {
    // Shared cache keeps recent previews across views/reopens with bounded LRU eviction.
  },
  seed(attachmentId, preview) {
    touchPreviewId(attachmentId, true)
    getRawCache().seed(attachmentId, preview)
  },
}

function touchPreviewId(attachmentId: string, evictNow: boolean) {
  const existing = sharedPreviewOrder.indexOf(attachmentId)
  if (existing >= 0) sharedPreviewOrder.splice(existing, 1)
  sharedPreviewOrder.push(attachmentId)
  if (evictNow) evictSettledOverflow()
}

function evictSettledOverflow() {
  if (!rawSharedCache || sharedPreviewOrder.length <= MAX_SHARED_PREVIEWS) return
  let overflow = sharedPreviewOrder.length - MAX_SHARED_PREVIEWS
  for (let index = 0; index < sharedPreviewOrder.length && overflow > 0; ) {
    const id = sharedPreviewOrder[index]
    if (inFlightCounts.has(id)) {
      index += 1
      continue
    }
    sharedPreviewOrder.splice(index, 1)
    overflow -= 1
  }
  const retained = new Set(sharedPreviewOrder)
  for (const id of inFlightCounts.keys()) retained.add(id)
  rawSharedCache.retain(retained)
}
