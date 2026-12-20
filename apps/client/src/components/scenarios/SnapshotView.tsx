import { useState } from 'react'
import { ArrowRight, FileText, Network } from 'lucide-react'
import { useI18n } from '../../i18n'
import { formatFormula } from '../../lib/numericPropertyConfig'
import type { Evaluation, Evidence, Policy, Snapshot } from '../../lib/scenariosApi'
import { DataLink } from '../DataLink'
import { amount, changedLines, relatedMetrics, signs } from './model'
import { Group, Verdict, card, link, muted } from './shared'

export function Results({
  policy,
  result,
  baseline,
}: {
  policy: Policy
  result: Evaluation
  baseline?: Evaluation
}) {
  const { t, locale } = useI18n()
  const metrics = [...policy.inputs, ...policy.formulas]
  return (
    <div className={`${card} overflow-hidden`}>
      <div className="flex flex-wrap items-center justify-between gap-2 bg-muted/40 px-4 py-3">
        <h3 className="text-sm font-semibold">{t('scenario.constraints')}</h3>
        <Verdict passed={result.passed} />
      </div>
      <div className="divide-y divide-border">
        {policy.constraints.map((rule, i) => {
          const metric = metrics.find((m) => m.key === rule.metric)
          const { passed, actual } = result.findings[i]
          const before = baseline?.values[rule.metric]
          return (
            <div key={i} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
              <Verdict compact individual passed={passed} />
              <div className="min-w-0 flex-1">
                <div className="font-medium">{rule.label}</div>
                <div className={muted}>
                  {metric?.label} {signs[rule.operator]} {amount(locale, rule.limit, metric?.unit)}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 font-medium tabular-nums">
                {before !== undefined && before !== actual && (
                  <>
                    <span className={muted}>{amount(locale, before)}</span>
                    <ArrowRight className="size-3 text-muted-foreground" />
                  </>
                )}
                {amount(locale, actual, metric?.unit)}
              </div>
            </div>
          )
        })}
        {Object.entries(result.errors).map(([key, error]) => (
          <p className="p-3 text-xs text-destructive" key={key}>
            {key} · {error}
          </p>
        ))}
      </div>
    </div>
  )
}

