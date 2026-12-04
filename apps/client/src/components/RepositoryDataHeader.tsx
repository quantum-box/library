import { Link } from '@tanstack/react-router'
import { Badge } from '@tachyon-sdk/native-ui'
import { ChevronRight, Database } from 'lucide-react'
import type { ReactNode } from 'react'
import { useI18n } from '../i18n'
import type { LibraryRepoBackendKind } from '../lib/recordsApi'
import { RepositoryTabs } from './RepositoryTabs'

export function RepositoryDataHeader({
  title, badge, organization, repository, backendKind = 'DATABASE', children,
}: {
  title: string
  badge?: string
  organization?: string
  repository?: string
  backendKind?: LibraryRepoBackendKind
  children?: ReactNode
}) {
  const { t } = useI18n()
  return (
    <>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-background px-3 md:px-4">
        <Database className="size-4 shrink-0 text-primary" aria-hidden="true" />
        <div className="flex min-w-0 items-center gap-1 text-sm">
          {organization && repository ? (
            <>
              <Link
                to="/organizations/$organization"
                params={{ organization }}
                className="max-w-28 truncate text-muted-foreground no-underline hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                {organization}
              </Link>
              <ChevronRight className="size-3.5 shrink-0 text-subtle-foreground" aria-hidden="true" />
              <Link
                to="/$organization/$repository"
                params={{ organization, repository }}
                className="max-w-36 truncate text-muted-foreground no-underline hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                {repository}
              </Link>
              <ChevronRight className="size-3.5 shrink-0 text-subtle-foreground" aria-hidden="true" />
              <h1 className="truncate font-semibold">{t('repository.tab.data')}</h1>
            </>
          ) : (
            <h1 className="truncate font-semibold">{title}</h1>
          )}
        </div>
        <Badge data-testid="selected-database-pill" variant="outline" className="hidden sm:inline-flex">
          {backendKind !== 'DATABASE'
            ? t(`repoBackend.${backendKind}`)
            : organization && repository ? t('databaseHeader.repositoryData') : badge}
        </Badge>
        {children}
      </header>
      {organization && repository && <RepositoryTabs
        organization={organization}
        repository={repository}
        active="data"
        externalRepository={backendKind !== 'DATABASE'}
      />}
    </>
  )
}
