import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { t } from '../../i18n'
import { RecordApiError, requestRepoBackend } from '../recordsApi'
import {
  fromRepositoryView, repositoryViewDefinition, repositoryViewPath,
  type RepositoryView, type RepositoryViewList,
} from './repositoryViews'
import type { DatabaseViewDefinition } from './types'

type Target = { org: string; repo: string; operatorId?: string }
type Snapshot = {
  target: Target
  status: 'ready' | 'denied' | 'unavailable'
  canEdit: boolean
  views: DatabaseViewDefinition[]
}

export type ViewSharing = {
  status: Snapshot['status'] | 'loading'
  canEdit: boolean
  refresh: () => void
}

const empty: DatabaseViewDefinition[] = []

function denied(error: unknown) {
  return error instanceof RecordApiError && (error.status === 403 || error.status === 401)
}

/** Shared views never enter the account's local document or its offline queue. */
export function useRepositoryViews(target: Target | null, databaseId: string) {
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const current = snapshot?.target === target ? snapshot : undefined
  const active = useRef<Target | null>(null)
  const reading = useRef<AbortController | null>(null)
  const writing = useRef<Target | null>(null)

  const refresh = useCallback(async () => {
    if (!target || active.current !== target || writing.current === target || reading.current) return
    const controller = new AbortController()
    reading.current = controller
    try {
      const { items, canEdit } = await requestRepoBackend<RepositoryViewList>(target, 'views', {
        signal: controller.signal, cache: 'no-store',
      })
      if (controller.signal.aborted) return
      const incoming = items.map((item) => fromRepositoryView(databaseId, item))
      setSnapshot((previous) => {
        const saved = previous?.target === target ? previous.views : empty
        // Refreshing another member's tab should not reset this tab's draft.
        const views = incoming.map((next) => saved.find((view) =>
          view.id === next.id && view.shared?.revision === next.shared?.revision) ?? next)
        if (previous?.target === target && previous.status === 'ready' && previous.canEdit === canEdit &&
            saved.length === views.length && views.every((v, i) => v === saved[i])) return previous
        return { target, status: 'ready', canEdit, views }
      })
    } catch (error) {
      if (controller.signal.aborted) return
      const blocked = denied(error)
      const missing = error instanceof RecordApiError && error.status === 404
      setSnapshot((previous) => ({
        target, canEdit: false, status: blocked ? 'denied' : 'unavailable',
        views: !blocked && !missing && previous?.target === target ? previous.views : empty,
      }))
    } finally {
      if (reading.current === controller) reading.current = null
    }
  }, [databaseId, target])

  useLayoutEffect(() => {
    if (!target) return
    active.current = target
    const revalidate = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    void refresh()
    const timer = window.setInterval(revalidate, 30_000)
    window.addEventListener('focus', revalidate)
    document.addEventListener('visibilitychange', revalidate)
    return () => {
      active.current = null
      reading.current?.abort()
      reading.current = null
      window.clearInterval(timer)
      window.removeEventListener('focus', revalidate)
      document.removeEventListener('visibilitychange', revalidate)
    }
  }, [refresh, target])

  const write = useCallback(async (
    method: 'POST' | 'PUT' | 'DELETE',
    view: DatabaseViewDefinition,
    definition?: RepositoryView['definition'],
  ) => {
    if (!target || active.current !== target || view.databaseId !== databaseId || !current?.canEdit) {
      throw new Error(t('viewTabs.sharedReadOnly'))
    }
    if (writing.current === target) throw new Error(t('viewTabs.sharedFailed'))
    writing.current = target
    reading.current?.abort()
    reading.current = null
    try {
      const path = method === 'POST' ? 'views' : repositoryViewPath(view)
      const result = await requestRepoBackend<RepositoryView | true>(target, path, {
        method, body: method === 'DELETE' ? undefined : JSON.stringify(definition ?? repositoryViewDefinition(view)),
      })
      if (active.current !== target) return
      const saved = result === true ? undefined : fromRepositoryView(databaseId, result)
      setSnapshot((previous) => {
        if (previous?.target !== target) return previous
        const views = !saved ? previous.views.filter((item) => item.id !== view.id)
          : method === 'POST' ? [...previous.views, saved]
            : previous.views.map((item) => item.id === view.id ? saved : item)
        return { ...previous, views }
      })
      return saved
    } catch (error) {
      const conflict = error instanceof RecordApiError && error.status === 409
      if (conflict || denied(error)) queueMicrotask(() => void refresh())
      throw new Error(t(conflict ? 'viewTabs.sharedConflict' : denied(error)
        ? 'viewTabs.sharedReadOnly' : 'viewTabs.sharedFailed'))
    } finally {
      if (writing.current === target) writing.current = null
    }
  }, [current?.canEdit, databaseId, refresh, target])

  const sharing: ViewSharing | undefined = target
    ? { status: current?.status ?? 'loading', canEdit: current?.canEdit ?? false, refresh }
    : undefined
  return { views: current?.views ?? empty, sharing, write }
}
