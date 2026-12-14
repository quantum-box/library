import { useState } from 'react'
import { FileText, Plus, X } from 'lucide-react'
import { useI18n } from '../../i18n'
import { fetchLibraryRepoTableData, type LibraryProperty } from '../../lib/recordsApi'
import {
  ScenarioError,
  type Constraint,
  type Proposal,
  type Scenario,
  type ScenarioInput,
  type ScenarioTarget,
} from '../../lib/scenariosApi'
import {
  aprilMinimum,
  amount,
  asDraft,
  blankInput,
  hiring,
  hiringTerms,
  isHiring,
  signs,
  toPolicy,
  validKey,
  type Draft,
  type HiringChoice,
  type Template,
} from './model'
import { Field, Group, ProposalFields, Remove, Warning, card, input, muted, quiet } from './shared'

function replace<T>(rows: T[], index: number, fields: Partial<T>) {
  return rows.map((row, i) => (i === index ? { ...row, ...fields } : row))
}

interface Picked {
  id: string
  name: string
}

function RecordPicker({
  target,
  records,
  setRecords,
  onProperties,
  bound,
}: {
  target: ScenarioTarget
  records: Picked[]
  setRecords: (selected: Picked[]) => void
  onProperties: (fields: LibraryProperty[]) => void
  bound: string[]
}) {
  const { t } = useI18n()
  const [choices, setChoices] = useState<Picked[]>([])
  const [page, setPage] = useState<number | undefined>(1)
  const [filter, setFilter] = useState('')
  const [error, setError] = useState(false)
  const [loading, setLoading] = useState(false)
  async function load() {
    if (!page || loading) return
    setLoading(true)
    setError(false)
    try {
      const data = await fetchLibraryRepoTableData(
        {
          org: target.organization,
          repo: target.repository,
          operatorId: target.operatorId,
        },
        page,
      )
      setPage(data.hasMore ? (data.nextPage ?? page + 1) : undefined)
      setChoices((rows) => [
        ...new Map(
          [...rows, ...data.items.map(({ id, name }) => ({ id, name }))].map((row) => [row.id, row]),
        ).values(),
      ])
      onProperties(data.properties.filter((p) => ['integer', 'decimal', 'quantity'].includes(p.typ.toLowerCase())))
    } catch {
      setError(true)
    } finally {
      setLoading(false)
    }
  }
  const results = choices.filter(
    (row) =>
      !records.some((item) => item.id === row.id) &&
      (row.name + row.id).toLowerCase().includes(filter.toLowerCase()),
  )
  return (
    <Group title={t('scenario.evidence')}>
      <p className={muted}>{t('scenario.recordNotice')}</p>
      <div className="flex flex-wrap gap-2">
        {records.map((row) => (
          <button
            key={row.id}
            className={quiet}
            title={row.id}
            disabled={bound.includes(row.id)}
            onClick={() => setRecords(records.filter((item) => item.id !== row.id))}
          >
            <FileText className="size-3.5 shrink-0" />
            {row.name}
            <X className="size-3 shrink-0" />
          </button>
        ))}
      </div>
      {choices.length > 0 && (
        <div className="rounded-md border border-border p-2">
          <input
            type="search"
            className={input}
            value={filter}
            placeholder={t('common.search')}
            onChange={(e) => setFilter(e.target.value)}
          />
          <div className="mt-1 max-h-40 overflow-auto">
            {results.map((row) => (
              <button
                key={row.id}
                disabled={records.length >= 32}
                className="flex min-h-8 w-full items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-muted disabled:opacity-50"
                onClick={() => setRecords([...records, row])}
              >
                <Plus className="size-3.5 shrink-0" />
                {row.name}
                <span className="ml-auto truncate font-mono text-[10px] text-muted-foreground">{row.id}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {!page && !choices.length && <p className={muted}>{t('common.none')}</p>}
      {error && <Warning>{t('scenario.unavailable')}</Warning>}
      {page && (
        <button className={quiet} disabled={loading} onClick={() => void load()}>
          {t(loading ? 'common.loading' : page > 1 ? 'libraryTable.loadMore' : 'scenario.capture')}
        </button>
      )}
    </Group>
  )
}

export function PolicyEditor({
  template,
  choice,
  initialRecord,
  base,
  target,
  submit,
  cancel,
}: {
  template: Template
  choice?: HiringChoice
  initialRecord?: Picked
  base?: Scenario
  target: ScenarioTarget
  submit: (proposal: Proposal) => Promise<void>
  cancel: () => void
}) {
  const { t, locale } = useI18n()
  const collection = template === 'records'
  const [model, setModel] = useState(() => base?.summary.model ?? `m_${crypto.randomUUID().slice(0, 8)}`)
  const [draft, setDraft] = useState<Draft>(() =>
    base
      ? asDraft(base.snapshot)
      : template === 'hiring'
        ? hiring(t, choice)
        : {
            name: '',
            recordIds: [],
            formulas: [],
            inputs: collection ? [] : [blankInput('x')],
            constraints: collection ? [] : [{ label: '', metric: 'x', operator: 'lte', limit: '' }],
          },
  )
  const [records, setRecords] = useState<Picked[]>(
    () =>
      base?.snapshot.records.map((r) => ({ id: r.id, name: r.title })) ?? (initialRecord ? [initialRecord] : []),
  )
  const [properties, setProperties] = useState<Picked[]>(() => {
    const labels = Object.assign({}, ...(base?.snapshot.records.map((r) => r.labels) ?? [])) as Record<
      string,
      string
    >
    return Object.entries(labels).map(([id, name]) => ({ id, name }))
  })
  const metrics = [...draft.inputs, ...draft.formulas]
  const change = (edits: Partial<Draft>) => setDraft({ ...draft, ...edits })
  const addRule = () =>
    change({
      constraints: [
        ...draft.constraints,
        { label: '', metric: metrics[0]?.key ?? '', operator: 'lte', limit: '' },
      ],
    })
  const bound = draft.inputs.flatMap((row) => (row.kind === 'source' && row.source ? [row.source.dataId] : []))
  const early = draft.constraints.find(
    (rule) => rule.metric === 'apr' && rule.operator === 'gte' && rule.limit === String(hiringTerms.minimumApril),
  )
  const salary = draft.inputs.findIndex((row) => row.key === 'salary' && row.kind === 'constant')
  const budget = draft.constraints.findIndex((row) => row.metric === 'cost' && row.operator === 'lte')
  const targetCount = draft.constraints.findIndex((row) => row.metric === 'hired' && row.operator === 'gte')
  const compact =
    isHiring(draft) &&
    salary >= 0 &&
    budget >= 0 &&
    targetCount >= 0 &&
    draft.constraints.length === (early ? 3 : 2) &&
    draft.inputs.length === 4 &&
    draft.formulas.length === 2
  const [detailed, setDetailed] = useState(false)
  const keys = metrics.map((row) => row.key)
  const keysOk = validKey(model) && keys.every(validKey) && new Set(keys).size === keys.length
  const bind = (oldKey: string, key: string) =>
    draft.constraints.map((rule) => (rule.metric === oldKey ? { ...rule, metric: key } : rule))
  const canSubmit =
    keysOk &&
    draft.name.trim() &&
    model.trim() &&
    (collection
      ? records.length > 0
      : draft.inputs.length > 0 &&
        draft.constraints.length > 0 &&
        metrics.every((row) => row.label.trim() && row.key.trim()) &&
        draft.inputs.every((row) =>
          row.kind === 'source' ? row.source?.propertyId && row.source.dataId : row.value.trim(),
        ) &&
        draft.formulas.every((row) => row.formula.trim()) &&
        draft.constraints.every(
          (rule) => rule.label.trim() && rule.limit.trim() && metrics.some((m) => m.key === rule.metric),
        ))
  return (
    <div className={`${card} space-y-5 p-4 sm:p-6`}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-semibold">
          {t(collection ? 'scenario.records' : base ? 'scenario.amend' : 'scenario.new')}
        </h2>
        <button className={quiet} onClick={cancel}>
          {t('common.cancel')}
        </button>
      </div>
      {!base && !collection && <p className={muted}>{t('scenario.ruleStep', { action: t('scenario.branch') })}</p>}
      <div className="grid gap-3 sm:grid-cols-[1.4fr_1fr]">
        <Field label={t('strategy.name')}>
          <input
            className={input}
            value={draft.name}
            maxLength={140}
            onChange={(e) => change({ name: e.target.value })}
          />
        </Field>
        <Field label={t('scenario.model')}>
          <input
            className={input}
            disabled={!!base}
            value={model}
            maxLength={64}
            onChange={(e) => setModel(e.target.value)}
          />
        </Field>
      </div>
      {!keysOk && <Warning>{t('scenario.keyHelp')}</Warning>}
      {!collection && compact && (
        <Group title={t('scenario.hiring')}>
          {choice && !detailed && (
            <p className={muted}>
              {t('scenario.preview')} ·{' '}
              {draft.inputs
                .filter((row) => row.kind === 'variable')
                .map((row) => [row.label, amount(locale, row.value, row.unit)].join(' '))
                .join(' · ')}
            </p>
          )}
          {!detailed && (
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label={draft.inputs[salary].label + ' · ' + draft.inputs[salary].unit}>
                <input
                  className={input}
                  inputMode="decimal"
                  value={draft.inputs[salary].value}
                  onChange={(e) => change({ inputs: replace(draft.inputs, salary, { value: e.target.value }) })}
                />
              </Field>
              {[budget, targetCount].map((i) => {
                const rule = draft.constraints[i]
                const unit = metrics.find((row) => row.key === rule.metric)?.unit
                return (
                  <Field key={i} label={[rule.label, signs[rule.operator], unit].filter(Boolean).join(' ')}>
                    <input
                      className={input}
                      inputMode="decimal"
                      value={rule.limit}
                      onChange={(e) =>
                        change({ constraints: replace(draft.constraints, i, { limit: e.target.value }) })
                      }
                    />
                  </Field>
                )
              })}
            </div>
          )}
          {isHiring(draft) && (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={!!early}
                onChange={() =>
                  change({
                    constraints: early
                      ? draft.constraints.filter((c) => c !== early)
                      : [...draft.constraints, aprilMinimum(t)],
                  })
                }
              />
              {t('scenario.early')}
            </label>
          )}
          <button type="button" className={quiet} aria-expanded={detailed} onClick={() => setDetailed(!detailed)}>
            {t('scenario.advanced')}
          </button>
        </Group>
      )}
      {!collection && (!compact || detailed) && (
        <>
          <Group
            title={t('scenario.inputs')}
            add={() => change({ inputs: [...draft.inputs, blankInput(`x${draft.inputs.length + 1}`)] })}
          >
            <p className={muted}>{t('scenario.keyHelp')}</p>
            {draft.inputs.map((row, i) => {
              const edit = (fields: Partial<typeof row>) => change({ inputs: replace(draft.inputs, i, fields) })
              return (
                <div className="space-y-2 rounded-lg bg-muted/40 p-3" key={i}>
                  <div className="grid grid-cols-2 items-end gap-2 md:grid-cols-[1.4fr_1fr_1fr_1fr_auto]">
                    <Field label={t('strategy.name')}>
                      <input
                        className={input}
                        value={row.label}
                        onChange={(e) => edit({ label: e.target.value })}
                      />
                    </Field>
                    <Field label={t('scenario.key')}>
                      <input
                        className={input}
                        value={row.key}
                        onChange={(e) =>
                          change({
                            inputs: replace(draft.inputs, i, { key: e.target.value }),
                            constraints: bind(row.key, e.target.value),
                          })
                        }
                      />
                    </Field>
                    <Field label={t('repoBackend.type')}>
                      <select
                        className={input}
                        value={row.kind}
                        onChange={(e) => edit({ kind: e.target.value as ScenarioInput['kind'] })}
                      >
                        {(['variable', 'constant', 'source'] as const).map((kind) => (
                          <option key={kind} value={kind}>
                            {t(`scenario.${kind}`)}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label={t('scenario.unit')}>
                      <input className={input} value={row.unit} onChange={(e) => edit({ unit: e.target.value })} />
                    </Field>
                    <Remove action={() => change({ inputs: draft.inputs.filter((item) => item !== row) })} />
                  </div>
                  {row.kind === 'source' && (
                    <div className="grid gap-2 sm:grid-cols-2">
                      <Field label={t('scenario.source')}>
                        <select
                          className={input}
                          value={row.source?.dataId ?? ''}
                          onChange={(e) =>
                            edit({
                              source: { dataId: e.target.value, propertyId: row.source?.propertyId ?? '' },
                            })
                          }
                        >
                          <option value="">—</option>
                          {records.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.name}
                            </option>
                          ))}
                        </select>
                      </Field>
                      <Field label={t('viewSettings.properties')}>
                        <select
                          className={input}
                          value={row.source?.propertyId ?? ''}
                          onChange={(e) =>
                            edit({ source: { propertyId: e.target.value, dataId: row.source?.dataId ?? '' } })
                          }
                        >
                          <option value="">—</option>
                          {properties.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                      </Field>
                      <p className={muted}>{t('scenario.sourceHelp')}</p>
                    </div>
                  )}
                  <div className="grid grid-cols-2 items-end gap-2 sm:grid-cols-4">
                    {row.kind !== 'source' && (
                      <Field label={t('scenario.value')}>
                        <input
                          className={input}
                          inputMode="decimal"
                          value={row.value}
                          onChange={(e) => edit({ value: e.target.value })}
                        />
                      </Field>
                    )}
                    {(['minimum', 'maximum'] as const).map((field) => (
                      <Field key={field} label={t(`scenario.${field}`)}>
                        <input
                          className={input}
                          inputMode="decimal"
                          value={row[field] ?? ''}
                          onChange={(e) => edit({ [field]: e.target.value })}
                        />
                      </Field>
                    ))}
                    <label className="flex min-h-8 items-center gap-1.5 text-xs">
                      <input
                        type="checkbox"
                        checked={row.integer}
                        onChange={(e) => edit({ integer: e.target.checked })}
                      />
                      {t('scenario.integer')}
                    </label>
                  </div>
                </div>
              )
            })}
          </Group>
          <Group
            title={t('scenario.formulas')}
            add={() =>
              change({
                formulas: [
                  ...draft.formulas,
                  { key: `f${draft.formulas.length + 1}`, label: '', unit: '', formula: '' },
                ],
              })
            }
          >
            <p className={muted}>{t('scenario.formulaHelp')}</p>
            {draft.formulas.map((row, i) => (
              <div key={i} className="space-y-2 rounded-lg bg-muted/40 p-3">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-[1.5fr_1fr_1fr_auto]">
                  {(['label', 'key', 'unit'] as const).map((field) => (
                    <Field key={field} label={t(field === 'label' ? 'strategy.name' : `scenario.${field}`)}>
                      <input
                        className={input}
                        value={row[field]}
                        onChange={(e) =>
                          change({
                            formulas: replace(draft.formulas, i, { [field]: e.target.value }),
                            constraints: field === 'key' ? bind(row.key, e.target.value) : draft.constraints,
                          })
                        }
                      />
                    </Field>
                  ))}
                  <Remove action={() => change({ formulas: draft.formulas.filter((item) => item !== row) })} />
                </div>
                <input
                  className={`${input} font-mono`}
                  aria-label={t('scenario.formulas')}
                  value={row.formula}
                  onChange={(e) => change({ formulas: replace(draft.formulas, i, { formula: e.target.value }) })}
                />
              </div>
            ))}
          </Group>
          <Group title={t('scenario.constraints')} add={addRule}>
            {draft.constraints.map((rule, i) => {
              const edit = (fields: Partial<Constraint>) =>
                change({ constraints: replace(draft.constraints, i, fields) })
              return (
                <div
                  key={i}
                  className="grid grid-cols-2 items-end gap-2 md:grid-cols-[1.5fr_1.25fr_4rem_1fr_auto]"
                >
                  <Field label={t('strategy.name')}>
                    <input
                      className={input}
                      value={rule.label}
                      onChange={(e) => edit({ label: e.target.value })}
                    />
                  </Field>
                  <Field label={t('scenario.key')}>
                    <select
                      className={input}
                      value={metrics.some((m) => m.key === rule.metric) ? rule.metric : ''}
                      onChange={(e) => edit({ metric: e.target.value })}
                    >
                      <option value="">—</option>
                      {metrics.map((row, j) => (
                        <option key={j} value={row.key}>
                          {row.label || row.key}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <select
                    aria-label={t('scenario.constraints')}
                    className={input}
                    value={rule.operator}
                    onChange={(e) => edit({ operator: e.target.value as Constraint['operator'] })}
                  >
                    {Object.entries(signs).map(([op, sign]) => (
                      <option key={op} value={op}>
                        {sign}
                      </option>
                    ))}
                  </select>
                  <Field label={t('scenario.value')}>
                    <input
                      className={input}
                      inputMode="decimal"
                      value={rule.limit}
                      onChange={(e) => edit({ limit: e.target.value })}
                    />
                  </Field>
                  <Remove
                    action={() => change({ constraints: draft.constraints.filter((item) => item !== rule) })}
                  />
                </div>
              )
            })}
          </Group>
        </>
      )}
      <RecordPicker
        records={records}
        setRecords={setRecords}
        target={target}
        bound={initialRecord ? [...bound, initialRecord.id] : bound}
        onProperties={setProperties}
      />
      {!collection && <p className={muted}>{t('scenario.policyNotice')}</p>}
      <ProposalFields
        title={base ? t(collection ? 'scenario.capture' : 'scenario.amend') : draft.name}
        earliest={base?.summary.effectiveOn}
        cancel={cancel}
        disabled={!canSubmit}
        onSubmit={async (meta) => {
          let result: ReturnType<typeof toPolicy>
          try {
            result = toPolicy({ ...draft, recordIds: records.map((row) => row.id) })
          } catch {
            throw new ScenarioError(400, t('scenario.formulaHelp'))
          }
          await submit({ ...meta, ...result, model, base: base?.summary.version ?? 0 })
        }}
      />
    </div>
  )
}
