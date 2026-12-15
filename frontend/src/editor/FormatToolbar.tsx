import { primaryShortcutLabel } from '../app/platformShortcuts'
import { ActionButton } from '../components/ActionButton'
import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent, type MouseEvent } from 'react'
import type { Editor } from '@tiptap/react'
import { selectedRect } from '@tiptap/pm/tables'
import {
  BetweenHorizontalEnd,
  BetweenHorizontalStart,
  BetweenVerticalEnd,
  BetweenVerticalStart,
  Bold,
  Code,
  Grid2x2X,
  ImageIcon,
  Italic,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  SeparatorHorizontal,
  SquareMinus,
  Strikethrough,
  Table,
  Trash2,
  type LucideIcon,
} from 'lucide-react'
import { blockStyles, currentBlockStyle, setBlockStyle } from './blockStyles'
import { isSafeEditorLinkUrl } from './editorHtml'
import { registerImageUploadRequest, useRichEditorController, type RichEditorImageInserter, type RichEditorImageUpload } from './richEditorRegistry'

type FormatToolbarProps = {
  editorId?: string
  onUploadImage?: (input: RichEditorImageUpload) => void | Promise<void>
}

type EditorSelection = Editor['state']['selection']

export function FormatToolbar({ editorId, onUploadImage }: FormatToolbarProps) {
  const generatedId = useId()
  const toolbarRef = useRef<HTMLDivElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const uploadInserterRef = useRef<RichEditorImageInserter | null>(null)
  const linkInputRef = useRef<HTMLInputElement | null>(null)
  const linkPopoverRef = useRef<HTMLFormElement | null>(null)
  const savedSelectionRef = useRef<EditorSelection | null>(null)
  const [activeControlId, setActiveControlId] = useState('block-style')
  const controller = useRichEditorController(editorId)
  const editor = controller?.editor ?? null
  const disabled = !editor || Boolean(controller?.readOnly)
  const inTable = Boolean(editor && !disabled && editor.isActive('table'))
  const tableUnavailable: Partial<Record<TableCommand, boolean>> = inTable && editor
    ? (() => {
      const rect = selectedRect(editor.state)
      return {
        deleteRow: rect.top === 0 && rect.bottom === rect.map.height,
        deleteColumn: rect.left === 0 && rect.right === rect.map.width,
      }
    })()
    : {}
  const activeControlUnavailable =
    disabled
    || (activeControlId === 'divider' && inTable)
    || (activeControlId === 'insertTable' && inTable)
    || (activeControlId === 'uploadImage' && !onUploadImage)
    || (tableControlIds.has(activeControlId) && (!inTable || Boolean(tableUnavailable[activeControlId as TableCommand])))
  const effectiveActiveControlId = activeControlUnavailable ? 'block-style' : activeControlId
  const blockValue = currentBlockStyle(editor)
  const linkErrorId = `${editorId ?? generatedId}-link-error`

  function saveEditorSelection() {
    if (!editor || editor.state.selection.empty) {
      savedSelectionRef.current = null
      return
    }
    savedSelectionRef.current = editor.state.selection
  }

  function restoreSavedSelection() {
    const selection = savedSelectionRef.current
    savedSelectionRef.current = null
    if (!editor || !selection) return

    try {
      editor.view.dispatch(editor.state.tr.setSelection(selection))
    } catch {
      // The document changed after the selection was captured; let TipTap use its current selection.
    }
  }

  function applyBlockStyle(value: string) {
    restoreSavedSelection()
    setBlockStyle(editor, value)
  }

  // Inline link editor. `window.prompt`/`window.alert` are no-ops on macOS wry
  // (WKWebView returns null without a WKUIDelegate), so we edit links in an
  // inline popover instead. Behaviour parity with the old prompt flow: the
  // current href is prefilled, an empty submit removes the link, and an unsafe
  // scheme is rejected with an inline message.
  const [linkPopover, setLinkPopover] = useState<{ value: string; error: string | null } | null>(null)

  function openLinkEditor() {
    if (!editor) return
    saveEditorSelection()
    const currentHref: unknown = editor.getAttributes('link').href
    setLinkPopover({ value: typeof currentHref === 'string' ? currentHref : '', error: null })
  }

  function closeLinkEditor() {
    savedSelectionRef.current = null
    setLinkPopover(null)
    editor?.chain().focus().run()
  }

  function submitLinkEditor(event: FormEvent) {
    event.preventDefault()
    if (!editor || !linkPopover) return
    const trimmedUrl = linkPopover.value.trim()
    if (!trimmedUrl) {
      restoreSavedSelection()
      editor.chain().focus().extendMarkRange('link').unsetLink().run()
      setLinkPopover(null)
      return
    }
    if (!isSafeEditorLinkUrl(trimmedUrl)) {
      setLinkPopover({ value: linkPopover.value, error: 'Use an http, https, or mailto link.' })
      return
    }
    restoreSavedSelection()
    editor.chain().focus().extendMarkRange('link').setLink({ href: trimmedUrl }).run()
    setLinkPopover(null)
  }

  useEffect(() => {
    if (!linkPopover) return
    linkInputRef.current?.focus()
    function handleOutsidePointer(event: PointerEvent) {
      if (event.target instanceof Node && linkPopoverRef.current?.contains(event.target)) return
      savedSelectionRef.current = null
      setLinkPopover(null)
    }
    document.addEventListener('pointerdown', handleOutsidePointer, true)
    return () => document.removeEventListener('pointerdown', handleOutsidePointer, true)
  }, [linkPopover])

  function requestImageUpload() {
    if (!controller || !onUploadImage) return
    uploadInserterRef.current = controller.insertImage
    controller.editor.chain().focus().run()
    fileInputRef.current?.click()
  }

  const requestImageUploadRef = useRef(requestImageUpload)
  useEffect(() => {
    requestImageUploadRef.current = requestImageUpload
  })
  const canUpload = Boolean(editorId && onUploadImage && !disabled)
  useEffect(() => {
    if (!editorId || !canUpload) return
    return registerImageUploadRequest(editorId, () => requestImageUploadRef.current())
  }, [canUpload, editorId])

  function handleImageSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    const insertImage = uploadInserterRef.current
    uploadInserterRef.current = null
    if (!file || !insertImage || !onUploadImage || !editorId) return
    void onUploadImage({ editorId, file, insertImage })
  }

  function handleToolbarKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    if (linkPopoverRef.current?.contains(target)) return
    const controls = Array.from(
      toolbarRef.current?.querySelectorAll<HTMLElement>('[data-toolbar-control]:not(:disabled)') ?? [],
    )
    if (controls.length === 0) return
    const currentIndex = controls.indexOf(target)
    if (currentIndex === -1) return
    const nextIndex = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? controls.length - 1
        : event.key === 'ArrowLeft'
          ? (currentIndex - 1 + controls.length) % controls.length
          : (currentIndex + 1) % controls.length
    const next = controls[nextIndex]
    if (!next) return
    event.preventDefault()
    const nextId = next.dataset.toolbarControl
    if (nextId) setActiveControlId(nextId)
    next.focus()
  }

  return (
    <div ref={toolbarRef} className="format-toolbar" role="toolbar" aria-label="Formatting toolbar" onKeyDown={handleToolbarKeyDown}>
      <select
        data-toolbar-control="block-style"
        tabIndex={effectiveActiveControlId === 'block-style' ? 0 : -1}
        value={blockValue}
        aria-label="Block style"
        aria-controls={editorId}
        disabled={disabled}
        onMouseDown={saveEditorSelection}
        onFocus={() => {
          setActiveControlId('block-style')
          saveEditorSelection()
        }}
        onChange={(event) => {
          applyBlockStyle(event.target.value)
        }}
      >
        {blockStyles.map(({ value, label }) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      <span className="toolbar-divider" aria-hidden="true" />
      <ToolbarButton controlId="bold" activeControlId={effectiveActiveControlId} onActivateControl={setActiveControlId} label="Bold" shortcut={primaryShortcutLabel('B')} icon={Bold} active={editor?.isActive('bold')} disabled={disabled} controlsId={editorId} command={() => editor?.chain().focus().toggleBold().run()} />
      <ToolbarButton controlId="italic" activeControlId={effectiveActiveControlId} onActivateControl={setActiveControlId} label="Italic" shortcut={primaryShortcutLabel('I')} icon={Italic} active={editor?.isActive('italic')} disabled={disabled} controlsId={editorId} command={() => editor?.chain().focus().toggleItalic().run()} />
      <ToolbarButton
        controlId="strike"
        activeControlId={effectiveActiveControlId}
        onActivateControl={setActiveControlId}
        label="Strikethrough"
        icon={Strikethrough}
        active={editor?.isActive('strike')}
        disabled={disabled}
        controlsId={editorId}
        command={() => editor?.chain().focus().toggleStrike().run()}
      />
      <ToolbarButton controlId="code" activeControlId={effectiveActiveControlId} onActivateControl={setActiveControlId} label="Inline code" shortcut={primaryShortcutLabel('E')} icon={Code} active={editor?.isActive('code')} disabled={disabled} controlsId={editorId} command={() => editor?.chain().focus().toggleCode().run()} />
      <ToolbarButton
        controlId="bulletList"
        activeControlId={effectiveActiveControlId}
        onActivateControl={setActiveControlId}
        label="Bulleted list"
        icon={List}
        active={editor?.isActive('bulletList')}
        disabled={disabled}
        controlsId={editorId}
        command={() => editor?.chain().focus().toggleBulletList().run()}
      />
      <ToolbarButton
        controlId="orderedList"
        activeControlId={effectiveActiveControlId}
        onActivateControl={setActiveControlId}
        label="Numbered list"
        icon={ListOrdered}
        active={editor?.isActive('orderedList')}
        disabled={disabled}
        controlsId={editorId}
        command={() => editor?.chain().focus().toggleOrderedList().run()}
      />
      <ToolbarButton
        controlId="taskList"
        activeControlId={effectiveActiveControlId}
        onActivateControl={setActiveControlId}
        label="Checklist"
        icon={ListChecks}
        active={editor?.isActive('taskList')}
        disabled={disabled}
        controlsId={editorId}
        command={() => editor?.chain().focus().toggleTaskList().run()}
      />
      <ToolbarButton
        controlId="divider"
        activeControlId={effectiveActiveControlId}
        onActivateControl={setActiveControlId}
        label="Divider"
        icon={SeparatorHorizontal}
        // A divider has no place in a cell; inserted there it would split the table.
        disabled={disabled || inTable}
        controlsId={editorId}
        command={() => editor?.chain().focus().setHorizontalRule().run()}
      />
      <ToolbarButton
        controlId="insertTable"
        activeControlId={effectiveActiveControlId}
        onActivateControl={setActiveControlId}
        label="Insert table"
        icon={Table}
        // A cell holds one paragraph, so tables do not nest.
        disabled={disabled || inTable}
        controlsId={editorId}
        command={() => editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}
      />
      <ToolbarButton controlId="link" activeControlId={effectiveActiveControlId} onActivateControl={setActiveControlId} label="Link" icon={Link2} active={editor?.isActive('link')} disabled={disabled} controlsId={editorId} command={openLinkEditor} />
      <ToolbarButton controlId="uploadImage" activeControlId={effectiveActiveControlId} onActivateControl={setActiveControlId} label="Upload image" icon={ImageIcon} command={requestImageUpload} disabled={disabled || !onUploadImage} controlsId={editorId} />
      {editor && inTable ? <TableControls editor={editor} unavailable={tableUnavailable} controlsId={editorId} activeControlId={effectiveActiveControlId} onActivateControl={setActiveControlId} /> : null}
      <input ref={fileInputRef} className="toolbar-file-input" type="file" accept="image/*" aria-label="Upload image file" onChange={handleImageSelected} />
      {linkPopover ? (
        <form ref={linkPopoverRef} className="link-editor-popover" aria-label="Edit link" onSubmit={submitLinkEditor}>
          <input
            ref={linkInputRef}
            className="link-editor-input"
            type="text"
            inputMode="url"
            value={linkPopover.value}
            placeholder="https://example.com — leave blank to remove"
            aria-label="Link URL"
            aria-invalid={linkPopover.error ? true : undefined}
            aria-describedby={linkPopover.error ? linkErrorId : undefined}
            onChange={(event) => setLinkPopover({ value: event.target.value, error: null })}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                closeLinkEditor()
              }
            }}
          />
          <ActionButton variant="secondary" className="link-editor-apply" type="submit" aria-label="Apply link">
            Apply
          </ActionButton>
          <ActionButton variant="quiet" type="button" onClick={closeLinkEditor}>
            Cancel
          </ActionButton>
          {linkPopover.error ? (
            <p id={linkErrorId} className="link-editor-error" role="alert">
              {linkPopover.error}
            </p>
          ) : null}
        </form>
      ) : null}
    </div>
  )
}

