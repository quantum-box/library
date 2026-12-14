import { DayPicker } from 'react-day-picker'
import { de, enUS, es, fr, it, ja, ko, ptBR, ru, zhCN, zhTW } from 'react-day-picker/locale'
import { useI18n } from '../../i18n'

const calendarLocales = {
  en: enUS, ja, 'zh-Hans': zhCN, 'zh-Hant': zhTW, ko, es, fr, de, 'pt-BR': ptBR, it, ru,
}
const navButton = 'flex size-7 items-center justify-center rounded-md hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring'

export default function CellCalendar({
  month, selected, onMonthChange, onSelect,
}: {
  month: Date
  selected?: Date
  onMonthChange: (date: Date) => void
  onSelect: (date: Date) => void
}) {
  const { locale, formatDate } = useI18n()
  return (
    <DayPicker
      mode="single" required showOutsideDays fixedWeeks
      locale={calendarLocales[locale]}
      month={month} onMonthChange={onMonthChange}
      selected={selected} onSelect={onSelect}
      formatters={{ formatCaption: (date) => formatDate(date, { year: 'numeric', month: 'long' }) ?? '' }}
      classNames={{
        root: 'relative mt-1 text-sm',
        nav: 'absolute inset-x-0 top-0 flex h-9 items-center justify-between',
        button_previous: navButton,
        button_next: navButton,
        chevron: 'size-4 fill-current',
        month_caption: 'flex h-9 items-center justify-center font-medium',
        month_grid: 'w-full table-fixed text-center',
        weekday: 'h-7 text-xs font-normal text-muted-foreground',
        day: 'p-0.5',
        day_button: 'size-8 rounded-md tabular-nums hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring',
        today: '[&>button]:ring-1 [&>button]:ring-inset [&>button]:ring-ring',
        outside: 'text-subtle-foreground',
        selected: '[&>button]:bg-primary [&>button]:text-primary-foreground [&>button:hover]:bg-primary',
      }}
    />
  )
}
