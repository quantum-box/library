import { useState } from 'react'
import { X } from 'lucide-react'
import { maintenanceIssueKinds, type MaintenanceIssue, type MaintenanceIssueKind } from '../lib/workflows/workflowMaintenance'
import { useI18n, type MessageKey } from '../i18n'

const kindLabel: Record<MaintenanceIssueKind, MessageKey> = {
  replacedStatusMissing: 'workflow.maintenance.issue.replacedStatusMissing',
  replacedWithoutSuccessor: 'workflow.maintenance.issue.replacedWithoutSuccessor',
  replaceCycle: 'workflow.maintenance.issue.replaceCycle',
  brokenReference: 'workflow.maintenance.issue.brokenReference',
  isolated: 'workflow.maintenance.issue.isolated',
  staleDraft: 'workflow.maintenance.issue.staleDraft',
}
const kindHint: Record<MaintenanceIssueKind, MessageKey> = {
  replacedStatusMissing: 'workflow.maintenance.hint.replacedStatusMissing',
  replacedWithoutSuccessor: 'workflow.maintenance.hint.replacedWithoutSuccessor',
  replaceCycle: 'workflow.maintenance.hint.replaceCycle',
  brokenReference: 'workflow.maintenance.hint.brokenReference',
  isolated: 'workflow.maintenance.hint.isolated',
  staleDraft: 'workflow.maintenance.hint.staleDraft',
}

const PAGE = 20

/** Everything the checks found, grouped by kind, each row a way to the record. */
export function WorkflowMaintenancePanel({
  issues, nameOf, complete, busy, canFix, onFocus, onFix, onClose,
}: {
  issues: MaintenanceIssue[]
  nameOf: (recordId: string) => string
  complete: boolean
  busy: boolean
  canFix: boolean
  onFocus: (recordId: string) => void
  onFix: (issue: MaintenanceIssue) => void
  onClose: () => void
}) {
  const { t } = useI18n()
  const [expanded, setExpanded] = useState<Partial<Record<MaintenanceIssueKind, boolean>>>({})
  const groups = maintenanceIssueKinds
    .map((kind) => ({ kind, issues: issues.filter((issue) => issue.kind === kind) }))
    .filter((group) => group.issues.length > 0)

  return <aside data-testid="workflow-maintenance-panel"
    className="absolute inset-x-2 bottom-2 top-2 z-30 flex min-h-0 flex-col rounded-md border border-border bg-panel p-2.5 shadow-soft md:static md:inset-auto md:z-auto md:w-80 md:shrink-0 md:rounded-none md:border-y-0 md:border-r-0 md:shadow-none">
    <div className="mb-2 flex items-center justify-between gap-2 px-0.5">
      <div className="text-xs font-medium uppercase tracking-wider text-subtle">
        {t('workflow.maintenance.title', { count: issues.length })}
      </div>
      <button type="button" className="flex h-7 w-7 items-center justify-center rounded bg-surface-hover text-muted hover:text-foreground"
        aria-label={t('workflow.maintenance.close')} onClick={onClose}>
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
    {!complete && <p className="mb-2 px-0.5 text-[11px] leading-snug text-subtle">{t('workflow.maintenance.partial')}</p>}
    <div className="min-h-0 flex-1 overflow-y-auto pr-1">
      {groups.length === 0 && <div className="rounded-md border border-dashed border-border bg-surface p-3 text-xs text-subtle">
        {t('workflow.maintenance.clean')}
      </div>}
      {groups.map((group) => {
        const shown = expanded[group.kind] ? group.issues : group.issues.slice(0, PAGE)
        return <section key={group.kind} className="mb-3" data-testid={`workflow-maintenance-${group.kind}`}>
          <h3 className="px-0.5 text-xs font-semibold text-foreground">
            {t(kindLabel[group.kind])} <span className="tabular-nums text-subtle">{group.issues.length}</span>
          </h3>
          <p className="mb-1 px-0.5 text-[11px] leading-snug text-subtle">{t(kindHint[group.kind])}</p>
          <ul className="flex flex-col gap-1">
            {shown.map((issue) => <li key={`${issue.kind}:${issue.recordId}:${issue.relatedIds.join(',')}`}
              className="rounded border border-border bg-surface px-2 py-1.5 text-xs">
              <button type="button" className="block w-full truncate text-left font-medium text-foreground hover:underline"
                title={nameOf(issue.recordId)} onClick={() => onFocus(issue.recordId)}>
                {nameOf(issue.recordId)}
              </button>
              {issue.relatedIds.length > 0 && <div className="mt-0.5 flex flex-wrap gap-x-2 text-[10px] text-subtle">
                <span>{t(group.kind === 'brokenReference' ? 'workflow.maintenance.missing' : 'workflow.maintenance.involves')}</span>
                {issue.relatedIds.map((id) => group.kind === 'brokenReference'
                  ? <span key={id} className="truncate">{id}</span>
                  : <button key={id} type="button" className="truncate hover:underline" onClick={() => onFocus(id)}>{nameOf(id)}</button>)}
              </div>}
              {issue.kind === 'replacedStatusMissing' && canFix && <button type="button" disabled={busy}
                data-testid="workflow-maintenance-fix"
                className="mt-1 rounded bg-surface-hover px-2 py-0.5 text-[10px] font-medium text-muted hover:text-foreground disabled:opacity-40"
                onClick={() => onFix(issue)}>
                {t('workflow.maintenance.markReplaced')}
              </button>}
            </li>)}
          </ul>
          {group.issues.length > PAGE && <button type="button" className="mt-1 px-0.5 text-[11px] text-muted hover:text-foreground"
            onClick={() => setExpanded((current) => ({ ...current, [group.kind]: !current[group.kind] }))}>
            {expanded[group.kind] ? t('workflow.maintenance.showLess') : t('workflow.maintenance.showAll', { count: group.issues.length })}
          </button>}
        </section>
      })}
    </div>
  </aside>
}
