import {
  Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from '@tachyon-sdk/native-ui'
import { Check, ChevronDown, File, FileText, FolderOpen, History } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useI18n } from '../../i18n'
import {
  recentLocalWorkspaces, type LocalFolder, type LocalHistory, type LocalSelection,
} from '../../lib/desktop/localWorkspace'

interface Props {
  folder: LocalFolder | null
  current?: LocalSelection
  busy: boolean
  onReopen: (id: string) => void
  onFile: (target: LocalSelection) => void
  onClear: () => void
}

function LocationName({ path }: { path: string }) {
  const parts = path.split(/[\\/]/)
  const name = parts.pop() || path
  const parent = path.slice(0, -(name.length + 1))
  return (
    <span className="min-w-0 flex-1" title={path}>
      <span className="block truncate">{name}</span>
      {parent && <span className="block truncate text-xs text-muted-foreground" dir="ltr">{parent}</span>}
    </span>
  )
}

// Read on each open so this tab also sees changes made in other tabs.
function RecentItems({ folder, current, onReopen, onFile, onClear }: Props) {
  const { t } = useI18n()
  const [history, setHistory] = useState<LocalHistory>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    recentLocalWorkspaces()
      .then((result) => { if (active) setHistory(result) })
      .catch(() => { if (active) setFailed(true) })
    return () => { active = false }
  }, [])

  if (!history) {
    return <DropdownMenuItem disabled>{t(failed ? 'local.unavailable' : 'common.loading')}</DropdownMenuItem>
  }
  const here = history.places.find((place) => place.kind === 'folder' && place.path === folder?.path)
  return (
    <>
      {!history.saved && <p role="alert" className="px-2 py-1 text-xs text-destructive">{t('local.historyError')}</p>}
      {!!here?.files.length && (
        <>
          <DropdownMenuLabel>{t('local.recentFiles')}</DropdownMenuLabel>
          {here.files.map((file) => {
            const selected = current?.root === file.root && current.path === file.path
            const Icon = file.root === 'notes' ? FileText : File
            return (
              <DropdownMenuItem key={file.root + '/' + file.path} disabled={selected} onSelect={() => onFile(file)}>
                <Icon aria-hidden="true" />
                <LocationName path={file.path} />
                {file.root === 'notes' && <span className="text-xs text-muted-foreground">{t('local.notes')}</span>}
                {selected && <Check aria-hidden="true" />}
              </DropdownMenuItem>
            )
          })}
          <DropdownMenuSeparator />
        </>
      )}
      {history.places.length ? (
        <>
          <DropdownMenuLabel>{t('local.recentLocations')}</DropdownMenuLabel>
          {history.places.map((place) => (
            <DropdownMenuItem key={place.id} disabled={place === here} onSelect={() => onReopen(place.id)}>
              {place.kind === 'folder' ? <FolderOpen aria-hidden="true" /> : <FileText aria-hidden="true" />}
              <LocationName path={place.path} />
              {place === here && <Check aria-hidden="true" />}
            </DropdownMenuItem>
          ))}
        </>
      ) : <DropdownMenuItem disabled>{t('local.noRecent')}</DropdownMenuItem>}
      {(history.places.length > 0 || !history.saved) && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onClear}>{t('local.clearRecent')}</DropdownMenuItem>
        </>
      )}
    </>
  )
}

export function LocalRecents(props: Props) {
  const { t } = useI18n()
  const label = t('local.recent')
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" disabled={props.busy} aria-label={label} title={props.folder?.path ?? label}
          className="min-w-0 shrink px-2 text-muted-foreground">
          <History className="shrink-0" aria-hidden="true" />
          <span className="truncate">{props.folder?.name ?? label}</span>
          <ChevronDown className="shrink-0" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-[min(70vh,var(--radix-dropdown-menu-content-available-height))] w-80 overflow-y-auto overscroll-contain">
        <RecentItems {...props} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
