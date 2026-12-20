import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Archive, Calculator, GitBranch, History, Plus, RefreshCw, Users } from 'lucide-react'
import { useI18n } from '../../i18n'
import { fetchLibraryDataName } from '../../lib/recordsApi'
import {
  scenarioApi,
  type Proposal,
  type Scenario,
  type ScenarioHistory,
  type ScenarioTarget,
  type Summary,
} from '../../lib/scenariosApi'
import { RepositoryTabs } from '../RepositoryTabs'
import { RepositoryComparison } from './ComparisonView'
import { canReplay } from './comparison'
import { HiringExample } from './HiringExample'
import { PlanEditor } from './PlanEditor'
import { PolicyEditor } from './PolicyEditor'
import { Revision } from './Revision'
import { RevisionTimeline } from './RevisionTimeline'
import { errorMessage, fetchRevision, type RevisionData } from './requests'
import { Field, Status, Verdict, Warning, card, input, link, muted, primary, quiet } from './shared'
import { hiringPlans, type HiringChoice, type Template } from './model'

type Mode =
  | { type: 'view' | 'choose' }
  | { type: 'policy'; template: Template; base?: Scenario; choice?: HiringChoice }
  | { type: 'plan'; base: Scenario; start?: Scenario }
const templates = [
  { key: 'hiring', icon: Users },
  { key: 'custom', icon: Calculator },
  { key: 'records', icon: Archive },
] as const