type TableCommand = 'addRowBefore' | 'addRowAfter' | 'addColumnBefore' | 'addColumnAfter' | 'deleteRow' | 'deleteColumn' | 'deleteTable'

const tableControls: { label: string; icon: LucideIcon; command: TableCommand; destructive?: boolean }[] = [
  { label: 'Add row above', icon: BetweenHorizontalStart, command: 'addRowBefore' },
  { label: 'Add row below', icon: BetweenHorizontalEnd, command: 'addRowAfter' },
  { label: 'Add column left', icon: BetweenVerticalStart, command: 'addColumnBefore' },
  { label: 'Add column right', icon: BetweenVerticalEnd, command: 'addColumnAfter' },
  { label: 'Delete row', icon: SquareMinus, command: 'deleteRow', destructive: true },
  { label: 'Delete column', icon: Trash2, command: 'deleteColumn', destructive: true },
  { label: 'Delete table', icon: Grid2x2X, command: 'deleteTable', destructive: true },
]

const tableControlIds = new Set<string>(tableControls.map(({ command }) => command))

/**
 * Row, column and table commands, shown while the cursor is in a table. Delete row and Delete
 * column do nothing when the selection covers every row or column, so they are disabled then.
 */
function TableControls({ editor, unavailable, controlsId, activeControlId, onActivateControl }: {
  editor: Editor
  unavailable: Partial<Record<TableCommand, boolean>>
  controlsId?: string
  activeControlId: string
  onActivateControl: (id: string) => void
}) {
  return (
    <div className="toolbar-group" role="group" aria-label="Table">
      <span className="toolbar-divider" aria-hidden="true" />
      {tableControls.map(({ label, icon, command, destructive }) => (
        <ToolbarButton key={command} controlId={command} activeControlId={activeControlId} onActivateControl={onActivateControl} label={label} icon={icon} destructive={destructive} controlsId={controlsId} disabled={unavailable[command]} command={() => editor.chain().focus()[command]().run()} />
      ))}
    </div>
  )
}

