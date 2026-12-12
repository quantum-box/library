import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { Badge, Button } from '@tachyon-sdk/native-ui'
import { ArrowLeft, Database } from 'lucide-react'
import { useI18n } from '../i18n'
import type { LibraryDataItem } from '../lib/recordsApi'
import { DataHierarchyBreadcrumb } from './DataHierarchyBreadcrumb'

export function DataEditorHeader({
  organization,
  repository,
  item,
  dataPath,
  ancestors,
  onBack,
  onOpenData,
  sideActions,
  children,
}: {
  organization: ReactNode
  repository: ReactNode
  item: Pick<LibraryDataItem, 'id' | 'name'>
  dataPath: string
  ancestors: readonly Pick<LibraryDataItem, 'id' | 'name'>[]
  onBack: () => void
  onOpenData?: (id: string) => void | Promise<void>
  sideActions?: ReactNode
  children?: ReactNode
}) {
  const { t } = useI18n()
  const locationRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const location = locationRef.current
    if (location && ancestors.length) location.scrollLeft = location.scrollWidth
  }, [ancestors, item.name])

  if (sideActions) {
    return (
      <header className="flex h-12 min-w-0 shrink-0 items-center gap-2 border-b border-border px-3">
        {sideActions}
        {children}
      </header>
    )
  }

  return (
    <header className="flex h-12 min-w-0 shrink-0 items-center gap-2 border-b border-border px-3 md:px-4">
      <Button
        data-testid="data-editor-back"
        variant="ghost"
        size="icon"
        className="size-7 shrink-0"
        onClick={onBack}
        aria-label={t('detail.backToData')}
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
      </Button>
      <Database className="size-4 shrink-0 text-primary" aria-hidden="true" />
      <div ref={locationRef} className="min-w-0 overflow-x-auto overscroll-x-contain [scrollbar-width:none]">
        <div className="flex w-max items-center gap-1 whitespace-nowrap py-1 text-sm">
          <span className="max-w-28 truncate text-muted-foreground [&_a]:no-underline [&_a:hover]:text-foreground">
            {organization}
          </span>
          <span className="text-subtle-foreground" aria-hidden="true">/</span>
          <span className="max-w-36 truncate text-muted-foreground [&_a]:no-underline [&_a:hover]:text-foreground">
            {repository}
          </span>
          <span className="text-subtle-foreground" aria-hidden="true">/</span>
          {ancestors.length ? (
            <DataHierarchyBreadcrumb
              ancestors={ancestors}
              currentTitle={item.name}
              dataPath={dataPath}
              onOpenPage={onOpenData}
            />
          ) : (
            <span className="max-w-[30vw] truncate px-1.5 py-1 text-xs font-medium sm:max-w-56" title={item.name || t('common.untitled')}>
              {item.name || t('common.untitled')}
            </span>
          )}
        </div>
      </div>
      <Badge variant="outline" className="hidden shrink-0 sm:inline-flex">
        {t('repository.tab.data')}
      </Badge>
      {children}
    </header>
  )
}
