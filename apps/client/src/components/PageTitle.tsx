import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n'

export function PageTitle({
  value,
  disabled = false,
  onCommit,
  autoFocus = false,
  onContinue,
}: {
  value: string
  disabled?: boolean
  onCommit: (value: string) => void
  autoFocus?: boolean
  /** Enter moves on to whatever comes after the title. */
  onContinue?: () => void
}) {
  const { t } = useI18n()
  const [editing, setEditing] = useState(autoFocus)
  const [draft, setDraft] = useState(value)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const returnFocus = useRef(false)
  const selectOnFirstFocusRef = useRef(autoFocus)
  const clickedOffsetRef = useRef<number | null>(null)
  /**
   * Set once this edit has been committed or abandoned. Enter moves focus to
   * the body before the input unmounts, and the blur that causes must not
   * save the title a second time.
   */
  const settledRef = useRef(false)

  // Also when it stops being disabled: a record opened for its title can be
  // drawn from memory first, read-only, and the input only exists once the
  // record is confirmed.
  useEffect(() => {
    if (!editing && returnFocus.current) {
      headingRef.current?.focus({ preventScroll: true })
      returnFocus.current = false
    }
    if (!editing || disabled) return
    settledRef.current = false
    inputRef.current?.focus()
    if (selectOnFirstFocusRef.current) {
      inputRef.current?.select()
      selectOnFirstFocusRef.current = false
    } else if (clickedOffsetRef.current !== null) {
      inputRef.current?.setSelectionRange(clickedOffsetRef.current, clickedOffsetRef.current)
      clickedOffsetRef.current = null
    }
  }, [disabled, editing])

  const commit = () => {
    if (settledRef.current) return
    settledRef.current = true
    const next = draft.trim()
    setEditing(false)
    if (next && next !== value) onCommit(next)
    else setDraft(value)
  }

  if (disabled) {
    return (
      <h1
        data-testid="data-editor-title"
        className="-mx-1 whitespace-pre-wrap break-words px-1 text-3xl font-semibold tracking-tight md:text-4xl"
      >
        {value}
      </h1>
    )
  }

  if (editing) {
    return (
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)]">
        {/* The mirror sizes the textarea as text wraps, including after a resize. */}
        <div aria-hidden="true" className="invisible whitespace-pre-wrap break-words text-3xl font-semibold tracking-tight [grid-area:1/1] md:text-4xl">
          {draft}{' '}
        </div>
        <textarea
          ref={inputRef}
          aria-label={t('createRecord.nameLabel')}
          data-testid="data-editor-title-input"
          rows={1}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            // Enter also confirms an IME conversion; that one is not the
            // reader finishing the title.
            if (event.nativeEvent.isComposing || event.keyCode === 229) return
            if (event.key === 'Enter') {
              event.preventDefault()
              commit()
              onContinue?.()
            }
            if (event.key === 'Escape') {
              event.stopPropagation()
              returnFocus.current = true
              settledRef.current = true
              setDraft(value)
              setEditing(false)
            }
          }}
          className="h-full w-full resize-none overflow-hidden border-0 bg-transparent p-0 text-3xl font-semibold tracking-tight text-foreground outline-none ring-0 [grid-area:1/1] md:text-4xl"
        />
      </div>
    )
  }

  return (
    <h1
      ref={headingRef}
      data-testid="data-editor-title"
      tabIndex={0}
      aria-keyshortcuts="Enter Space"
      className="-mx-1 cursor-text whitespace-pre-wrap break-words rounded px-1 text-3xl font-semibold tracking-tight hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:text-4xl"
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        selectOnFirstFocusRef.current = true
        setDraft(value)
        setEditing(true)
      }}
      onClick={(event) => {
        const heading = event.currentTarget
        const doc = heading.ownerDocument
        const position = doc.caretPositionFromPoint?.(event.clientX, event.clientY)
        const range = position ? doc.createRange() : doc.caretRangeFromPoint?.(event.clientX, event.clientY)
        if (position && range) range.setStart(position.offsetNode, position.offset)
        if (range && heading.contains(range.startContainer)) {
          const prefix = doc.createRange()
          prefix.selectNodeContents(heading)
          prefix.setEnd(range.startContainer, range.startOffset)
          clickedOffsetRef.current = prefix.toString().length
        } else {
          clickedOffsetRef.current = value.length
        }
        setDraft(value)
        setEditing(true)
      }}
      title={t('dataEditor.clickToRename')}
    >
      {value}
    </h1>
  )
}
