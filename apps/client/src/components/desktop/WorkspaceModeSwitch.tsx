import { Cloud, FolderOpen } from 'lucide-react'
import { useI18n } from '../../i18n'
import { supportsLocalWorkspace } from '../../lib/desktop/localWorkspace'
import { saveWorkspaceMode, type WorkspaceMode } from '../../lib/desktop/workspaceMode'

const modes = [
  { id: 'cloud', href: '/home', icon: Cloud, labelKey: 'local.switch.cloud' },
  { id: 'local', href: '/local', icon: FolderOpen, labelKey: 'local.switch.local' },
] as const

// The local workspace is a separate document entry (see desktop.tsx), so both
// sides are plain links that reload into the other shell.
export function WorkspaceModeSwitch({ current, className = '', beforeSwitch }: {
  current: WorkspaceMode
  className?: string
  beforeSwitch?: (proceed: () => void) => void
}) {
  const { t } = useI18n()
  if (!supportsLocalWorkspace()) return null

  return (
    <nav
      aria-label={t('local.switch')}
      data-testid="workspace-mode-switch"
      className={`grid grid-cols-2 gap-0.5 rounded-md border border-border bg-muted p-0.5 text-xs ${className}`}
    >
      {modes.map(({ id, href, icon: Icon, labelKey }) => (
        <a
          key={id}
          href={href}
          onClick={(event) => {
            if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey) return
            if (!beforeSwitch) return saveWorkspaceMode(id)
            event.preventDefault()
            if (id !== current) {
              beforeSwitch(() => {
                saveWorkspaceMode(id)
                window.location.assign(href)
              })
            }
          }}
          data-testid={`workspace-mode-${id}`}
          aria-current={current === id ? 'page' : undefined}
          className="flex h-6 min-w-0 items-center justify-center gap-1.5 rounded px-2 text-muted-foreground hover:text-foreground aria-[current=page]:bg-background aria-[current=page]:font-medium aria-[current=page]:text-foreground aria-[current=page]:shadow-sm"
        >
          <Icon className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{t(labelKey)}</span>
        </a>
      ))}
    </nav>
  )
}