export function RepositoryScenarios({
  organization,
  repository,
  operatorId,
  dataId,
  clearRecord,
  revision,
  compare,
  select,
}: ScenarioTarget & {
  revision?: string
  compare?: string
  dataId?: string
  clearRecord?: () => void
  select: (revision: string, branchId?: string) => void
}) {
  const { t, formatDate } = useI18n()
  const target = useMemo(() => ({ organization, repository, operatorId }), [organization, repository, operatorId])
  const api = useMemo(() => scenarioApi(target), [target])
  const [history, setHistory] = useState<ScenarioHistory>()
  const [data, setData] = useState<RevisionData & { visited: Summary[] }>()
  const [timelineChoice, setTimelineChoice] = useState<string>()
  const [adoptedId, setAdoptedId] = useState<string>()
  const [mode, setMode] = useState<Mode>({ type: 'view' })
  const [choice, setChoice] = useState<HiringChoice>({ plan: hiringPlans[0], early: false })
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [asOf, setAsOf] = useState('')
  const [known, setKnown] = useState('')
  const [lookup, setLookup] = useState('')
  const [filter, setFilter] = useState('')
  const [recordName, setRecordName] = useState<string>()
  const requests = useRef<AbortController | undefined>(undefined)
  const oldestLoaded = useRef<number | undefined>(undefined)
  const sidebar = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const id = revision ?? history?.items[0]?.id
  const current = data?.item.summary.id === id ? data : undefined
  // Keep the focused date/plan mounted during navigation inside this graph.
  // Details and actions only become available once the new revision is loaded.
  const timeline = current ?? (timelineChoice && timelineChoice === id ? data : undefined)
  const source = timeline?.item.summary.version ? timeline.item : timeline?.parent

  const clearHistory = useCallback((err: unknown) => {
    requests.current?.abort()
    oldestLoaded.current = undefined
    setLoading(false)
    setError(errorMessage(err, t))
    setHistory(undefined)
    setData(undefined)
    setRecordName(undefined)
  }, [t])

  const load = useCallback(
    async (before?: number) => {
      requests.current?.abort()
      const controller = new AbortController()
      requests.current = controller
      setLoading(true)
      setError('')
      try {
        let page = await api.list({ before, dataId }, controller.signal)
        // Submitting a proposal can push an earlier branch onto another page.
        // On refresh, re-authorize and reload through the last visible row.
        const through = before === undefined ? oldestLoaded.current : undefined
        while (!controller.signal.aborted && through !== undefined && page.next && page.next > through) {
          const older = await api.list({ before: page.next, dataId }, controller.signal)
          if (older.next && older.next >= page.next) break
          page = { items: [...page.items, ...older.items], next: older.next }
        }
        if (controller.signal.aborted) return
        oldestLoaded.current = page.items.at(-1)?.sequenceId
        setHistory((old) => (before && old ? { items: [...old.items, ...page.items], next: page.next } : page))
      } catch (err) {
        if (!controller.signal.aborted) clearHistory(err)
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    },
    [api, dataId, clearHistory],
  )

  const authorized = !!history
  useEffect(() => {
    if (!dataId || !authorized) return
    let ignore = false
    void fetchLibraryDataName(dataId, { org: organization, repo: repository, operatorId })
      .then((name) => {
        if (!ignore) setRecordName(name)
      })
      .catch(() => {
        /* History remains available when the live record was removed. */
      })
    return () => {
      ignore = true
    }
  }, [dataId, authorized, organization, repository, operatorId])

  useEffect(() => {
    const onLoad = window.setTimeout(() => {
      void load()
    }, 0)
    return () => {
      window.clearTimeout(onLoad)
      requests.current?.abort()
    }
  }, [load, refresh])

  useEffect(() => {
    if (!id || !authorized) return
    const controller = new AbortController()
    void fetchRevision(api, id, controller.signal)
      .then((value) => {
        if (controller.signal.aborted) return
        setData((previous) => {
          // Deep links and date lookups may reveal revisions beyond the
          // loaded page. Keep their context when following another branch.
          const { item, parent, head } = value
          const keep = !dataId && previous?.item.summary.model === item.summary.model
          const visited = new Map(keep ? previous.visited.map((row) => [row.id, row]) : [])
          if (!dataId && head) visited.set(head.id, head)
          if (parent) visited.set(parent.summary.id, parent.summary)
          visited.set(item.summary.id, item.summary)
          return { ...value, visited: [...visited.values()] }
        })
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setData(undefined)
          setError(errorMessage(err, t))
        }
      })
    return () => controller.abort()
  }, [api, id, dataId, t, authorized])

  const open = (key: string, inTimeline = false) => {
    setAdoptedId(undefined)
    setTimelineChoice(inTimeline ? key : undefined)
    setMode({ type: 'view' })
    setError('')
    setLookup('')
    select(key)
    if (!inTimeline) {
      panel.current?.scrollTo(0, 0)
      panel.current?.scrollIntoView({ block: 'nearest' })
    }
  }
  const edit = (next: Mode) => {
    setMode(next)
    setLookup('')
    panel.current?.scrollTo(0, 0)
  }
  const branch = (base: Scenario, start?: Scenario) => edit({ type: 'plan', base, start })
  const cancel = () =>
    edit({ type: mode.type === 'policy' && mode.choice && history?.items.length ? 'choose' : 'view' })
  const reload = () => {
    setAdoptedId(undefined)
    setError('')
    setLookup('')
    // Wait for the new history response before requesting private revision details again.
    setHistory(undefined)
    setData(undefined)
    setMode({ type: 'view' })
    setRefresh((value) => value + 1)
  }
  const update = (result: Scenario) => {
    open(result.summary.id)
    setFilter('')
    reload()
    // The review button disappears after approval. Move keyboard focus
    // to the new point, including when it is below the fold on a phone.
    if (result.summary.kind === 'plan' && result.summary.version) setAdoptedId(result.summary.id)
    sidebar.current?.scrollTo(0, 0)
  }
  const submit = async (proposal: Proposal) => update(await api.propose(proposal))

  async function findRevision() {
    if (!current || !asOf) return
    try {
      const answer = await api.list({
        model: current.item.summary.model,
        asOf,
        knownAt: known ? new Date(known).toISOString() : undefined,
      })
      if (answer.items.length) open(answer.items[0].id)
      else setLookup(t('scenario.notFound'))
    } catch (err) {
      setLookup(errorMessage(err, t))
    }
  }
  const items = history?.items ?? []
  const visible = items.filter((row) =>
    [row.model, row.title, row.reason].some((value) => value.toLowerCase().includes(filter.toLowerCase())),
  )
  const editing = mode.type === 'plan' || mode.type === 'policy'
  const comparing = mode.type === 'view' && current && revision && compare && canReplay(current.item.summary, current.head)
  const empty = history && !items.length && !id
  const example = !dataId && (
    <HiringExample
      choice={choice}
      onChange={setChoice}
      onUse={() => edit({ type: 'policy', template: 'hiring', choice })}
    />
  )
  return (
    <section
      className="flex min-h-0 flex-1 flex-col bg-background text-foreground"
      aria-labelledby="scenario-title"
    >
      <RepositoryTabs organization={organization} repository={repository} active="scenarios" />
      <header className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3 sm:px-6">
        <div className="min-w-0 flex-1">
          <h1 id="scenario-title" className="flex items-center gap-2 text-base font-semibold">
            <GitBranch className="size-4 text-blue-600" />
            {t('scenario.title')}
          </h1>
          <p className={`${muted} mt-1 hidden sm:block`}>{t('scenario.intro')}</p>
        </div>
        <button
          className={quiet}
          aria-label={t('common.refresh')}
          title={t('common.refresh')}
          onClick={reload}
          disabled={loading || editing}
        >
          <RefreshCw className="size-3.5" />
        </button>
        <button className={primary} onClick={() => edit({ type: 'choose' })} disabled={!history || editing}>
          <Plus className="size-3.5" />
          {t('scenario.new')}
        </button>
      </header>
      {dataId && authorized && (
        <div className="flex flex-wrap items-center gap-2 border-b border-border bg-blue-500/5 px-4 py-2 text-xs sm:px-6">
          <span className="text-muted-foreground">{t('scenario.usedBy')}</span>
          <strong className="min-w-0 truncate">{recordName ?? dataId}</strong>
          <button type="button" className={`${link} ml-auto`} disabled={editing} onClick={clearRecord}>
            {t('scenario.showAll')}
          </button>
        </div>
      )}
      {error && (
        <div className="p-4">
          <Warning>{error}</Warning>
          {!history && !dataId && !revision && (
            <a className={`${link} mt-2`} href="/scenarios">{t('scenario.example')}</a>
          )}
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col overflow-auto lg:flex-row lg:overflow-hidden">
        {!!items.length && (
          <aside className="min-h-0 shrink-0 border-b border-border bg-muted/20 lg:flex lg:w-72 lg:flex-col lg:border-b-0 lg:border-r">
            <div className="space-y-2 p-3">
              <h2 className="flex items-center gap-2 px-1 text-xs font-semibold">
                <History className="size-3.5" />
                {t('scenario.history')}
              </h2>
              <input
                type="search"
                className={input}
                value={filter}
                placeholder={t('common.search')}
                onChange={(e) => setFilter(e.target.value)}
              />
            </div>
            <div
              className="flex min-h-0 gap-1 overflow-x-auto px-2 pb-3 lg:block lg:space-y-1 lg:overflow-y-auto"
              ref={sidebar}
            >
              {visible.map((row) => (
                <button
                  key={row.id}
                  disabled={editing}
                  onClick={() => open(row.id)}
                  aria-current={row.id === id && mode.type === 'view' ? 'page' : undefined}
                  className={`block w-60 shrink-0 space-y-1.5 rounded-lg border px-3 py-2.5 text-left text-xs hover:bg-muted disabled:opacity-60 lg:w-full ${row.id === id && mode.type === 'view' ? 'border-blue-500/40 bg-blue-500/10' : 'border-transparent'}`}
                >
                  <span className="flex items-center justify-between gap-1">
                    <span className={muted}>{t(`scenario.${row.kind}`)}</span>
                    <Status row={row} />
                  </span>
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium">{row.title}</span>
                    {row.kind === 'plan' && <Verdict passed={row.passed} compact />}
                  </span>
                  <span className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                    <span className="truncate font-mono">{row.model}</span>
                    <span className="shrink-0">
                      {formatDate(row.effectiveOn, { dateStyle: 'medium', timeZone: 'UTC' })}
                    </span>
                  </span>
                </button>
              ))}
              {history?.next && (
                <button
                  className={`${link} shrink-0 p-3`}
                  disabled={loading}
                  onClick={() => void load(history.next!)}
                >
                  {t('libraryTable.loadMore')}
                </button>
              )}
            </div>
          </aside>
        )}
        <div className="min-w-0 flex-1 px-4 py-5 sm:p-6 lg:overflow-auto" ref={panel}>
          <div className="mx-auto max-w-4xl space-y-5 pb-12">
            {mode.type === 'view' && !comparing && timeline && source && (
              <RevisionTimeline
                item={timeline.item}
                source={source}
                adoptedId={adoptedId}
                history={[...items, ...timeline.visited]}
                select={(key) => open(key, true)}
                compare={
                  current && canReplay(current.item.summary, current.head)
                    ? () => select(current.item.summary.id, current.item.summary.id)
                    : undefined
                }
                tryPlan={
                  current
                    ? () => branch(source, current.item.summary.kind === 'plan' ? current.item : undefined)
                    : undefined
                }
                loadMore={history?.next ? () => void load(history.next!) : undefined}
                loading={loading}
              />
            )}
            {comparing && current && compare ? (
              <RepositoryComparison
                key={current.item.summary.id}
                api={api}
                item={current.item}
                selected={compare}
                choose={(branchId) => select(current.item.summary.id, branchId)}
                close={() => open(current.item.summary.id)}
                deny={clearHistory}
              />
            ) : mode.type === 'policy' ? (
              <PolicyEditor
                template={mode.template}
                choice={mode.choice}
                base={mode.base}
                initialRecord={dataId && !mode.base ? { id: dataId, name: recordName ?? dataId } : undefined}
                target={target}
                submit={submit}
                cancel={cancel}
              />
            ) : mode.type === 'plan' ? (
              <PlanEditor
                api={api}
                databaseId={`${organization}/${repository}`}
                base={mode.base}
                start={mode.start}
                submit={submit}
                stale={current?.head?.version !== mode.base.summary.version}
                cancel={cancel}
              />
            ) : mode.type === 'choose' || empty ? (
              <div className="space-y-5">
                {mode.type === 'view' && example}
                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-xl font-semibold tracking-tight">{t('scenario.new')}</h2>
                  {(!!items.length || mode.type === 'choose') && (
                    <button className={quiet} onClick={cancel}>
                      {t('common.cancel')}
                    </button>
                  )}
                </div>
                {dataId && empty && (
                  <p className="text-sm text-muted-foreground">{t('scenario.noRecordHistory')}</p>
                )}
                <div className="grid gap-3 md:grid-cols-3">
                  {templates.map(({ key, icon: Icon }) => (
                    <button
                      key={key}
                      className={`${card} flex flex-col items-start gap-3 p-5 text-left transition-colors hover:border-blue-500 hover:bg-muted/30`}
                      onClick={() => edit({ type: 'policy', template: key })}
                    >
                      <Icon className="size-5 text-blue-600 dark:text-blue-400" />
                      <span className="text-sm font-semibold">{t(`scenario.${key}`)}</span>
                      <span className={muted}>{t(`scenario.${key}Help`)}</span>
                    </button>
                  ))}
                </div>
                {mode.type === 'choose' && example}
              </div>
            ) : current ? (
              <>
                <details className={`${card} p-3`}>
                  <summary className="cursor-pointer text-xs font-medium">
                    {t('scenario.find')} · {current.item.snapshot.policy.name}
                  </summary>
                  <div className="mt-3 grid items-end gap-2 sm:grid-cols-[1fr_1.25fr_auto]">
                    <Field label={t('scenario.effective')}>
                      <input
                        className={input}
                        type="date"
                        value={asOf}
                        onChange={(e) => setAsOf(e.target.value)}
                      />
                    </Field>
                    <Field label={t('scenario.known')}>
                      <input
                        className={input}
                        type="datetime-local"
                        value={known}
                        onChange={(e) => setKnown(e.target.value)}
                      />
                    </Field>
                    <button className={quiet} onClick={() => void findRevision()} disabled={!asOf}>
                      {t('scenario.find')}
                    </button>
                  </div>
                  {lookup && (
                    <p className={`${muted} mt-2`} role="status">
                      {lookup}
                    </p>
                  )}
                </details>
                <Revision
                  key={current.item.summary.id}
                  api={api}
                  data={current}
                  history={items}
                  databaseId={`${organization}/${repository}`}
                  onReviewed={update}
                  select={open}
                  branch={branch}
                  source={source}
                  amend={() =>
                    edit({
                      type: 'policy',
                      base: current.item,
                      template: current.item.summary.kind === 'records' ? 'records' : 'custom',
                    })
                  }
                />
              </>
            ) : (
              !error && (
                <p role="status" className={muted}>
                  {t('common.loading')}
                </p>
              )
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
