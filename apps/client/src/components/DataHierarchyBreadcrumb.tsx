import { ChevronRight } from 'lucide-react'
import { useI18n } from '../i18n'
import type { LibraryDataItem } from '../lib/recordsApi'

export function DataHierarchyBreadcrumb({
  ancestors,
  currentTitle,
  dataPath,
  onOpenPage,
}: {
  ancestors: readonly Pick<LibraryDataItem, 'id' | 'name'>[]
  currentTitle: string
  dataPath: string
  onOpenPage?: (id: string) => void | Promise<void>
}) {
  const { t } = useI18n()
  if (!ancestors.length) return null

  const current = currentTitle || t('common.untitled')
  return (
    <nav aria-label={t('dataEditor.pageHierarchy')}>
      <ol className="m-0 flex list-none items-center gap-1 p-0 text-xs">
        {ancestors.map(({ id, name }) => {
          const label = name || t('common.untitled')
          return (
            <li key={id} className="flex min-w-0 items-center gap-1">
              <a
                href={`${dataPath}${encodeURIComponent(id)}`}
                title={label}
                className="max-w-36 truncate rounded px-1.5 py-1 text-muted-foreground no-underline hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:max-w-56"
                onClick={(event) => {
                  if (!onOpenPage || event.defaultPrevented || event.button !== 0 ||
                    event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                  event.preventDefault()
                  void onOpenPage(id)
                }}
              >
                {label}
              </a>
              <ChevronRight className="size-3 shrink-0 text-muted-foreground/60" aria-hidden="true" />
            </li>
          )
        })}
        <li aria-current="page" title={current} className="max-w-[30vw] truncate px-1.5 py-1 font-medium text-foreground sm:max-w-56">
          {current}
        </li>
      </ol>
    </nav>
  )
}
