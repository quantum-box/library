import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@tachyon-sdk/native-ui'

/** Radix reserves an empty string for the placeholder. Prefix every value
 * so that "All" and "No template" are selectable without reserving an id. */
export function TableSelect<T extends string>({
  label, value, options, onChange, disabled, id, testId, className,
}: {
  label: string
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
  disabled?: boolean
  id?: string
  testId?: string
  className?: string
}) {
  return (
    <Select disabled={disabled} value={`:${value}`} onValueChange={(key) => onChange(key.slice(1) as T)}>
      <SelectTrigger id={id} data-testid={testId} aria-label={label}
        className={`h-8 min-w-0 text-left ${className ?? ''}`}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent collisionPadding={8} className="max-h-[min(20rem,var(--radix-select-content-available-height))] min-w-20 max-w-[calc(100vw-1rem)]">
        {options.map((option) => (
          <SelectItem key={option.value} value={`:${option.value}`}
            className="h-auto min-h-10 cursor-pointer wrap-anywhere py-1.5 md:min-h-8">
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
