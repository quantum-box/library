import { useI18n } from '../../i18n'
import type { DatePropertyOptions } from '../../lib/propertyDateFormat'
import { TableSelect } from './TableSelect'

export function DatePropertyOptionsFields({
  options,
  disabled = false,
  modeDisabled = false,
  onChange,
}: {
  options: DatePropertyOptions
  disabled?: boolean
  modeDisabled?: boolean
  onChange: (options: DatePropertyOptions) => void
}) {
  const { t } = useI18n()

  return (
    <div className="space-y-2" data-testid="date-property-options">
      <label className="block space-y-1">
        <span className="block text-xs font-medium text-foreground">
          {t('repoSettings.dateMode')}
        </span>
        <TableSelect
          testId="date-property-mode"
          label={t('repoSettings.dateMode')}
          value={options.includeTime ? 'date_time' : 'date_only'}
          disabled={disabled || modeDisabled}
          className="text-xs"
          onChange={(mode) => onChange({ ...options, includeTime: mode === 'date_time' })}
          options={[
            { value: 'date_only', label: t('repoSettings.dateOnly') },
            { value: 'date_time', label: t('repoSettings.dateTime') },
          ]}
        />
      </label>
      {modeDisabled ? (
        <p className="text-2xs text-muted-foreground">
          {t('repoSettings.dateModeCreateOnly')}
        </p>
      ) : null}

      <label className="block space-y-1">
        <span className="block text-xs font-medium text-foreground">
          {t('repoSettings.dateFormat')}
        </span>
        <TableSelect<DatePropertyOptions['dateFormat']>
          testId="date-property-format"
          label={t('repoSettings.dateFormat')}
          value={options.dateFormat}
          disabled={disabled}
          className="text-xs"
          onChange={(dateFormat) => onChange({ ...options, dateFormat })}
          options={[
            { value: 'locale', label: t('repoSettings.dateFormatLocale') },
            { value: 'month_day_year', label: 'MM/DD/YYYY' },
            { value: 'day_month_year', label: 'DD/MM/YYYY' },
            { value: 'year_month_day', label: 'YYYY-MM-DD' },
          ]}
        />
      </label>

      {options.includeTime ? (
        <label className="block space-y-1">
          <span className="block text-xs font-medium text-foreground">
            {t('repoSettings.timeFormat')}
          </span>
          <TableSelect<DatePropertyOptions['timeFormat']>
            testId="date-property-time-format"
            label={t('repoSettings.timeFormat')}
            value={options.timeFormat}
            disabled={disabled}
            className="text-xs"
            onChange={(timeFormat) => onChange({ ...options, timeFormat })}
            options={[
              { value: 'twelve_hour', label: t('repoSettings.timeFormat12Hour') },
              { value: 'twenty_four_hour', label: t('repoSettings.timeFormat24Hour') },
            ]}
          />
        </label>
      ) : null}
    </div>
  )
}
