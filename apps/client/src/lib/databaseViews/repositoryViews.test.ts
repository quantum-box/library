import { describe, expect, it } from 'vitest'
import { createNewDatabaseView, databaseViewUrlParam, resolveDatabaseViewFromParam } from './databaseViews'
import { clearDatabaseViewDraft, loadDatabaseViewDraft, saveDatabaseViewDraft } from './drafts'
import { fromRepositoryView, repositoryViewDefinition, repositoryViewPath, repositoryViewUrl, sharedViewCanvas } from './repositoryViews'

const scope = 'org/docs'
const original = createNewDatabaseView(scope, 'list', 2, 'Inbox')
const layout = {
  order: ['due', 'owner'], hidden: ['owner'], widths: { due: 180 },
  showUpdatedAt: false, sort: { id: 'property:due', desc: true },
}
const definition = repositoryViewDefinition(original, { layout })
const shared = fromRepositoryView(scope, { id: 'abc', revision: 2, definition })

describe('repository view settings', () => {
  it('keeps IDs separate, including personal shortcuts for the same type', () => {
    expect(databaseViewUrlParam(shared)).toBe('shared-abc')
    expect(resolveDatabaseViewFromParam([shared], scope, 'list')).toBeUndefined()
    expect(resolveDatabaseViewFromParam([shared, original], scope, 'list')).toBe(original)
    expect(resolveDatabaseViewFromParam([shared, original], scope, 'shared-abc')).toBe(shared)
    expect(repositoryViewPath(shared)).toBe('views/abc?revision=2')
    expect(() => repositoryViewPath(original)).toThrow()
    expect(fromRepositoryView('org/other', { id: 'abc', revision: 2, definition }).id).not.toBe(shared.id)
  })

  it('only links to a shared view, stripping the active page and all transient parameters', () => {
    const url = 'https://example.test/org/docs/data/rec?branch=x&status=done&search=private#secret'
    expect(repositoryViewUrl(shared, url)).toBe('https://example.test/org/docs/data?view=shared-abc')
    expect(repositoryViewUrl(original, url)).toBeNull()
    expect(new URL(repositoryViewUrl(shared, 'tauri://localhost/home')!).protocol).toMatch(/^https?:$/)
  })

  it('sends only saved settings and leaves personal searches and metadata behind', () => {
    const settings = repositoryViewDefinition({
      ...original, filters: { ...original.filters, options: { state: 'review' }, search: 'private' },
    }, { layout })
    expect(settings.filters).toEqual({ options: { state: 'review' }, labels: [] })
    expect(settings.filters).not.toHaveProperty('search')
    for (const key of ['id', 'databaseId', 'workflowCanvasKey', 'createdAt', 'updatedAt', 'order']) {
      expect(settings).not.toHaveProperty(key)
    }
    expect(settings.visibleProperties).toContain('updatedAt')
    expect(repositoryViewDefinition(shared)).toEqual(definition)
    expect(shared.shared?.layout).toEqual(layout)
    expect(shared.filters.search).toBe('')
  })

  it('retains only explicit node and edge fields, discarding record contents and UI state', () => {
    const canvas = sharedViewCanvas({
      selectedTemplateId: 'tree',
      nodes: ['1', '2'].map((id) => ({
        id, recordId: 'r' + id, templateId: 'tree', position: { x: 3, y: 8 },
        recordSnapshot: { id, title: 'private', description: 'private', identifier: 'private', priority: 'high', status: 'todo' },
      })),
      edges: [
        { id: 'edge', source: '1', target: '2', label: 'Related', selected: true, data: { title: 'private' } },
        { id: 'dangling', source: '1', target: 'missing' },
      ],
    })
    expect(canvas.nodes[0]).toEqual({ id: '1', recordId: 'r1', templateId: 'tree', position: { x: 3, y: 8 } })
    expect(canvas.edges).toEqual([{ id: 'edge', source: '1', target: '2', label: 'Related' }])
    expect(JSON.stringify(canvas)).not.toMatch(/private|recordSnapshot/)
  })

  it('keeps the original revision on a draft after another editor saves', () => {
    const pending = { ...shared, shared: { revision: 2, layout: { ...layout, hidden: [] } } }
    saveDatabaseViewDraft(pending)
    try {
      const updated = fromRepositoryView(scope, { id: 'abc', revision: 3, definition: { ...definition, name: 'Renamed' } })
      const draft = loadDatabaseViewDraft(updated)
      expect(draft?.name).toBe('Renamed')
      expect(draft?.shared).toEqual(pending.shared)
      expect(draft && repositoryViewPath(draft)).toBe('views/abc?revision=2')
      expect(loadDatabaseViewDraft(original)).toBeNull()
    } finally {
      clearDatabaseViewDraft(shared)
    }
  })
})
