import { useState, type ReactNode } from 'react'
import { Button } from '@tachyon-sdk/native-ui'
import { ArrowRight, ArrowUpRight, FilePlus2, Minus, Pencil, Plus, TriangleAlert, X } from 'lucide-react'
import { useI18n } from '../../i18n'
import type { BranchDetail, BranchRecord, Choice, RecordEdit } from '../../lib/recordBranches'
import type { LibraryProperty } from '../../lib/recordsApi'
import { StoredValue } from '../RecordContextDialog'
import { DataLink } from '../DataLink'
import { fieldLabel } from '../../lib/libraryTable/branchValues'

interface DifferenceProps {
  label: string
  base: ReactNode
  main: ReactNode
  proposed: ReactNode
  isNew: boolean
  conflict: boolean
  showLabels: boolean
  busy: boolean
  choice?: Choice
  onChoose?: (choice: Choice) => void
}

const comparison = 'sm:grid-cols-[6rem_minmax(0,1fr)_minmax(0,1fr)]'
const addition = 'sm:grid-cols-[6rem_minmax(0,1fr)]'

function Difference({ label, base, main, proposed, isNew, conflict, showLabels, busy, choice, onChoose }: DifferenceProps) {
  const { t } = useI18n()
  const cell = 'min-w-0 space-y-1.5 px-3 py-2.5 [overflow-wrap:anywhere]'
  const option = (value: Choice) => conflict && onChoose && (
    <Button size="sm" variant={choice === value ? 'primary' : 'secondary'}
      disabled={busy} aria-pressed={choice === value} onClick={() => onChoose(value)}>
      {value === 'main' ? t('branch.keepMain') : t('branch.keepBranch')}
    </Button>
  )
  return (
    <div className={`grid min-w-0 border-t border-border/70 ${isNew ? addition : comparison}`}>
      <h5 className="flex flex-wrap items-start gap-1 bg-muted/20 px-3 py-2.5 font-medium [overflow-wrap:anywhere]">
        {label}
        {conflict && <span className="text-xs font-medium text-amber-700 dark:text-amber-300">{t('branch.conflict')}</span>}
      </h5>
      {conflict && (
        <div className={`${cell} bg-amber-500/5 text-muted-foreground sm:col-span-2`}>
          <p className="text-xs">{t('branch.base')}</p>{base}
        </div>
      )}
      {conflict && <div className="hidden bg-muted/20 sm:block" />}
      {!isNew && (
        <div className={`${cell} bg-rose-500/[0.055]`}>
          <p className={`text-xs text-rose-700 dark:text-rose-300 ${showLabels ? '' : 'sm:sr-only'}`}>
            {conflict ? t('branch.main') : t('branch.base')}
          </p>
          <div>{conflict ? main : base}</div>
          {option('main')}
        </div>
      )}
      <div className={`${cell} bg-emerald-500/[0.07]`}>
        <p className={`text-xs text-emerald-700 dark:text-emerald-300 ${showLabels ? '' : 'sm:sr-only'}`}>{t('branch.proposed')}</p>
        <div>{proposed}</div>
        {option('branch')}
      </div>
    </div>
  )
}

interface ChangeProps {
  org: string
  onOpenRecord?: () => void
  detail: BranchDetail
  record: BranchRecord
  properties?: LibraryProperty[]
  busy: boolean
  onEdit: () => void
  onSave: (input: RecordEdit) => void
}

