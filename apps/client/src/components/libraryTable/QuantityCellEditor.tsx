import { useState } from 'react'
import { Button, Input } from '@tachyon-sdk/native-ui'
import { TableSelect } from './TableSelect'
import { Check } from 'lucide-react'
import { useI18n } from '../../i18n'
import { parseEditablePropertyValue } from '../../lib/libraryTable/libraryPropertyInput'
import type { LibraryProperty } from '../../lib/recordsApi'
import { CellPopover, type CellPopoverProps } from './CellPopover'

function quantityUnits(property: LibraryProperty) {
  try {
    const meta = JSON.parse(property.meta?.json ?? '{}')
    if (Array.isArray(meta.allowed_units) && meta.allowed_units.length) {
      return meta.allowed_units as string[]
    }
  } catch { /* Legacy properties have no unit configuration. */ }
  return ['g', 'kg']
}

export function QuantityCellEditor({
  property, value, onCommit, ...popover
}: CellPopoverProps & {
  property: LibraryProperty
  value: string
  onCommit: (raw: string) => void
}) {
  const { t } = useI18n()
  const units = quantityUnits(property)
  const [number, initialUnit] = value.trim().split(/\s+/)
  const [draftAmount, setAmount] = useState<string>()
  const [draftUnit, setUnit] = useState<string>()
  const amount = draftAmount ?? number
  const unit = draftUnit ?? initialUnit ?? units[0]
  const next = amount.trim() ? `${amount.trim()} ${unit}` : ''
  const invalid = !parseEditablePropertyValue(property, next)
  function apply() {
    if (next === value || invalid) popover.onCancel()
    else onCommit(next)
  }

  return (
    <CellPopover {...popover} onDismiss={apply} className="w-64 p-2">
      <div className="flex items-center gap-1.5">
        <Input aria-label={t('propertyType.decimal')} inputMode="decimal"
          className="h-8 min-w-0 flex-1 tabular-nums" value={amount} aria-invalid={invalid}
          onChange={(event) => setAmount(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229 && !invalid) {
              event.preventDefault()
              apply()
            }
          }} />
        <TableSelect label={t('numeric.unit')} value={unit} onChange={setUnit}
          className="w-auto min-w-16" options={units.map((id) => ({ value: id, label: id }))} />
        <Button type="button" variant="primary" size="icon" aria-label={t('common.save')} disabled={invalid} onClick={apply}>
          <Check aria-hidden />
        </Button>
      </div>
      {invalid && <p role="alert" className="mt-1 text-xs text-destructive">{t('libraryTable.invalidNumber')}</p>}
    </CellPopover>
  )
}
