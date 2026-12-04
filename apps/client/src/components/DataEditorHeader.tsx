import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { Database } from 'lucide-react'
import { useI18n } from '../i18n'
import type { LibraryDataItem } from '../lib/recordsApi'
import { DataHierarchyBreadcrumb } from './DataHierarchyBreadcrumb'
import { EditorPageHeader, EditorPageLocation } from './EditorPageLayout'

export function DataEditorHeader({
  organization,
  repository,
  item,
  dataPath,
  ancestors,
  onBack,
  onOpenData,
  children,
}: {
  organization: ReactNode
  repository: ReactNode
  item: Pick<LibraryDataItem, 'id' | 'name'>
  dataPath: string
  ancestors: readonly Pick<LibraryDataItem, 'id' | 'name'>[]
  onBack: () => void
  onOpenData?: (id: string) => void | Promise<void>
  children?: ReactNode
}) {
  const { t } = useI18n()
  const locationRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const location = locationRef.current
    if (location && ancestors.length) location.scrollLeft = location.scrollWidth
  }, [ancestors, item.name])

  return (
    <EditorPageHeader
      organization={organization}
      repository={repository}
      icon={Database}
      locationRef={locationRef}
      location={ancestors.length ? (
        <DataHierarchyBreadcrumb ancestors={ancestors} currentTitle={item.name} dataPath={dataPath} onOpenPage={onOpenData} />
      ) : <EditorPageLocation title={item.name || t('common.untitled')} />}
      badge={t('repository.tab.data')}
      back={{ label: t('detail.backToData'), onClick: onBack, testId: 'data-editor-back' }}
    >
      {children}
    </EditorPageHeader>
  )
}