export function BranchChanges({ org, onOpenRecord, detail, record, properties, busy, onEdit, onSave }: ChangeProps) {
  const { t } = useI18n()
  const [nameChoice, setNameChoice] = useState<Choice>()
  const [choices, setChoices] = useState<Record<string, Choice>>({})
  const [removing, setRemoving] = useState(false)
  const { repo, dataId, issue } = record
  const canEdit = detail.branch.isAuthor && !['closed', 'merged'].includes(detail.branch.status)
  const fix = canEdit && issue && issue !== 'history_missing' && issue !== 'relation_sync'
    ? t(`branch.fix.${issue}`) : undefined
  const isNew = record.baseVersion === null
  const changed = record.fields.filter((field) => field.changed)
  const conflicts = changed.filter((field) => field.conflict)
  const competing = record.nameConflict || conflicts.length > 0
  const resolved = (!record.nameConflict || Boolean(nameChoice)) && conflicts.every((field) => choices[field.propertyId])
  const canResolve = competing && canEdit && !issue
  const showTitle = record.nameChanged && !isNew
  const mainMoved = !isNew && record.mainVersion && record.mainVersion !== record.baseVersion && !record.mergedVersion
  return (
    <section className="min-w-0 overflow-hidden rounded-lg border border-border text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-muted/30 px-3 py-3">
        <div className="min-w-0 flex-1 basis-32 [overflow-wrap:anywhere]">
          <div className="mb-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span>{record.repoName || repo}</span>
            {isNew ? (
              <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300">
                <FilePlus2 className="size-3" aria-hidden="true" />{t('branch.newRecord')}
              </span>
            ) : (
              <span className="font-mono">{t('recordContext.version', { version: record.baseVersion ?? '' })}</span>
            )}
            {(record.mergedVersion || mainMoved) && (
              <>
                <ArrowRight className="size-3" aria-hidden="true" />
                <span>{record.mergedVersion ? t('branch.status.merged') : t('branch.main')}</span>
                <span className="font-mono">{t('recordContext.version', { version: record.mergedVersion ?? record.mainVersion ?? '' })}</span>
              </>
            )}
          </div>
          <h4 className="font-semibold">
            {record.mergedVersion && !issue ? (
              <DataLink databaseId={`${org}/${repo}`} recordId={dataId}
                className="rounded hover:underline focus-visible:outline-ring"
                onClick={onOpenRecord} aria-label={t('libraryTable.openNamed', { name: record.name })}>
                {record.name || t('common.untitled')}
                <ArrowUpRight className="ml-1 inline size-3.5 text-muted-foreground" aria-hidden="true" />
              </DataLink>
            ) : record.name || t('common.untitled')}
          </h4>
        </div>
        {canEdit && !removing && (
          <div className="flex shrink-0 gap-1">
            {(!issue || issue === 'relation_missing') && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={onEdit} aria-label={t('common.editNamed', { name: record.name })}>
                <Pencil className="size-3.5" aria-hidden="true" />{t('common.edit')}
              </Button>
            )}
            <Button size="icon" variant="ghost" className="size-8" disabled={busy} onClick={() => setRemoving(true)}
              aria-label={t('branch.remove', { name: record.name })} title={t('branch.remove', { name: record.name })}>
              <X className="size-4" aria-hidden="true" />
            </Button>
          </div>
        )}
      </div>
      {removing && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border p-3">
          <p className="min-w-32 flex-1">{t('branch.confirmRemove')}</p>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setRemoving(false)}>{t('common.cancel')}</Button>
          <Button size="sm" disabled={busy} onClick={() => onSave({ operation: 'remove', repo, dataId })}>{t('common.remove')}</Button>
        </div>
      )}
      {issue && (
        <p role="alert" className="flex items-start gap-2 border-t border-border px-3 py-2 text-destructive">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>{t(`branch.issue.${issue}`)}{fix && <> {fix}</>}</span>
        </p>
      )}
      {mainMoved && !competing && !issue && <p className="px-3 py-2 text-xs text-muted-foreground">{t('branch.preserve')}</p>}
      {!isNew && !competing && (showTitle || changed.length > 0) && (
        <div className={`hidden border-t border-border text-xs font-medium sm:grid ${comparison}`} aria-hidden="true">
          <div className="bg-muted/20" />
          <div className="flex items-center gap-1 bg-rose-500/10 px-3 py-1.5 text-rose-700 dark:text-rose-300">
            <Minus className="size-3.5" />{t('branch.base')}
          </div>
          <div className="flex items-center gap-1 bg-emerald-500/10 px-3 py-1.5 text-emerald-700 dark:text-emerald-300">
            <Plus className="size-3.5" />{t('branch.proposed')}
          </div>
        </div>
      )}
      {showTitle && (
        <Difference label={t('table.column.title')} base={record.baseName} main={record.mainName} proposed={record.name}
          conflict={record.nameConflict} isNew={false} busy={busy} showLabels={competing}
          choice={nameChoice} onChoose={canResolve ? setNameChoice : undefined} />
      )}
      {changed.map((field) => {
        const property = properties?.find((p) => p.id === field.propertyId)
        const display = (value: unknown) => (
          <StoredValue type={field.typeKey} value={value} property={property} names={detail.relationNames} compact />
        )
        return (
          <Difference key={field.propertyId} label={fieldLabel(field, t('detail.body'))} base={display(field.base)} main={display(field.main)}
            proposed={display(field.proposed)} conflict={field.conflict} isNew={isNew} busy={busy}
            showLabels={competing} choice={choices[field.propertyId]}
            onChoose={canResolve ? (choice) => setChoices({ ...choices, [field.propertyId]: choice }) : undefined} />
        )
      })}
      {!showTitle && !isNew && !issue && changed.length === 0 && (
        <p className="border-t border-border px-3 py-3 text-muted-foreground">{t('branch.unchanged')}</p>
      )}
      {canResolve && record.mainVersion && (
        <div className="flex justify-end border-t border-border p-3">
          <Button size="sm" disabled={!resolved || busy} onClick={() => onSave({
            operation: 'resolve', dataId, repo, choices, nameChoice, expectedMainVersion: record.mainVersion!,
          })}>
            {t('branch.resolve')}
          </Button>
        </div>
      )}
    </section>
  )
}