export function Dependencies({
  policy,
  result,
  records,
}: {
  policy: Policy
  result: Evaluation
  records: Evidence[]
}) {
  const { t, locale } = useI18n()
  const metrics = [...policy.inputs, ...policy.formulas]
  const [selection, setSelection] = useState(policy.formulas[0]?.key ?? policy.inputs[0]?.key)
  const active = metrics.find((row) => row.key === selection) ?? metrics[0]
  if (!active) return null
  const { sources, affected } = relatedMetrics(result, active.key)
  const fields = metrics.map((m) => ({ id: m.key, name: m.label }))
  const rules = policy.constraints.filter((rule) => rule.metric === active.key || affected.has(rule.metric))
  const refs = metrics.filter((row) => sources.has(row.key))
  const downstream = metrics.filter((row) => affected.has(row.key))
  return (
    <div className={`${card} overflow-hidden`}>
      <div className="grid gap-3 bg-muted/40 px-4 py-3 text-xs leading-5 sm:grid-cols-[1fr_auto_1fr] sm:items-center">
        <div>
          <p className="mb-1 flex items-center gap-1 text-muted-foreground">
            <Network className="size-3.5" />
            {t('scenario.depends')}
          </p>
          <div className="flex flex-wrap gap-x-2">
            {refs.map((row) => (
              <button key={row.key} className={link} onClick={() => setSelection(row.key)}>
                {row.label}
              </button>
            ))}
            {'source' in active && active.source && (
              <a className={link} href={`#source-${active.source.dataId}`}>
                {records.find((r) => r.id === active.source?.dataId)?.title}
              </a>
            )}
            {!refs.length && !('source' in active && active.source) && '—'}
          </div>
        </div>
        <div className="flex items-center gap-3 text-muted-foreground">
          <ArrowRight className="size-3.5 rotate-90 sm:rotate-0" />
          <strong className="rounded-md border border-border bg-background px-3 py-2 text-foreground">
            {active.label}
          </strong>
          <ArrowRight className="size-3.5 rotate-90 sm:rotate-0" />
        </div>
        <div>
          <p className="mb-1 text-muted-foreground">{t('scenario.affects')}</p>
          <div className="flex flex-wrap gap-x-2">
            {downstream.map((row) => (
              <button key={row.key} className={link} onClick={() => setSelection(row.key)}>
                {row.label}
              </button>
            ))}
            {rules.map((row, i) => (
              <span key={i}>{row.label}</span>
            ))}
            {!downstream.length && !rules.length && '—'}
          </div>
        </div>
      </div>
      <div className="divide-y divide-border">
        {metrics.map((row) => (
          <button
            key={row.key}
            type="button"
            onClick={() => setSelection(row.key)}
            aria-pressed={active.key === row.key}
            className={`flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-left text-sm hover:bg-muted/60 ${active.key === row.key ? 'bg-blue-500/10' : ''}`}
          >
            <span className="min-w-0 flex-1 font-medium">
              {row.label}
              <span className="ml-2 font-mono text-[11px] text-muted-foreground">{row.key}</span>
            </span>
            <span className="tabular-nums">{amount(locale, result.values[row.key], row.unit)}</span>
            <span className={`${muted} w-full break-words`}>
              {'expression' in row
                ? formatFormula(row.expression, fields)
                : [
                    t(`scenario.${row.kind}`),
                    row.integer && t('scenario.integer'),
                    row.minimum && `≥ ${amount(locale, row.minimum)}`,
                    row.maximum && `≤ ${amount(locale, row.maximum)}`,
                    row.source && records.find((r) => r.id === row.source?.dataId)?.labels[row.source.propertyId],
                  ]
                    .filter(Boolean)
                    .join(' · ')}
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}

function SavedFields({ record, previous }: { record: Evidence; previous?: Evidence }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  if (!record.fields?.length && !previous?.fields?.length) return null
  const current = new Map(record.fields?.map((cell) => [cell.id, cell]))
  const old = new Map(previous?.fields?.map((cell) => [cell.id, cell]))
  const keys = [...new Set([...current.keys(), ...old.keys()])]
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className={`${muted} cursor-pointer`}>{t('viewSettings.properties')}</summary>
      {open && (
        <dl className="mt-2 max-h-96 divide-y divide-border overflow-auto rounded-md bg-muted/40 px-3 text-xs">
          {keys.map((id) => {
            const a = old.get(id)
            const b = current.get(id)
            const value = JSON.stringify(b?.value, null, 2)
            const prior = JSON.stringify(a?.value, null, 2)
            const changed = previous?.fields && (prior !== value || a?.name !== b?.name)
            return (
              <div key={id} className="space-y-1 py-2">
                <dt className="font-medium">
                  {a && b && a.name !== b.name && `${a.name} → `}
                  {b?.name ?? a?.name}
                  <code className="ml-2 break-all text-muted-foreground">{id}</code>
                </dt>
                {changed && a && (
                  <dd className="whitespace-pre-wrap break-words rounded bg-rose-500/10 p-2 font-mono">
                    − {prior}
                  </dd>
                )}
                {b && (
                  <dd
                    className={`whitespace-pre-wrap break-words rounded p-2 font-mono ${changed ? 'bg-emerald-500/10' : ''}`}
                  >
                    {changed && '+ '}
                    {value}
                  </dd>
                )}
              </div>
            )
          })}
        </dl>
      )}
    </details>
  )
}

export function PinnedRecords({
  records,
  databaseId,
  before,
}: {
  records: Evidence[]
  databaseId: string
  before?: Evidence[]
}) {
  const { t, locale } = useI18n()
  if (!records.length && !before?.length) return null
  const removed = before?.filter((old) => !records.some((r) => r.id === old.id)) ?? []
  return (
    <Group title={t('scenario.evidence')}>
      {records.map((record) => {
        const old = before?.find((row) => row.id === record.id)
        const diff = old && changedLines(old.markdown, record.markdown)
        const incoming = records.flatMap((r) =>
          r.relations
            .filter((edge) => edge.databaseId === record.databaseId && edge.targets.includes(record.id))
            .map((edge) => ({ from: r, property: edge.property })),
        )
        return (
          <article key={record.id} id={`source-${record.id}`} className={`${card} scroll-mt-5 space-y-3 p-4`}>
            <div className="flex flex-wrap items-center gap-2">
              <FileText className="size-4 text-muted-foreground" />
              <h4 className="font-medium">{record.title}</h4>
              <span className={muted}>
                {old && old.recordVersion !== record.recordVersion && `v${old.recordVersion} → `}v
                {record.recordVersion}
              </span>
              <DataLink databaseId={databaseId} recordId={record.id} className={`${link} ml-auto`}>
                {t('scenario.current')}
              </DataLink>
            </div>
            {Object.keys(record.numbers).length > 0 && (
              <dl className="flex flex-wrap gap-2">
                {Object.entries(record.numbers).map(([key, value]) => {
                  const previous = old?.numbers[key]
                  const unit = record.units?.[key]
                  return (
                    <div
                      key={key}
                      className="flex flex-wrap items-center gap-1.5 rounded bg-muted/60 px-2 py-1 text-xs"
                    >
                      <dt className="text-muted-foreground">{record.labels[key] ?? key}</dt>
                      <dd className="tabular-nums">
                        {previous !== undefined && (previous !== value || old?.units?.[key] !== unit) && (
                          <span className="text-muted-foreground">
                            {amount(locale, previous, old?.units?.[key])} →{' '}
                          </span>
                        )}
                        {amount(locale, value, unit)}
                      </dd>
                    </div>
                  )
                })}
              </dl>
            )}
            {record.relations.map((edge, i) => (
              <div className="flex flex-wrap items-center gap-2 text-xs" key={i}>
                <span className={muted}>{edge.property} →</span>
                {edge.targets.map((id) => {
                  const target = records.find((r) => r.id === id && r.databaseId === edge.databaseId)
                  return target ? (
                    <a key={id} href={`#source-${id}`} className={link}>
                      {target.title}
                    </a>
                  ) : (
                    <span key={id}>{id}</span>
                  )
                })}
              </div>
            ))}
            {incoming.map(({ from, property }, i) => (
              <p key={i} className={muted}>
                {property} ←{' '}
                <a className={link} href={`#source-${from.id}`}>
                  {from.title}
                </a>
              </p>
            ))}
            {diff && (diff.removed || diff.added) && (
              <div className="max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono text-xs leading-5">
                {diff.removed && (
                  <div className="bg-rose-500/10 p-2">
                    <span aria-hidden>− </span>
                    {diff.removed}
                  </div>
                )}
                {diff.added && (
                  <div className="bg-emerald-500/10 p-2">
                    <span aria-hidden>+ </span>
                    {diff.added}
                  </div>
                )}
              </div>
            )}
            <SavedFields record={record} previous={old} />
            <details>
              <summary className={`${muted} cursor-pointer`}>
                {t('scenario.fixedText')} · {record.id}
              </summary>
              <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/50 p-3 text-xs leading-5">
                {record.markdown}
              </pre>
            </details>
          </article>
        )
      })}
      {removed.map((r) => (
        <p key={r.id} className="rounded bg-rose-500/10 p-2 text-xs">
          − {r.title} · v{r.recordVersion}
        </p>
      ))}
    </Group>
  )
}

/** Compare the whole definition as well as its output. A rule change is
 * significant even if today's inputs happen to give the same answer. */
export function Changes({ before, after }: { before: Snapshot; after: Snapshot }) {
  const { t, locale } = useI18n()
  function flatten(snapshot: Snapshot, other: Snapshot) {
    const map = new Map<string, string>()
    const { policy, result } = snapshot
    map.set(t('strategy.name'), policy.name)
    for (const row of policy.inputs) {
      const old = other.policy.inputs.find((i) => i.key === row.key)
      if (old && JSON.stringify(old) === JSON.stringify(row)) {
        map.set(`${row.label} · ${row.key}`, amount(locale, result.values[row.key], row.unit))
        continue
      }
      const ref = row.source && snapshot.records.find((r) => r.id === row.source?.dataId)
      map.set(
        `${t('scenario.inputs')} · ${row.key}`,
        [
          row.label,
          t(`scenario.${row.kind}`),
          amount(locale, result.values[row.key], row.unit),
          row.integer && t('scenario.integer'),
          row.minimum && `≥ ${row.minimum}`,
          row.maximum && `≤ ${row.maximum}`,
          ref && `${ref.title} · ${ref.id} · ${row.source?.propertyId}`,
        ]
          .filter(Boolean)
          .join(' · '),
      )
    }
    for (const row of policy.formulas) {
      const old = other.policy.formulas.find((i) => i.key === row.key)
      if (old && JSON.stringify(old) === JSON.stringify(row)) {
        map.set(`${row.label} · ${row.key}`, amount(locale, result.values[row.key], row.unit))
        continue
      }
      map.set(
        `${t('scenario.formulas')} · ${row.key}`,
        `${row.label} · ${formatFormula(row.expression, [])} = ${amount(locale, result.values[row.key], row.unit)}`,
      )
    }
    policy.constraints.forEach((rule, i) =>
      map.set(
        `${t('scenario.constraints')} ${i + 1}`,
        `${rule.label} · ${rule.metric} ${signs[rule.operator]} ${amount(locale, rule.limit)}`,
      ),
    )
    for (const row of snapshot.records) {
      map.set(
        row.id,
        [
          row.title,
          `v${row.recordVersion}`,
          ...row.relations.map((edge) => edge.property + ' → ' + edge.targets.join(', ')),
        ].join(' · '),
      )
    }
    return map
  }
  const a = flatten(before, after)
  const b = flatten(after, before)
  const changed = [...new Set([...a.keys(), ...b.keys()])].filter((key) => a.get(key) !== b.get(key))
  if (!changed.length) return <p className={muted}>{t('scenario.unchanged')}</p>
  return (
    <div className="divide-y divide-border overflow-hidden rounded-lg border border-border">
      {changed.map((key) => (
        <div
          className="grid grid-cols-1 items-start gap-1 px-3 py-2 text-xs sm:grid-cols-[1fr_1.8fr_1.8fr] sm:gap-3"
          key={key}
        >
          <span className="break-words py-1 font-medium">{key}</span>
          <span className="rounded bg-rose-500/10 px-2 py-1 leading-5">− {a.get(key) ?? '—'}</span>
          <span className="rounded bg-emerald-500/10 px-2 py-1 leading-5">+ {b.get(key) ?? '—'}</span>
        </div>
      ))}
    </div>
  )
}
