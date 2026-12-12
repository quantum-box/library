import { describe, expect, it } from 'vitest'
import { RepositorySessions, sameRevisions } from './repositorySession'

describe('repository navigation and pending edits', () => {
  it('keeps a typed title per view and warns before losing it, including after navigating away', () => {
    const sessions = new RepositorySessions()
    const session = sessions.get('a/b')
    session.setDraft('main', '')
    expect(session.hasChanges()).toBe(false)
    session.setDraft('main', 'Unsubmitted title')
    expect(sessions.get('a/b').draft('main')).toBe('Unsubmitted title')
    expect(session.draft('alternate')).toBeNull()
    expect(sessions.get('b/c').draft('main')).toBeNull()
    const event = new Event('beforeunload', { cancelable: true })
    sessions.beforeUnload(event as BeforeUnloadEvent)
    expect(event.defaultPrevented).toBe(true)
    session.setDraft('main', null)
    expect(session.hasChanges()).toBe(false)
  })

  it('keeps a failed row only for its signed-in workspace, operator and repository', async () => {
    const sessions = new RepositorySessions()
    const session = sessions.get('a/b', 'current')
    const item = { id: '1', name: 'Before', propertyData: [] }
    session.edits.edit(item, { ...item, name: 'After' }, async () => { throw new Error('rejected') })
    await Promise.resolve()
    expect(sessions.get('a/b', 'current').edits.snapshot().get('1')?.draft.name).toBe('After')
    expect(sessions.get('a/b', 'other').edits.snapshot().size).toBe(0)
    expect(sessions.get('a/c', 'current').edits.snapshot().size).toBe(0)
    expect(new RepositorySessions().get('a/b', 'current').edits.snapshot().size).toBe(0)
    const unloading = () => {
      const event = new Event('beforeunload', { cancelable: true })
      sessions.beforeUnload(event as BeforeUnloadEvent)
      return event.defaultPrevented
    }
    expect(unloading()).toBe(true)
    session.edits.discard('1')
    expect(unloading()).toBe(false)
  })

  it('ignores reordered projections but recognizes other edits and deletions', () => {
    const known = new Map([['a', '1'], ['b', '2']])
    expect(sameRevisions(known, new Map([['b', '2'], ['a', '1']]))).toBe(true)
    expect(sameRevisions(known, new Map([['a', '1'], ['b', '3']]))).toBe(false)
    expect(sameRevisions(known, new Map([['a', '1']]))).toBe(false)
  })
})
