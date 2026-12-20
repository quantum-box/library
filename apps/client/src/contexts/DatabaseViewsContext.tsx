/* eslint-disable react-refresh/only-export-components */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import * as Y from 'yjs'
import { useWorkspaceDatabases } from './DatabasesContext'
import { getSyncedWorkflowCanvas, saveSyncedWorkflowCanvas } from '../lib/workflows/workflowSync'
import {
  databaseViewsArray,
  idbSynced,
  initialSyncReady,
  ydoc,
} from '../lib/yjs/yjsProvider'
import {
  ALL_DATABASES_ID,
  createNewDatabaseView,
  getDefaultDatabaseViews,
  getDatabaseViewScopeId,
  normalizeDatabaseView,
  writeDatabaseViewToYMap,
  ymapToDatabaseView,
} from '../lib/databaseViews/databaseViews'
import type { DatabaseViewDefinition, DatabaseViewType } from '../lib/databaseViews/types'

interface DatabaseViewsContextValue {
  ready: boolean
  views: DatabaseViewDefinition[]
  getViewsForDatabase: (databaseId: string | undefined) => DatabaseViewDefinition[]
  createDatabaseView: (
    databaseId: string | undefined,
    type: DatabaseViewType,
    name?: string
  ) => DatabaseViewDefinition
  updateDatabaseView: (view: DatabaseViewDefinition) => void
  renameDatabaseView: (viewId: string, name: string) => void
  duplicateDatabaseView: (view: DatabaseViewDefinition, name: string) => DatabaseViewDefinition
  deleteDatabaseView: (view: DatabaseViewDefinition) => void
}

const DatabaseViewsContext = createContext<DatabaseViewsContextValue | null>(null)

// The records document belongs to one account in one workspace. A repository
// selects a subset of these personal views, even for a shared repository.
function snapshotDatabaseViews(): DatabaseViewDefinition[] {
  const result = new Map<string, DatabaseViewDefinition>()
  databaseViewsArray.forEach((ymap) => {
    const view = ymapToDatabaseView(ymap)
    if (view.id && view.databaseId) result.set(view.id, view)
  })
  return [...result.values()]
}

function findYView(id: string): Y.Map<string> | null {
  for (let i = 0; i < databaseViewsArray.length; i++) {
    const ymap = databaseViewsArray.get(i)
    if (ymap.get('id') === id) return ymap
  }
  return null
}

function removeDuplicateYDatabaseViews(id: string, keep: Y.Map<string>) {
  for (let i = databaseViewsArray.length - 1; i >= 0; i--) {
    const ymap = databaseViewsArray.get(i)
    if (ymap !== keep && ymap.get('id') === id) {
      databaseViewsArray.delete(i, 1)
    }
  }
}

function upsertYDatabaseView(view: DatabaseViewDefinition) {
  if (view.shared) throw new TypeError('Cannot save a repository view in a personal document')
  const normalized = normalizeDatabaseView(view)
  const existing = findYView(normalized.id)
  if (existing) {
    writeDatabaseViewToYMap(existing, normalized)
    removeDuplicateYDatabaseViews(normalized.id, existing)
    return
  }

  const ymap = new Y.Map<string>()
  writeDatabaseViewToYMap(ymap, normalized)
  databaseViewsArray.push([ymap])
}

/**
 * Seed the default views a database does not have yet.
 *
 * Runs whenever the database list changes. Writing a default over a view that
 * already exists put the seed's settings back over the user's edits and, in the
 * sync log, added another full copy of every default view each time.
 *
 * An existing default still has its duplicates removed: two clients that seed
 * the same missing default before seeing each other's update leave two maps
 * with one id, and deleting the view would otherwise leave the other behind.
 */
function ensureDefaultViewsForDatabase(databaseId: string) {
  for (const view of getDefaultDatabaseViews(databaseId)) {
    const existing = findYView(view.id)
    if (existing) {
      removeDuplicateYDatabaseViews(view.id, existing)
    } else {
      upsertYDatabaseView(view)
    }
  }
}

function removeYDatabaseView(viewId: string) {
  for (let i = 0; i < databaseViewsArray.length; i++) {
    if (databaseViewsArray.get(i).get('id') === viewId) {
      databaseViewsArray.delete(i, 1)
      return
    }
  }
}

function byDatabaseAndOrder(a: DatabaseViewDefinition, b: DatabaseViewDefinition) {
  if (a.databaseId !== b.databaseId) return a.databaseId.localeCompare(b.databaseId)
  if (a.order !== b.order) return a.order - b.order
  return a.createdAt.localeCompare(b.createdAt)
}

