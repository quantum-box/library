import { useEffect, useState } from 'react'
import { fetchRecordLinks, fetchRepoFeatures, type RecordLink } from '../recordsApi'
import type { LibraryRepoTarget } from '../libraryTable/libraryDataCrud'

/** Ten pages of a hundred. More links than this stay in the repository table. */
const MAX_PAGES = 10

const released = new Map<string, Promise<boolean>>()

/** Asked once per organization while the app is open. A failed read is not
 * remembered, and reads as off. */
function linkedRecordsReleased(target: LibraryRepoTarget) {
  const key = `${target.operatorId ?? ''}/${target.org}`
  let answer = released.get(key)
  if (!answer) {
    answer = fetchRepoFeatures(target)
      .then((features) => features.linkedRecords === true)
      .catch(() => {
        released.delete(key)
        return false
      })
    released.set(key, answer)
  }
  return answer
}

export function resetLinkedRecordsReleaseForTests() {
  released.clear()
}

async function fetchAllLinks(target: LibraryRepoTarget, dataId: string, signal: AbortSignal) {
  const links: RecordLink[] = []
  let cursor: string | undefined
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await fetchRecordLinks(target, dataId, cursor, signal, true)
    links.push(...result.items)
    if (!result.nextCursor) return { links, truncated: false }
    cursor = result.nextCursor
  }
  return { links, truncated: true }
}

export interface LinkedRecordsState {
  links: RecordLink[]
  /** True when there are more links than were loaded. */
  truncated: boolean
}

/**
 * Every record linked to `dataId`, in both directions, when the organization
 * has the feature. `undefined` while off, unknown or loading.
 */
export function useLinkedRecords(
  target: LibraryRepoTarget | undefined,
  dataId: string,
  recordVersion: string | undefined,
): LinkedRecordsState | undefined {
  const [state, setState] = useState<LinkedRecordsState & { dataId: string }>()
  useEffect(() => {
    if (!target) return
    const controller = new AbortController()
    void (async () => {
      if (!await linkedRecordsReleased(target) || controller.signal.aborted) return
      const result = await fetchAllLinks(target, dataId, controller.signal)
      if (!controller.signal.aborted) setState({ ...result, dataId })
    })().catch(() => {
      // The properties stay usable. "Related records" reports read errors.
      if (!controller.signal.aborted) setState(undefined)
    })
    return () => controller.abort()
  }, [target, dataId, recordVersion])
  return target && state?.dataId === dataId ? state : undefined
}
