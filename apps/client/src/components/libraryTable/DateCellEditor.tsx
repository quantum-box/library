import { lazy, Suspense, useState } from 'react'
import { Button, Input } from '@tachyon-sdk/native-ui'
import { useI18n } from '../../i18n'
import { dateTimeLocalInputValue, dateTimeLocalToIso, localCalendarDate } from '../../lib/propertyDateFormat'
import { CellPopover, type CellPopoverProps } from './CellPopover'

// Load the calendar and locale data only when a date is edited.
const CellCalendar = lazy(() => import('./CellCalendar'))
const dayKey = (date: Date) => dateTimeLocalInputValue(date.toISOString()).slice(0, 10)

export function DateCellEditor({
  value, includeTime, testId, onCommit, ...popover
}: CellPopoverProps & {
  value: string
  includeTime: boolean
  testId: string
  onCommit: (raw: string) => void
}) {
  const { t } = useI18n()
  const [initialDay, initialTime = '00:00'] = value.split('T')
  const [draftDay, setDay] = useState<string>()
  const [draftTime, setTime] = useState<string>()
  const day = draftDay ?? initialDay
  const time = draftTime ?? initialTime
  const selected = localCalendarDate(day)
  const [month, setMonth] = useState(() => selected ?? new Date())
  const next = includeTime && day ? `${day}T${time}` : day
  const invalid = Boolean(day && (!selected || !selected.getFullYear() || (includeTime && !dateTimeLocalToIso(next))))

  function apply() {
    if (invalid || (day === initialDay && time === initialTime)) popover.onCancel()
    else onCommit(next)
  }

  function pick(date: Date) {
    const key = dayKey(date)
    if (!includeTime) {
      if (key === initialDay) popover.onCancel()
      else onCommit(key)
      return
    }
    setDay(key)
    setMonth(date)
  }

  return (
    <CellPopover {...popover} onDismiss={apply} className="w-[17.5rem] p-2">
      <div className="flex gap-1.5" onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
          event.preventDefault()
          if (!invalid) apply()
        }
      }}>
        <Input data-testid={testId} aria-label={popover.label} value={day}
          className="h-8 min-w-0 flex-1 px-2 tabular-nums"
          placeholder={dayKey(new Date())} aria-invalid={invalid}
          onChange={(event) => {
            const raw = event.target.value
            setDay(raw)
            const date = localCalendarDate(raw)
            if (date && date.getFullYear()) setMonth(date)
          }} />
        {includeTime && (
          <Input className="h-8 w-[4.5rem] px-2 text-center tabular-nums" aria-label={t('libraryTable.time')}
            value={time} aria-invalid={invalid} onChange={(event) => setTime(event.target.value)} />
        )}
      </div>
      {invalid && <p role="alert" className="mt-1 text-xs text-destructive">{t('libraryTable.invalidDate')}</p>}
      <Suspense fallback={<div className="grid h-72 place-items-center text-xs text-muted-foreground" role="status">{t('common.loading')}</div>}>
        <CellCalendar month={month} onMonthChange={setMonth} selected={selected} onSelect={pick} />
      </Suspense>
      <div className="mt-1 flex items-center justify-between border-t border-border pt-1.5">
        <Button type="button" size="sm" variant="ghost" className="text-xs text-muted-foreground"
          disabled={!value && !day} onClick={() => value ? onCommit('') : popover.onCancel()}>
          {t('libraryTable.clearValue')}
        </Button>
        <div className="flex gap-1">
          <Button type="button" variant="ghost" size="sm" onClick={() => pick(new Date())}>{t('timeline.today')}</Button>
          {(includeTime || day !== value) && (
            <Button type="button" size="sm" variant="primary" disabled={invalid} onClick={apply}>{t('common.done')}</Button>
          )}
        </div>
      </div>
    </CellPopover>
  )
}
