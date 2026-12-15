import Image from '@tiptap/extension-image'
import Link from '@tiptap/extension-link'
import Placeholder from '@tiptap/extension-placeholder'
import type { Extensions } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import TaskItem from '@tiptap/extension-task-item'
import TaskList from '@tiptap/extension-task-list'
import { managedAttachmentProtocol, isSafeEditorLinkUrl } from './editorHtml'
import { Panel } from './editorPanels'
import { editorTableExtensions } from './editorTables'
import { managedAttachmentIdFromSrc } from './htmlUtils'

const ManagedImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      src: {
        default: null,
        parseHTML: (element: HTMLElement) => element.getAttribute('src'),
        renderHTML: (attributes) => {
          const attachmentId = stringAttribute(attributes.attachmentId)
          const source = attachmentId ? `${managedAttachmentProtocol}${attachmentId}` : stringAttribute(attributes.src)
          return source ? { src: source } : {}
        },
      },
      attachmentId: {
        default: null,
        parseHTML: (element: HTMLElement) => element.getAttribute('data-attachment-id') || managedAttachmentIdFromSrc(element.getAttribute('src') ?? ''),
        renderHTML: (attributes) => {
          const attachmentId = stringAttribute(attributes.attachmentId)
          return attachmentId ? { 'data-attachment-id': attachmentId } : {}
        },
      },
      visualSource: { default: null, rendered: false },
      alt: {
        default: null,
        parseHTML: (element: HTMLElement) => element.getAttribute('alt'),
        renderHTML: (attributes) => {
          const alt = stringAttribute(attributes.alt)
          return alt ? { alt } : {}
        },
      },
    }
  },
})

const baseRichTextEditorExtensions: Extensions = [
  StarterKit.configure({
    heading: { levels: [1, 2, 3, 4, 5, 6] },
    link: false,
  }),
  Link.configure({
    autolink: true,
    enableClickSelection: true,
    linkOnPaste: true,
    openOnClick: false,
    HTMLAttributes: {
      target: '_blank',
      rel: 'noreferrer',
    },
    isAllowedUri: (url) => isSafeEditorLinkUrl(url),
    shouldAutoLink: (url) => isSafeEditorLinkUrl(url),
  }),
  ManagedImage.configure({
    allowBase64: true,
  }),
  TaskList,
  TaskItem.extend({ content: 'paragraph (paragraph | image)*' }).configure({
    nested: false,
  }),
  ...editorTableExtensions,
  Panel,
]

export function richTextEditorExtensions(placeholder?: string): Extensions {
  if (placeholder === undefined) return baseRichTextEditorExtensions
  return [
    ...baseRichTextEditorExtensions,
    Placeholder.configure({
      placeholder,
    }),
  ]
}

function stringAttribute(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}
