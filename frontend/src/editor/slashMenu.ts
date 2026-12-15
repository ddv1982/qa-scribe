/**
 * The slash menu: typing `/` in the editor lists the blocks it can insert, filtered by what
 * follows (see `slashMenuItems.ts`). Escape closes it, through the suggestion plugin.
 */
import { Extension, type Editor } from '@tiptap/core'
import { PluginKey } from '@tiptap/pm/state'
import { ReactRenderer } from '@tiptap/react'
import Suggestion, { type SuggestionProps } from '@tiptap/suggestion'
import { slashMenuItems, type SlashMenuItem } from './slashMenuItems'
import { SlashMenuList, type SlashMenuHandle, type SlashMenuListProps } from './SlashMenuList'

function renderSlashMenu() {
  let component: ReactRenderer<SlashMenuHandle, SlashMenuListProps> | null = null
  let unmount: (() => void) | null = null
  let items: SlashMenuItem[] = []
  return {
    onStart: (props: SuggestionProps<SlashMenuItem, SlashMenuItem>) => {
      component = new ReactRenderer(SlashMenuList, { props, editor: props.editor, className: 'slash-menu-popup' })
      unmount = props.mount(component.element)
    },
    onUpdate: (props: SuggestionProps<SlashMenuItem, SlashMenuItem>) => {
      // Keep the previous options visible until the new query resolves.
      if (!props.loading) items = props.items
      component?.updateProps({ ...props, items })
    },
    onKeyDown: ({ event }: { event: KeyboardEvent }) => component?.ref?.onKeyDown(event) ?? false,
    onExit: () => {
      unmount?.()
      component?.destroy()
      component = null
      unmount = null
      items = []
    },
  }
}

export const SlashMenu = Extension.create({
  name: 'slashMenu',
  // Handle the menu's Enter before the table cell's line break shortcut.
  priority: 1100,

  addProseMirrorPlugins() {
    return [
      Suggestion<SlashMenuItem, SlashMenuItem>({
        pluginKey: new PluginKey('slashMenu'),
        editor: this.editor,
        char: '/',
        // A code block holds literal text, so `/` stays a character there.
        // Outside tables, trigger only at the start of a textblock so inline QA paths like `GET /checkout` stay literal.
        allow: ({ state, range }) => {
          const resolved = state.doc.resolve(range.from)
          if (resolved.parent.type.spec.code) return false
          let inTableCell = false
          for (let depth = resolved.depth; depth > 0; depth -= 1) {
            const name = resolved.node(depth).type.name
            if (name === 'tableCell' || name === 'tableHeader') {
              inTableCell = true
              break
            }
          }
          return inTableCell || range.from === resolved.start()
        },
        items: ({ editor, query }: { editor: Editor; query: string }) => slashMenuItems(editor, query),
        command: ({ editor, range, props }) => props.run(editor, range),
        render: renderSlashMenu,
      }),
    ]
  },
})
