import { memo, useMemo } from 'react'
import { ChevronRight } from 'lucide-react'
import type { JSONContent } from '@tiptap/core'
import { RichDocumentPreview } from '../editor/RichDocumentPreview'
import { serializeRichEditorDocument, type RichEditorDocument } from '../editor/editorDocument'

function sections(document: RichEditorDocument) {
  const groups: JSONContent[][] = [[]]
  for (const node of document.doc.content ?? []) {
    if (node.type === 'heading') groups.push([])
    groups[groups.length - 1].push(node)
  }
  return groups.filter(group => group.length > 0)
}

function excerpt(document: RichEditorDocument, nodes: JSONContent[]): RichEditorDocument {
  return { ...document, doc: { ...document.doc, content: nodes } }
}

export const ChatProposalContent = memo(function ChatProposalContent({ before, after }: { before: RichEditorDocument | null; after: RichEditorDocument }) {
  const diff = useMemo(() => {
    const old = before ? sections(before) : []
    const revised = sections(after)
    const nextKeys = revised.map(group => serializeRichEditorDocument(excerpt(after, group)))
    const oldKeys = before ? old.map(group => serializeRichEditorDocument(excerpt(before, group))) : []
    let start = 0
    while (start < oldKeys.length && start < nextKeys.length && oldKeys[start] === nextKeys[start]) start++
    let oldEnd = oldKeys.length
    let nextEnd = nextKeys.length
    while (oldEnd > start && nextEnd > start && oldKeys[oldEnd - 1] === nextKeys[nextEnd - 1]) {
      oldEnd--
      nextEnd--
    }
    const changedAfterNodes = revised.slice(start, nextEnd).flat()
    const changedBeforeNodes = old.slice(start, oldEnd).flat()
    return {
      changedAfter: changedAfterNodes.length ? excerpt(after, changedAfterNodes) : null,
      changedBefore: before && changedBeforeNodes.length ? excerpt(before, changedBeforeNodes) : null,
    }
  }, [before, after])

  if (!before || (!diff.changedBefore && !diff.changedAfter)) {
    return <RichDocumentPreview value={after} ariaLabel="Suggested content" />
  }
  return <>
    {diff.changedAfter ? <RichDocumentPreview value={diff.changedAfter} ariaLabel="Suggested sections" /> : null}
    {diff.changedBefore ? <details>
      <summary><ChevronRight className="disclosure-chevron" size={14} aria-hidden="true" />Previous sections</summary>
      <RichDocumentPreview value={diff.changedBefore} ariaLabel="Previous sections" />
    </details> : null}
    <details>
      <summary><ChevronRight className="disclosure-chevron" size={14} aria-hidden="true" />Full suggestion</summary>
      <RichDocumentPreview value={after} ariaLabel="Full suggested content" />
    </details>
  </>
})
