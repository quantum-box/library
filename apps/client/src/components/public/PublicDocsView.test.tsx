import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    params,
    ...props
  }: {
    children: ReactNode
    params?: { dataId?: string }
  }) => (
    <a {...props} href={params?.dataId ? `#${params.dataId}` : '#index'}>
      {children}
    </a>
  ),
}))
const mocks = vi.hoisted(() => ({
  fetchLibraryRepositoryProfile: vi.fn(),
  fetchLibraryRepoTableData: vi.fn(),
  fetchAllLibraryRepoTableData: vi.fn(),
  fetchLibraryDataDetail: vi.fn(),
  editor: vi.fn(),
}))
vi.mock('../../lib/recordsApi', async (original) => ({
  ...(await original<typeof import('../../lib/recordsApi')>()),
  ...mocks,
}))
vi.mock('../RecordBodyEditor', () => ({
  RecordBodyEditor: (props: { value: string; editable: boolean }) => {
    mocks.editor(props)
    return (
      <div>
        <h2>Introduction</h2>
        {props.value}
      </div>
    )
  },
}))
import { PublicDocsView } from './PublicDocsView'
import { RecordApiError } from '../../lib/recordsApi'
const profile = {
  id: 'repo-1',
  name: 'Documentation',
  username: 'docs',
  orgUsername: 'acme',
  description: 'A public guide',
  isPublic: true,
}
const item = {
  id: 'first',
  name: 'First article',
  propertyData: [{ propertyId: 'body', value: { markdown: 'Hello reader' } }],
}
const properties = [{ id: 'body', name: 'Body', typ: 'Markdown', meta: null }]
beforeEach(() => {
  vi.clearAllMocks()
  mocks.fetchLibraryRepositoryProfile.mockResolvedValue(profile)
  mocks.fetchLibraryRepoTableData.mockResolvedValue({
    items: [item],
    properties,
    nextPage: null,
  })
  mocks.fetchLibraryDataDetail.mockResolvedValue({ item, properties })
})
async function open(dataId?: string) {
  const view = render(
    <PublicDocsView organization="acme" repository="docs" dataId={dataId} />,
  )
  await act(async () => {})
  return view
}
describe('public docs reader', () => {
  it('reads the index anonymously, filters articles and preserves paging', async () => {
    mocks.fetchLibraryRepoTableData
      .mockResolvedValueOnce({ items: [item], properties, nextPage: 2 })
      .mockResolvedValueOnce({
        items: [{ ...item, id: 'second', name: 'Second article' }],
        properties,
        nextPage: null,
      })
    await open()
    expect(mocks.fetchLibraryRepoTableData).toHaveBeenCalledWith(
      { org: 'acme', repo: 'docs', anonymous: true },
      undefined,
    )
    await act(async () => {
      fireEvent.click(screen.getByText('Load more'))
    })
    expect(screen.getAllByText('Second article')).toHaveLength(2)
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Second' },
    })
    expect(screen.queryByText('First article')).toBeNull()
  })
  it('locks the body and builds a heading navigation from rendered content', async () => {
    await open('first')
    expect(mocks.editor).toHaveBeenCalledWith(
      expect.objectContaining({ editable: false, theme: 'light', value: 'Hello reader' }),
    )
    expect(mocks.fetchLibraryDataDetail).toHaveBeenCalledWith('first', {
      org: 'acme',
      repo: 'docs',
      anonymous: true,
    })
    expect(screen.getByRole('link', { name: 'Introduction' })).toHaveAttribute(
      'href',
      '#docs-section-0',
    )
  })

  it.each(['Select', 'MultiSelect'])('groups %s values in option order and keeps unassigned articles', async (typ) => {
    mocks.fetchLibraryRepositoryProfile.mockResolvedValue({ ...profile, publicDocsNavigationPropertyId: 'topic' })
    mocks.fetchAllLibraryRepoTableData.mockResolvedValue({
      items: [
        { ...item, propertyData: [{ propertyId: 'topic', value: typ === 'Select'
          ? { optionId: 'staff' }
          : { optionIds: ['staff', 'store', 'staff', 'removed'] } }] },
        { id: 'second', name: 'Store hours', propertyData: [{ propertyId: 'topic', value: typ === 'Select'
          ? { optionId: 'store' }
          : { optionIds: ['store'] } }] },
        { id: 'other', name: 'Other article', propertyData: [] },
      ],
      properties: [{ id: 'topic', name: 'Topic', typ, meta: { options: [
        { id: 'store', name: 'Store' }, { id: 'staff', name: 'Staff' }, { id: 'empty', name: 'Empty' },
      ] } }],
    })
    await open('first')
    expect(mocks.fetchAllLibraryRepoTableData).toHaveBeenCalledWith(
      { org: 'acme', repo: 'docs', anonymous: true }, { navigationOnly: true },
    )
    const sidebar = within(screen.getByRole('navigation', { name: 'Articles' }))
    expect(sidebar.getAllByRole('button').map((button) => button.textContent))
      .toEqual(['Store', 'Staff', 'Other articles'])
    expect(sidebar.getByRole('button', { name: 'Staff' })).toHaveAttribute('aria-expanded', 'true')
    expect(sidebar.getAllByRole('link', { name: 'First article' })).toHaveLength(typ === 'Select' ? 1 : 2)
    fireEvent.click(sidebar.getByRole('button', { name: 'Other articles' }))
    expect(sidebar.getByRole('link', { name: 'Other article' })).toBeVisible()

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'First' } })
    expect(sidebar.getAllByRole('link', { name: 'First article' })).toHaveLength(1)
  })

  it('opens the configured Parent branch for a direct article URL and keeps orphans reachable', async () => {
    mocks.fetchLibraryRepositoryProfile.mockResolvedValue({ ...profile, publicDocsNavigationPropertyId: 'parent' })
    const page = (id: string, name: string, parent: string) => ({
      id, name, propertyData: [{ propertyId: 'parent', value: { dataIds: [parent] } }],
    })
    mocks.fetchAllLibraryRepoTableData.mockResolvedValue({
      items: [page('child', 'Child', 'middle'), page('top', 'Root page', ''), page('middle', 'Middle page', 'top'),
        page('orphan', 'Orphan', 'missing'), page('cycle-a', 'Cycle A', 'cycle-b'), page('cycle-b', 'Cycle B', 'cycle-a')],
      properties: [{ id: 'parent', name: 'Parent', typ: 'Parent' }],
    })
    await open('child')
    const sidebar = within(screen.getByRole('navigation', { name: 'Articles' }))
    expect(sidebar.getByRole('button', { name: 'Child pages of Root page' })).toHaveAttribute('aria-expanded', 'true')
    expect(sidebar.getByRole('button', { name: 'Child pages of Middle page' })).toHaveAttribute('aria-expanded', 'true')
    expect(sidebar.getByRole('link', { name: 'Child' })).toHaveAttribute('aria-current', 'page')
    expect(sidebar.getByRole('link', { name: 'Orphan' })).toBeVisible()
    fireEvent.click(sidebar.getByRole('button', { name: 'Child pages of Cycle A' }))
    expect(sidebar.getByRole('link', { name: 'Cycle B' })).toBeVisible()
  })
  it('never reads data for private repositories', async () => {
    mocks.fetchLibraryRepositoryProfile.mockResolvedValue({
      ...profile,
      isPublic: false,
    })
    await open('first')
    expect(screen.getByTestId('public-repository-private')).toBeTruthy()
    expect(mocks.fetchLibraryRepoTableData).not.toHaveBeenCalled()
    expect(mocks.fetchLibraryDataDetail).not.toHaveBeenCalled()
  })
  it.each([
    [403, 'public-repository-private'],
    [404, 'public-repository-missing'],
  ])('explains a %i from the repository read without reading its data', async (status, state) => {
    mocks.fetchLibraryRepositoryProfile.mockRejectedValue(new RecordApiError('request failed', status))
    await open()
    expect(screen.getByTestId(state)).toBeInTheDocument()
    expect(mocks.fetchLibraryRepoTableData).not.toHaveBeenCalled()
  })
  it('removes the previous repo body immediately when navigating to a private repo', async () => {
    const view = await open('first')
    mocks.fetchLibraryRepositoryProfile.mockResolvedValue({
      ...profile,
      isPublic: false,
    })
    view.rerender(
      <PublicDocsView
        organization="acme"
        repository="internal"
        dataId="first"
      />,
    )
    expect(screen.queryByText('Hello reader')).toBeNull()
    await act(async () => {})
    expect(screen.getByTestId('public-repository-private')).toBeTruthy()
    expect(mocks.fetchLibraryDataDetail).toHaveBeenCalledTimes(1)
  })
  it('shows an explicit missing article state for a direct link', async () => {
    mocks.fetchLibraryDataDetail.mockRejectedValue(
      new RecordApiError('missing', 404),
    )
    await open('unknown')
    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeTruthy()
  })
  it('shows list failures and a working retry in the overview', async () => {
    mocks.fetchLibraryRepoTableData.mockRejectedValueOnce(new Error('offline'))
    await open()
    const main = within(screen.getByRole('main'))
    expect(main.getByRole('alert')).toBeTruthy()
    await act(async () => {
      fireEvent.click(main.getByRole('button', { name: 'Try again' }))
    })
    expect(main.queryByRole('alert')).toBeNull()
    expect(main.getByRole('link', { name: 'First article' })).toBeTruthy()
  })
  it('keeps legacy HTML sandboxed and navigates its source headings', async () => {
    mocks.fetchLibraryDataDetail.mockResolvedValue({
      item: {
        ...item,
        propertyData: [
          {
            propertyId: 'body',
            value: { html: '<h2>Legacy section</h2><p>Body</p>' },
          },
        ],
      },
      properties: [{ ...properties[0], typ: 'Html' }],
    })
    const view = await open('first')
    const frame = view.container.querySelector('iframe')!
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
    expect(frame.srcdoc).toContain('id="docs-section-0"')
    const post = vi.spyOn(frame.contentWindow!, 'postMessage')
    fireEvent.click(screen.getByRole('link', { name: 'Legacy section' }))
    expect(post).toHaveBeenCalledWith(
      { type: 'library-docs-scroll', id: 'docs-section-0' },
      '*',
    )
    expect(mocks.editor).not.toHaveBeenCalled()
  })
  it('uses the visible fallbacks in the browser title', async () => {
    mocks.fetchLibraryRepositoryProfile.mockResolvedValue({
      ...profile,
      name: '',
    })
    mocks.fetchLibraryDataDetail.mockResolvedValue({
      item: { ...item, name: '' },
      properties,
    })
    await open('first')
    expect(document.title).toBe('Untitled · docs')
  })
})