// The toolbar wraps, so any button can end up at either edge.
function alignToolbarHint(button: HTMLButtonElement) {
  const toolbar = button.closest('[role="toolbar"]')?.getBoundingClientRect()
  if (!toolbar) return
  const rect = button.getBoundingClientRect()
  button.dataset.tooltipAlign = rect.left - toolbar.left < 72 ? 'start'
    : toolbar.right - rect.right < 72 ? 'end' : 'center'
}

function ToolbarButton({
  controlId,
  activeControlId,
  onActivateControl,
  label,
  shortcut,
  icon: Icon,
  command,
  active = false,
  disabled = false,
  destructive = false,
  controlsId,
}: {
  controlId: string
  activeControlId: string
  onActivateControl: (id: string) => void
  label: string
  shortcut?: string
  icon: LucideIcon
  command: () => void
  active?: boolean
  disabled?: boolean
  destructive?: boolean
  controlsId?: string
}) {
  function preserveEditorSelection(event: MouseEvent<HTMLButtonElement>) {
    event.preventDefault()
  }

  return (
    <button
      className={destructive ? 'toolbar-button toolbar-button--destructive' : 'toolbar-button'}
      data-toolbar-control={controlId}
      tabIndex={activeControlId === controlId ? 0 : -1}
      type="button"
      aria-label={label}
      data-tooltip={shortcut ? `${label} (${shortcut})` : label}
      disabled={disabled}
      aria-pressed={active}
      aria-controls={controlsId}
      onPointerEnter={event => alignToolbarHint(event.currentTarget)}
      onFocus={event => {
        alignToolbarHint(event.currentTarget)
        onActivateControl(controlId)
      }}
      onMouseDown={preserveEditorSelection}
      onClick={command}
    >
      <Icon size={16} />
    </button>
  )
}
