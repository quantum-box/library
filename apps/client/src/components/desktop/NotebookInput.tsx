import { useLayoutEffect, useRef, useState } from 'react'

interface Props {
  value: string
  code: boolean
  index: number
  locked: boolean
  label: string
  onChange: (text: string) => void
  onDone: () => void
}

export function NotebookInput({ value, code, index, label, locked, onChange, onDone }: Props) {
  const input = useRef<HTMLTextAreaElement>(null)
  // Browser textareas expose LF even when the file uses Windows line endings.
  const [crlf] = useState(() => value.includes('\r\n') && !/(^|[^\r])\n/.test(value))
  const change = (text: string) => onChange(crlf ? text.replace(/\n/g, '\r\n') : text)
  useLayoutEffect(() => {
    const el = input.current!
    el.style.height = 'auto'
    el.style.height = el.scrollHeight + 'px'
  }, [value])
  useLayoutEffect(() => {
    const el = input.current!
    el.focus({ preventScroll: true })
    el.closest('section')?.scrollIntoView?.({ block: 'nearest' })
  }, [index])

  return (
    <textarea ref={input} dir="ltr" value={crlf ? value.replace(/\r\n/g, '\n') : value} readOnly={locked} aria-label={label}
      rows={3} autoCapitalize="off" autoCorrect="off" spellCheck={false}
      className="block max-h-[55vh] min-h-24 w-full resize-none bg-transparent px-4 py-3 font-mono text-[13px] leading-5 text-foreground outline-none [tab-size:4]"
      onChange={(event) => change(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
        const el = event.currentTarget
        if (event.key === 'Escape') {
          event.preventDefault()
          onDone()
        } else if (event.key === 'Enter' && (event.shiftKey || event.metaKey || event.ctrlKey)) {
          const run = code && el.closest('section')?.querySelector<HTMLButtonElement>('[data-jupyter-run]')
          if (run || !code) {
            event.preventDefault()
            if (run) run.click()
            else onDone()
          }
        } else if (code && !locked && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
          // Leave Shift+Tab available to move focus out of the editor.
          const before = el.value.slice(0, el.selectionStart).split('\n').pop() ?? ''
          const indentation = before.match(/^[ \t]*/)?.[0] ?? ''
          const insert = event.key === 'Tab' ? ' '.repeat(4 - before.length % 4)
            : event.key === 'Enter' && (indentation || before.trimEnd().endsWith(':'))
              ? '\n' + indentation + (before.trimEnd().endsWith(':') ? '    ' : '') : null
          if (insert !== null) {
            event.preventDefault()
            el.setRangeText(insert, el.selectionStart, el.selectionEnd, 'end')
            change(el.value)
          }
        }
      }} />
  )
}
