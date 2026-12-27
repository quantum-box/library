import { Link } from '@tanstack/react-router'
import { FolderGit2 } from 'lucide-react'
import type { ReactNode } from 'react'
import { RepositoryTabs, type RepositoryTab } from './RepositoryTabs'

const crumbClassName =
  'truncate no-underline hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50'

/**
 * The top of every repository screen: where you are, the section strip, and
 * only the actions that belong to the open section. Sharing it keeps the strip
 * in one place while moving between sections.
 */
export function RepositoryHeader({
  organization,
  repository,
  active,
  externalRepository,
  children,
}: {
  organization: string
  repository: string
  active: RepositoryTab
  externalRepository?: boolean
  children?: ReactNode
}) {
  return (
    <>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-background px-3 md:px-4">
        <FolderGit2 className="size-4 shrink-0 text-primary" aria-hidden="true" />
        <div className="flex min-w-0 items-center gap-1.5 text-sm">
          <Link
            to="/organizations/$organization"
            params={{ organization }}
            className={`${crumbClassName} text-muted-foreground`}
          >
            {organization}
          </Link>
          <span className="text-subtle-foreground">/</span>
          {active === 'overview' ? (
            <span className="truncate font-semibold">{repository}</span>
          ) : (
            <Link
              to="/$organization/$repository"
              params={{ organization, repository }}
              activeOptions={{ exact: true }}
              className={`${crumbClassName} font-semibold`}
            >
              {repository}
            </Link>
          )}
        </div>
        {children ? <div className="ml-auto flex shrink-0 items-center gap-1.5">{children}</div> : null}
      </header>
      <RepositoryTabs
        organization={organization}
        repository={repository}
        active={active}
        externalRepository={externalRepository}
      />
    </>
  )
}
