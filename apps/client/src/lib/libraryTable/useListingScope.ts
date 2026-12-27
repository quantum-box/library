import { useEffect, useMemo, useState } from 'react'
import type { DatabaseViewFilters } from '../databaseViews/types'
import { isRelative, supportsListing } from '../databaseViews/conditions'
import type { LibraryListFilter, LibraryListView, LibraryProperty } from '../recordsApi'
import type { LibraryTableLayout } from './tableLayout'

export interface PageScope {
  key: string
  localOnly: boolean
  resolved?: string[][]
}

type Request = { filters?: LibraryListFilter[], view?: LibraryListView }

function dayKey() {
  const now = new Date()
  return [now.getFullYear(), now.getMonth(), now.getDate(), now.getTimezoneOffset()].join('/')
}

export function listingRequest(
  filters: DatabaseViewFilters | undefined,
  search: string,
  sort: LibraryTableLayout['sort'],
  fields: LibraryProperty[],
  locale?: string,
): Request {
  const options = Object.entries(filters?.options ?? {})
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
    .map(([propertyId, value]) => ({ propertyId, value }))
  const args: Request = options.length ? { filters: options } : {}
  const { conditions, matchAny } = filters ?? {}
  const view: LibraryListView = {}
  if (conditions?.length) {
    view.conditions = conditions
    if (matchAny) view.matchAny = true
    if (conditions.some(isRelative)) view.offsetMinutes = -new Date().getTimezoneOffset()
  }
  if (search) {
    view.search = search
    const needle = search.normalize('NFKC').toLowerCase()
    const members = fields.find((p) => p.typ === 'Member')?.meta?.options ?? []
    const matches = members.filter((o) =>
      o.name?.normalize('NFKC').toLowerCase().includes(needle)).map((o) => o.id)
    if (matches.length) view.memberMatches = matches
  }
  if (sort) {
    const field = fields.find((p) => sort.id === `property:${p.id}`)
    if (['name', 'updatedAt', 'createdAt'].includes(sort.id) || (field && supportsListing(field))) {
      view.orderBy = sort.id
      if (locale) view.locale = locale
      view.descending = sort.desc
      if (field?.typ === 'Date') view.offsetMinutes = -new Date().getTimezoneOffset()
      if (field?.typ === 'Member') view.memberOrder = field.meta?.options?.map((o) => o.id)
    }
  }
  if (Object.keys(view).length) args.view = view
  return args
}

// View definitions can be reconstructed on every render. Keep the query
// identity tied to actual parameters, including account and date changes.
export function useListingScope(
  filters: DatabaseViewFilters | undefined,
  search: string,
  sort: LibraryTableLayout['sort'],
  fields: LibraryProperty[],
  locale?: string,
) {
  const query = search.trim()
  const [debounced, setDebounced] = useState(query)
  const [day, setDay] = useState(dayKey)
  const [session, setSession] = useState(0)
  const relative = Boolean(filters?.conditions?.some(isRelative))
  const personal = Boolean(filters?.conditions?.some(({ op }) => op === 'me'))
  useEffect(() => {
    if (query === debounced) return
    const timer = window.setTimeout(() => setDebounced(query), query ? 220 : 0)
    return () => window.clearTimeout(timer)
  }, [debounced, query])
  useEffect(() => {
    if (!relative) return
    let timer: number
    const check = () => {
      setDay(dayKey())
      const midnight = new Date()
      midnight.setHours(24, 0, 0, 0)
      window.clearTimeout(timer)
      timer = window.setTimeout(check, Math.max(1000, midnight.getTime() - Date.now() + 250))
    }
    check()
    window.addEventListener('focus', check)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', check)
    }
  }, [relative])
  useEffect(() => {
    if (!personal) return
    const change = () => setSession((n) => n + 1)
    window.addEventListener('library-auth-change', change)
    return () => window.removeEventListener('library-auth-change', change)
  }, [personal])

  const args = listingRequest(filters, query ? debounced : '', sort, fields, locale)
  const key = args.filters || args.view
    ? JSON.stringify([args, relative ? day : undefined, personal ? session : undefined])
    : '[]'
  const request = useMemo<Request | undefined>(() => JSON.parse(key)[0], [key])
  return { filterKey: key, request, typing: Boolean(query && query !== debounced) }
}