export function DatabaseViewsProvider({ children }: { children: ReactNode }) {
  const { databases } = useWorkspaceDatabases()
  const [views, setViews] = useState<DatabaseViewDefinition[]>([])
  const [ready, setReady] = useState(false)
  const [initialSyncComplete, setInitialSyncComplete] = useState(false)

  const refreshViews = useCallback(() => {
    setViews(snapshotDatabaseViews().sort(byDatabaseAndOrder))
  }, [])

  useEffect(() => {
    let rafId: number | null = null
    let unmounted = false
    let observing = false

    function updateSnapshot() {
      if (unmounted) return
      if (rafId !== null) cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => {
        rafId = null
        if (!unmounted) setViews(snapshotDatabaseViews().sort(byDatabaseAndOrder))
      })
    }

    idbSynced.then(() => {
      if (unmounted) return
      setReady(true)
      refreshViews()
      databaseViewsArray.observeDeep(updateSnapshot)
      observing = true
    })

    return () => {
      unmounted = true
      if (rafId !== null) cancelAnimationFrame(rafId)
      if (observing) databaseViewsArray.unobserveDeep(updateSnapshot)
    }
  }, [refreshViews])

  useEffect(() => {
    let unmounted = false
    initialSyncReady.then(() => {
      if (unmounted) return
      // Resolve deep links against the incoming views before marking the
      // route ready. The observer normally batches updates to a later frame.
      refreshViews()
      setInitialSyncComplete(true)
    })
    return () => {
      unmounted = true
    }
  }, [refreshViews])

  useEffect(() => {
    // Display the locally persisted views immediately, but wait for the first
    // server state before seeding defaults so an uncached device does not
    // mistake a not-yet-arrived custom view for a missing one.
    if (!ready || !initialSyncComplete) return
    const databaseIds = [ALL_DATABASES_ID, ...databases.map((database) => database.id)]
    ydoc.transact(() => {
      databaseIds.forEach(ensureDefaultViewsForDatabase)
    })
    const rafId = requestAnimationFrame(refreshViews)
    return () => cancelAnimationFrame(rafId)
  }, [databases, initialSyncComplete, ready, refreshViews])

  const getViewsForDatabase = useCallback(
    (databaseId: string | undefined) => {
      const scopedDatabaseId = getDatabaseViewScopeId(databaseId)
      const scopedViews = views
        .filter((view) => view.databaseId === scopedDatabaseId)
        .sort(byDatabaseAndOrder)
      return scopedViews.length > 0 ? scopedViews : getDefaultDatabaseViews(scopedDatabaseId)
    },
    [views]
  )

  const createDatabaseView = useCallback(
    (databaseId: string | undefined, type: DatabaseViewType, name?: string) => {
      const scopedDatabaseId = getDatabaseViewScopeId(databaseId)
      const existing = getViewsForDatabase(scopedDatabaseId)
      const view = createNewDatabaseView(scopedDatabaseId, type, existing.length, name)
      ydoc.transact(() => upsertYDatabaseView(view))
      refreshViews()
      return view
    },
    [getViewsForDatabase, refreshViews]
  )

  const updateDatabaseView = useCallback((view: DatabaseViewDefinition) => {
    ydoc.transact(() => {
      upsertYDatabaseView({ ...view, updatedAt: new Date().toISOString() })
    })
    refreshViews()
  }, [refreshViews])

  const renameDatabaseView = useCallback(
    (viewId: string, name: string) => {
      const view = views.find((candidate) => candidate.id === viewId)
      const trimmedName = name.trim()
      if (!view || !trimmedName) return
      updateDatabaseView({ ...view, name: trimmedName })
    },
    [updateDatabaseView, views]
  )

  const duplicateDatabaseView = useCallback(
    (view: DatabaseViewDefinition, name: string) => {
      const existing = getViewsForDatabase(view.databaseId)
      const duplicate = createNewDatabaseView(view.databaseId, view.type, existing.length, name)
      const nextView: DatabaseViewDefinition = {
        ...duplicate,
        filters: view.filters,
        sorting: view.sorting,
        visibleProperties: view.visibleProperties,
        board: view.board,
        timeline: view.timeline,
      }

      ydoc.transact(() => {
        if (view.type === 'workflow') {
          const canvas = view.shared ? view.shared.canvas : getSyncedWorkflowCanvas(view.workflowCanvasKey)
          if (canvas) saveSyncedWorkflowCanvas({ ...canvas, databaseId: nextView.workflowCanvasKey })
        }
        upsertYDatabaseView(nextView)
      })
      refreshViews()
      return nextView
    },
    [getViewsForDatabase, refreshViews]
  )

  const deleteDatabaseView = useCallback(
    (view: DatabaseViewDefinition) => {
      const existing = getViewsForDatabase(view.databaseId)
      if (existing.length <= 1) return
      ydoc.transact(() => removeYDatabaseView(view.id))
      refreshViews()
    },
    [getViewsForDatabase, refreshViews]
  )

  const value = useMemo(
    () => ({
      ready: ready && initialSyncComplete,
      views,
      getViewsForDatabase,
      createDatabaseView,
      updateDatabaseView,
      renameDatabaseView,
      duplicateDatabaseView,
      deleteDatabaseView,
    }),
    [
      createDatabaseView,
      deleteDatabaseView,
      duplicateDatabaseView,
      getViewsForDatabase,
      initialSyncComplete,
      ready,
      renameDatabaseView,
      updateDatabaseView,
      views,
    ]
  )

  return (
    <DatabaseViewsContext.Provider value={value}>{children}</DatabaseViewsContext.Provider>
  )
}

export function useDatabaseViews() {
  const context = useContext(DatabaseViewsContext)
  if (!context) {
    throw new Error('useDatabaseViews must be used within DatabaseViewsProvider')
  }
  return context
}
