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
  const inputRef = useRef<HTMLInputElement>(null)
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
    if (!editing || disabled) return
    settledRef.current = false
    inputRef.current?.focus()
    inputRef.current?.select()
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
        className="-mx-1 px-1 text-3xl font-semibold tracking-tight md:text-4xl"
      >
        {value}
      </h1>
    )
  }

  if (editing) {
    return (
      <input
        ref={inputRef}
        aria-label={t('createRecord.nameLabel')}
        data-testid="data-editor-title-input"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          // Enter also confirms an IME conversion; that one is not the
          // reader finishing the title.
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter') {
            event.preventDefault()
            commit()
            onContinue?.()
          }
          if (event.key === 'Escape') {
            settledRef.current = true
            setDraft(value)
            setEditing(false)
          }
        }}
        className="w-full border-0 bg-transparent p-0 text-3xl font-semibold tracking-tight text-foreground outline-none ring-0 md:text-4xl"
      />
    )
  }

  return (
    <h1
      data-testid="data-editor-title"
      className="-mx-1 cursor-text rounded px-1 text-3xl font-semibold tracking-tight hover:bg-muted/60 md:text-4xl"
      onClick={() => {
        setDraft(value)
        setEditing(true)
      }}
      title={t('dataEditor.clickToRename')}
    >
      {value}
    </h1>
  )
}
