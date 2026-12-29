import {
  Button,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@tachyon-sdk/native-ui'
import { Building2, Check, ChevronsUpDown, Layers, Loader2, Plus, UserRound } from 'lucide-react'
import { useState } from 'react'
import type { WorkspaceOrganization } from '../contexts/DatabasesContext'
import { useI18n } from '../i18n'
import { useOrganizationName } from '../lib/ui/useOrganizationName'

interface OrganizationPickerProps {
  organizations: WorkspaceOrganization[]
  /** `null` is every organization. */
  selectedOrganizationId: string | null
  loading: boolean
  creatingPersonalSpace: boolean
  personalSpaceError: string | null
  onSelect: (organizationId: string | null) => void
  onCreatePersonalSpace: () => void
  onAddOrganization: () => void
}

/** The one place that chooses, or adds to, the organizations on screen. */
export function OrganizationPicker({
  organizations,
  selectedOrganizationId,
  loading,
  creatingPersonalSpace,
  personalSpaceError,
  onSelect,
  onCreatePersonalSpace,
  onAddOrganization,
}: OrganizationPickerProps) {
  const { t } = useI18n()
  const nameOf = useOrganizationName()
  const [open, setOpen] = useState(false)
  const personalSpace = organizations.find((organization) => organization.isPersonalSpace)
  const selected = organizations.find((organization) => organization.id === selectedOrganizationId)
  const ordered = personalSpace
    ? [personalSpace, ...organizations.filter((organization) => organization !== personalSpace)]
    : organizations
  const choose = (action: () => void) => () => {
    setOpen(false)
    action()
  }
  const mark = (current: boolean) => current
    ? <Check className="ml-auto !text-primary" aria-hidden="true" />
    : null
  const SelectedIcon = !selected ? Layers : selected.isPersonalSpace ? UserRound : Building2

  const error = personalSpaceError && (
    <p role="alert" className="px-2 pt-1 text-2xs text-destructive">
      {t('sidebar.personalSpace.error', { message: personalSpaceError })}
    </p>
  )

  // With nothing to choose between, the ways to get a first one are the control.
  if (organizations.length === 0 && !loading) {
    return (
      <div className="flex flex-col gap-0.5">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="w-full justify-start"
          disabled={creatingPersonalSpace}
          onClick={onCreatePersonalSpace}
        >
          {creatingPersonalSpace
            ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            : <UserRound aria-hidden="true" />}
          {t('sidebar.personalSpace.create')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="w-full justify-start"
          onClick={onAddOrganization}
        >
          <Plus aria-hidden="true" />
          {t('sidebar.organizations.add')}
        </Button>
        {error}
      </div>
    )
  }

  return (
    <div>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            role="combobox"
            aria-expanded={open}
            aria-busy={creatingPersonalSpace}
            data-testid="organization-picker"
            disabled={creatingPersonalSpace || organizations.length === 0}
            className="flex h-9 w-full items-center gap-2 rounded-md border border-input bg-surface px-2 text-left text-sm text-foreground hover:bg-muted/50 focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/25 disabled:cursor-default disabled:opacity-50 md:h-7"
          >
            {creatingPersonalSpace
              ? <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden="true" />
              : <SelectedIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
            <span className="min-w-0 flex-1 truncate">
              {organizations.length === 0
                ? t('common.loading')
                : selected ? nameOf(selected) : t('sidebar.organizations.all')}
            </span>
            <ChevronsUpDown className="size-3.5 shrink-0 text-subtle-foreground" aria-hidden="true" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-64 p-0">
          <Command>
            <CommandInput placeholder={t('sidebar.organizations.searchPlaceholder')} className="h-9" />
            <CommandList>
              <CommandEmpty>{t('organizations.empty')}</CommandEmpty>
              <CommandGroup>
                {ordered.map((organization) => {
                  const Icon = organization.isPersonalSpace ? UserRound : Building2
                  return (
                    <CommandItem
                      key={organization.id}
                      value={organization.id}
                      keywords={[nameOf(organization), organization.label, organization.platformTenantId]}
                      onSelect={choose(() => onSelect(organization.id))}
                    >
                      <Icon aria-hidden="true" />
                      <span className="truncate" title={nameOf(organization)}>{nameOf(organization)}</span>
                      {mark(organization.id === selected?.id)}
                    </CommandItem>
                  )
                })}
                <CommandItem
                  value="all"
                  keywords={[t('sidebar.organizations.all')]}
                  onSelect={choose(() => onSelect(null))}
                >
                  <Layers aria-hidden="true" />
                  <span className="truncate">{t('sidebar.organizations.all')}</span>
                  {mark(!selected)}
                </CommandItem>
              </CommandGroup>
              <CommandSeparator />
              <CommandGroup>
                {!personalSpace && (
                  <CommandItem
                    value="create-personal-space"
                    keywords={[t('sidebar.personalSpace.create')]}
                    onSelect={choose(onCreatePersonalSpace)}
                  >
                    <UserRound aria-hidden="true" />
                    {t('sidebar.personalSpace.create')}
                  </CommandItem>
                )}
                <CommandItem
                  value="add-organization"
                  keywords={[t('sidebar.organizations.add')]}
                  onSelect={choose(onAddOrganization)}
                >
                  <Plus aria-hidden="true" />
                  {t('sidebar.organizations.add')}
                </CommandItem>
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {error}
    </div>
  )
}
