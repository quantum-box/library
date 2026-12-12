import { useState, type ReactNode } from 'react'
import { Check, CircleAlert, Plus, Trash2 } from 'lucide-react'
import { useI18n } from '../../i18n'
import type { Summary } from '../../lib/scenariosApi'
import { today } from './model'
import { errorMessage } from './requests'

export const input =
  'min-h-8 min-w-0 w-full rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-60'
export const quiet =
  'inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md border border-border bg-background px-3 py-1 text-xs font-medium text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50'
export const primary =
  'inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md bg-foreground px-3 py-1.5 text-xs font-semibold text-background hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-40'
export const link =
  'inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline disabled:opacity-50 dark:text-blue-300'
export const card = 'min-w-0 rounded-xl border border-border bg-background'
export const muted = 'text-xs leading-5 text-muted-foreground'

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
      {label}
      {children}
    </label>
  )
}

export function Group({ title, add, children }: { title: string; add?: () => void; children: ReactNode }) {
  return (
    <section className="space-y-3 border-t border-border pt-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold">{title}</h3>
        {add && (
          <button type="button" className={quiet} onClick={add} aria-label={`+ ${title}`}>
            <Plus className="size-3.5" />
            {title}
          </button>
        )}
      </div>
      {children}
    </section>
  )
}

export function Remove({ action }: { action: () => void }) {
  const { t } = useI18n()
  return (
    <button
      type="button"
      className="self-end rounded-md p-2 text-muted-foreground hover:bg-muted hover:text-destructive"
      aria-label={t('common.remove')}
      onClick={action}
    >
      <Trash2 className="size-4" />
    </button>
  )
}

export function Warning({ children }: { children?: ReactNode }) {
  return children ? (
    <p
      role="alert"
      className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-900 dark:text-amber-200"
    >
      <CircleAlert className="mt-0.5 size-4 shrink-0" />
      {children}
    </p>
  ) : null
}

export function Verdict({
  passed,
  compact = false,
  individual = false,
}: {
  passed: boolean
  compact?: boolean
  individual?: boolean
}) {
  const { t } = useI18n()
  const Icon = passed ? Check : CircleAlert
  return (
    <span
      className={`inline-flex items-center gap-1 text-xs font-medium ${passed ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-800 dark:text-amber-300'}`}
    >
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className={compact ? 'sr-only' : ''}>
        {t(!passed ? 'scenario.failed' : individual ? 'scenario.met' : 'scenario.passed')}
      </span>
    </span>
  )
}

export function Status({ row }: { row: Summary }) {
  const { t, formatCount } = useI18n()
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium ${
        row.version
          ? 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
          : row.reviewedAt
            ? 'bg-muted text-muted-foreground'
            : 'bg-blue-500/10 text-blue-700 dark:text-blue-300'
      }`}
    >
      {row.version
        ? `v${formatCount(row.version)} · ${t('scenario.approved')}`
        : t(row.reviewedAt ? 'scenario.rejected' : 'scenario.pending')}
    </span>
  )
}

export interface Metadata {
  title: string
  reason: string
  effectiveOn: string
}

export function ProposalFields({
  title,
  earliest,
  disabled,
  onSubmit,
  cancel,
}: {
  title: string
  earliest?: string
  disabled?: boolean
  onSubmit: (metadata: Metadata) => Promise<void>
  cancel: () => void
}) {
  const { t } = useI18n()
  const [date, setDate] = useState(earliest && earliest > today() ? earliest : today())
  const [why, setWhy] = useState('')
  const [ownName, setName] = useState<string>()
  const name = ownName ?? title
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  async function submit() {
    if (saving) return
    setSaving(true)
    setError('')
    try {
      await onSubmit({ title: name.trim(), reason: why.trim(), effectiveOn: date })
    } catch (err) {
      setError(errorMessage(err, t))
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="space-y-3 border-t border-border pt-4">
      <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
        <Field label={t('scenario.proposal')}>
          <input className={input} maxLength={140} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t('scenario.effective')}>
          <input
            className={input}
            type="date"
            min={earliest ?? '1000-01-01'}
            max="9999-12-31"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </Field>
      </div>
      <Field label={t('scenario.reason')}>
        <textarea
          rows={2}
          className={input}
          maxLength={2000}
          value={why}
          onChange={(e) => setWhy(e.target.value)}
        />
      </Field>
      <Warning>{error}</Warning>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={quiet} onClick={cancel} disabled={saving}>
          {t('common.cancel')}
        </button>
        <button
          type="button"
          className={primary}
          disabled={
            saving ||
            disabled ||
            !name.trim() ||
            !why.trim() ||
            date.length !== 10 ||
            date < (earliest ?? '1000-01-01')
          }
          onClick={() => void submit()}
        >
          {t(saving ? 'common.saving' : 'scenario.propose')}
        </button>
      </div>
    </div>
  )
}
