import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ThemeProvider } from '../contexts/ThemeContext'
import { readRepositoryNotebook, saveRepositoryNotebook } from '../lib/recordsApi'
import { ExternalRepositoryView } from './ExternalRepositoryView'
import './notebook/NotebookPreview'
import './notebook/RepositoryNotebookEditor'
import './desktop/LocalMarkdownEditor'

// The section tabs look up the public docs on their own; keep that out of the ordered replies.
vi.mock('./public/PublicDocsActions', () => ({ PublicDocsActions: () => null }))

const invoke = vi.fn()
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }))
const path = 'docs/売上 + #1.IPYNB'
const head = '1'.repeat(40)
const files = { head, paths: ['intro.md'], notebooks: [path] }
const notebook = {
  language: 'python',
  cells: [
    {
      cell_type: 'markdown',
      source: ['# Results', '![chart](attachment:chart.png)', '![remote](https://example.org/tracker)', '~~~python\nprint(1)\n~~~'].join('\n\n'),
      attachments: { 'chart.png': { kind: 'png', value: 'iVBORw==' } },
    },
    { cell_type: 'raw', source: '<script>alert(1)</script>' },
    {
      cell_type: 'code', source: '6 * 7', execution_count: 3,
      outputs: {
        outputs: [{ kind: 'text', value: '42' }, { kind: 'jpeg', value: '/9j/photo' }],
        failed: false, truncated: false, unsupported: true,
      },
    },
  ],
}

const request = vi.fn<typeof fetch>()

function repository(anonymous = false, history = createMemoryHistory({ initialEntries: ['/team/research'] })) {
  const root = createRootRoute()
  const repo = createRoute({
    getParentRoute: () => root,
    path: '/$organization/$repository',
    component: () => (
      <ExternalRepositoryView organization="team" repository="research" operatorId="tenant" anonymous={anonymous} kind="CLOUDFLARE_ARTIFACTS" />
    ),
  })
  const router = createRouter({ routeTree: root.addChildren([repo]), history })
  return <ThemeProvider><RouterProvider router={router} /></ThemeProvider>
}

beforeEach(() => {
  request.mockReset()
  invoke.mockReset()
  vi.stubGlobal('fetch', request)
  vi.stubGlobal('scrollTo', vi.fn())
  vi.stubGlobal('ResizeObserver', class { observe() {}; unobserve() {}; disconnect() {} })
  vi.stubEnv('VITE_LIBRARY_API_BASE_URL', 'https://library.example.test')
  vi.stubEnv('VITE_LIBRARY_ACCESS_TOKEN', 'user-token')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('requests notebook paths with the signed-in session, renders only saved content, and keeps Markdown editable', async () => {
  request.mockResolvedValueOnce(Response.json(files))
    .mockResolvedValueOnce(Response.json({ head, notebook }))
    .mockResolvedValueOnce(Response.json({ head, markdown: '# Welcome' }))
  render(repository())
  fireEvent.click(await screen.findByRole('treeitem', { name: path }))
  // Opening the first notebook loads the lazy preview and its syntax grammars.
  const book = within(await screen.findByRole('article', { name: 'Jupyter Notebook' }, { timeout: 5_000 }))
  expect(request).toHaveBeenCalledTimes(2)
  expect(String(request.mock.calls[0][0])).toContain('/team/research/markdown?include_notebooks=true')
  const file = new URL(String(request.mock.calls[1][0]))
  expect(file.pathname).toBe('/v1beta/repos/team/research/notebook')
  expect(file.searchParams.get('path')).toBe(path)
  for (const [, init] of request.mock.calls) {
    expect(init).toMatchObject({ headers: { Authorization: 'Bearer user-token', 'x-operator-id': 'tenant' }, cache: 'no-store' })
  }
  expect(book.getByRole('heading', { name: 'Results' })).toBeVisible()
  expect(book.getByText('Saved output')).toBeVisible()
  expect(book.getByText('42')).toBeVisible()
  expect(book.getByText('[3]')).toBeVisible()
  expect(book.getByText('<script>alert(1)</script>')).toBeVisible()
  expect(document.querySelector('article script')).toBeNull()
  expect(book.getAllByRole('img').map((image) => image.getAttribute('src'))).toEqual([
    'data:image/png;base64,iVBORw==', 'data:image/jpeg;base64,/9j/photo',
  ])
  expect(book.getAllByRole('button').every((button) => button.textContent === 'Copy')).toBe(true)
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
  expect(invoke).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('treeitem', { name: 'intro.md' }))
  expect(await screen.findByRole('heading', { name: 'Welcome' })).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
  expect(screen.getByRole('textbox', { name: 'Markdown' })).toHaveValue('# Welcome')
})

it('removes sensitive content when switching to a public view, even with a malformed listing', async () => {
  request.mockResolvedValueOnce(Response.json(files))
    .mockResolvedValueOnce(Response.json({ head, notebook }))
    .mockResolvedValueOnce(Response.json({ ...files, paths: ['intro.md', path] }))
  const { rerender } = render(repository())
  fireEvent.click(await screen.findByRole('treeitem', { name: path }))
  await screen.findByText('42')
  rerender(repository(true))
  expect(screen.queryByText('42')).toBeNull()
  expect(await screen.findByText('intro.md')).toBeVisible()
  expect(screen.queryByRole('treeitem', { name: path })).toBeNull()
  expect(String(request.mock.calls[2][0])).toMatch(/\/markdown$/)
  expect(request.mock.calls[2][1]?.headers).not.toHaveProperty('Authorization')
  const target = { org: 'team', repo: 'research', anonymous: true }
  await expect(readRepositoryNotebook(target, path)).rejects.toMatchObject({ status: 401 })
  await expect(saveRepositoryNotebook(target, { path, expected_head: head, message: 'No', cells: [] })).rejects.toMatchObject({ status: 401 })
  expect(request).toHaveBeenCalledTimes(3)
})

it('rechecks the listing on reload before requesting a previously readable file', async () => {
  request.mockResolvedValueOnce(Response.json(files))
    .mockResolvedValueOnce(Response.json({ head, notebook }))
    .mockResolvedValueOnce(Response.json({ head, paths: ['intro.md'] }))
  render(repository())
  fireEvent.click(await screen.findByRole('treeitem', { name: path }))
  await screen.findByText('42')
  fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Reload' })).toBeEnabled())
  expect(screen.queryByText('42')).toBeNull()
  expect(screen.queryByRole('treeitem', { name: path })).toBeNull()
  expect(request).toHaveBeenCalledTimes(3)
})

it.each([401, 403])('clears the listing and previous output after a %i file response', async (status) => {
  request.mockResolvedValueOnce(Response.json(files))
    .mockResolvedValueOnce(Response.json({ head, notebook }))
    .mockResolvedValueOnce(Response.json({}, { status }))
  render(repository())
  fireEvent.click(await screen.findByRole('treeitem', { name: path }))
  await screen.findByText('42')
  fireEvent.click(screen.getByRole('treeitem', { name: path }))
  expect(await screen.findByRole('alert')).toBeVisible()
  expect(screen.queryByText('42')).toBeNull()
  expect(screen.queryByRole('treeitem', { name: path })).toBeNull()
})

it('shows a notebook-specific error and allows a different file to be opened', async () => {
  request.mockResolvedValueOnce(Response.json(files))
    .mockResolvedValueOnce(Response.json({}, { status: 400 }))
    .mockResolvedValueOnce(Response.json({ head, markdown: '# Guide' }))
  render(repository())
  fireEvent.click(await screen.findByRole('treeitem', { name: path }))
  expect(await screen.findByRole('alert')).toHaveTextContent('nbformat 4')
  fireEvent.click(screen.getByRole('treeitem', { name: 'intro.md' }))
  expect(await screen.findByRole('heading', { name: 'Guide' })).toBeVisible()
  expect(screen.queryByRole('alert')).toBeNull()
})

const button = (name: string) => screen.getByRole('button', { name })
const item = (name: string) => screen.getByRole('treeitem', { name })
const dialog = () => within(screen.getByRole('dialog'))

it('follows relative links across folders and reveals the target, including a cell past the first page', async () => {
  const source = 'topics/algebra/contents.ipynb'
  const target = 'notes/lesson 1.ipynb'
  const contents = {
    language: null, cells: [{ cell_type: 'markdown', source: [
      '# Contents',
      '<details><summary>Exercises</summary>',
      '[Lesson](../../notes/lesson%201.ipynb#cell-id=example)',
      '[Not here](../missing.ipynb)',
      '[Web](https://example.org/notes/lesson.ipynb)',
      '</details>',
    ].join('\n\n') }],
  }
  const lesson = {
    language: null, cells: [
      { cell_type: 'markdown', id: 'intro', source: '# Lesson' },
      ...Array.from({ length: 40 }, () => ({ cell_type: 'raw', source: 'More' })),
      { cell_type: 'markdown', id: 'example', source: '## Worked example\n\n[Top](#cell-id=intro)' },
    ],
  }
  request.mockResolvedValueOnce(Response.json({ head, paths: [], notebooks: [source, target] }))
    .mockResolvedValueOnce(Response.json({ head, notebook: contents }))
    .mockResolvedValueOnce(Response.json({ head, notebook: lesson }))
    .mockResolvedValueOnce(Response.json({ head, notebook: contents }))
  const history = createMemoryHistory({ initialEntries: ['/team/research'] })
  render(repository(false, history))
  fireEvent.click(await screen.findByRole('treeitem', { name: 'notes' }))
  const filter = screen.getByRole('textbox', { name: 'Find by name or path' })
  fireEvent.change(filter, { target: { value: 'contents' } })
  fireEvent.click(item(source))
  const summary = (await screen.findByText('Exercises')).closest('summary')!
  expect(summary.closest('details')!.open).toBe(false)
  fireEvent.click(summary)
  const link = await screen.findByRole('link', { name: 'Lesson' })
  expect(link.closest('details')!.open).toBe(true)
  expect(link).toHaveAttribute('href', '/team/research#file=notes%2Flesson+1.ipynb&cell-id=example')
  expect(link).not.toHaveAttribute('target', '_blank')
  expect(screen.getByRole('link', { name: 'Web' })).toHaveAttribute('target', '_blank')
  expect(screen.queryByRole('link', { name: 'Not here' })).toBeNull()
  fireEvent.click(link)
  const example = await screen.findByRole('heading', { name: 'Worked example' })
  expect(example.closest('section')).toHaveFocus()
  expect(screen.queryByRole('heading', { name: 'Lesson' })).toBeNull()
  fireEvent.click(button('Previous'))
  expect(screen.getByRole('heading', { name: 'Lesson' })).toBeVisible()
  expect(filter).toHaveValue('')
  expect(item(target)).toHaveAttribute('aria-selected', 'true')
  expect(new URL(String(request.mock.calls[2][0])).searchParams.get('path')).toBe(target)
  fireEvent.click(screen.getByRole('link', { name: 'Top' }))
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Lesson' }).closest('section')).toHaveFocus())
  expect(request).toHaveBeenCalledTimes(3)
  act(() => history.back())
  expect((await screen.findByRole('heading', { name: 'Worked example' })).closest('section')).toHaveFocus()
  act(() => history.back())
  await screen.findByRole('heading', { name: 'Contents' })
  expect(item(source)).toHaveAttribute('aria-selected', 'true')
  expect(request).toHaveBeenCalledTimes(4)
})

it('links only standalone inline notebook filenames and keeps code and explicit links intact', async () => {
  const markdown = [
    '<details open><summary>Reading <code>example.ipynb</code></summary>',
    'Read `example.ipynb` or `missing.ipynb`.',
    '[`example.ipynb`](https://example.org/source)',
    '~~~\nexample.ipynb\n~~~',
    '~~~python\nexample.ipynb\n~~~',
    '</details>',
  ].join('\n\n')
  request.mockResolvedValueOnce(Response.json({ head, paths: ['intro.md'], notebooks: ['example.ipynb'] }))
    .mockResolvedValueOnce(Response.json({ head, markdown }))
    .mockResolvedValueOnce(Response.json({ head, notebook }))
  render(repository())
  fireEvent.click(await screen.findByRole('treeitem', { name: 'intro.md' }))
  await screen.findByText('missing.ipynb')
  const links = screen.getAllByRole('link', { name: 'example.ipynb' })
  expect(links[0].closest('details')!.open).toBe(true)
  expect(links[0].closest('details')!.querySelector('summary a')).toBeNull()
  expect(links.map(link => link.getAttribute('href'))).toEqual([
    '/team/research#file=example.ipynb', 'https://example.org/source',
  ])
  expect(screen.queryByRole('link', { name: 'missing.ipynb' })).toBeNull()
  fireEvent.click(links[0])
  expect(await screen.findByText('42')).toBeVisible()
})

it('keeps unsaved edits when a notebook link is cancelled, and navigates only on discard', async () => {
  const lesson = { ...notebook, cells: [
    { cell_type: 'markdown', source: '[Contents](../intro.md)' }, ...notebook.cells.slice(1),
  ] }
  request.mockResolvedValueOnce(Response.json(files))
    .mockResolvedValueOnce(Response.json({ head, notebook: lesson, can_edit: true }))
    .mockResolvedValueOnce(Response.json({ head, markdown: '# Start here' }))
  render(repository())
  fireEvent.click(await screen.findByRole('treeitem', { name: path }))
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
  await screen.findByRole('button', { name: 'Edit cell 3' })
  const code = editCode()
  fireEvent.click(screen.getByRole('link', { name: 'Contents' }))
  await screen.findByRole('dialog')
  fireEvent.click(dialog().getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(code).toHaveValue('6 * 8')
  expect(request).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByRole('link', { name: 'Contents' }))
  await screen.findByRole('dialog')
  fireEvent.click(dialog().getByRole('button', { name: 'Discard' }))
  await screen.findByRole('heading', { name: 'Start here' })
  expect(screen.queryByRole('textbox', { name: 'Edit cell 3' })).toBeNull()
  expect(request).toHaveBeenCalledTimes(3)
})

it('protects an edited Markdown file during same-path notebook navigation', async () => {
  const history = createMemoryHistory({ initialEntries: ['/team/research'] })
  request.mockResolvedValueOnce(Response.json(files))
    .mockResolvedValueOnce(Response.json({ head, notebook }))
    .mockResolvedValueOnce(Response.json({ head, markdown: '# Guide' }))
  render(repository(false, history))
  fireEvent.click(await screen.findByRole('treeitem', { name: path }))
  await screen.findByText('42')
  fireEvent.click(item('intro.md'))
  await screen.findByRole('heading', { name: 'Guide' })
  fireEvent.click(button('Edit'))
  const draft = screen.getByRole('textbox', { name: 'Markdown' })
  fireEvent.change(draft, { target: { value: 'My draft' } })
  act(() => history.push('/team/research#file=' + encodeURIComponent(path)))
  await screen.findByRole('dialog')
  fireEvent.click(dialog().getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(draft).toHaveValue('My draft')
  expect(request).toHaveBeenCalledTimes(3)
})

it.each([true, false])('does not fetch hidden notebook URLs or links (anonymous: %s)', async anonymous => {
  const history = createMemoryHistory({ initialEntries: ['/team/research#file=hidden.ipynb&cell-id=a'] })
  request.mockResolvedValueOnce(Response.json({
    head, paths: ['index.md'], notebooks: anonymous ? ['hidden.ipynb'] : [],
  })).mockResolvedValueOnce(Response.json({ head, markdown: '[Hidden](hidden.ipynb)' }))
  render(repository(anonymous, history))
  await screen.findByRole('alert')
  expect(request).toHaveBeenCalledTimes(1)
  fireEvent.click(item('index.md'))
  await screen.findByText('Hidden')
  expect(screen.queryByRole('link', { name: 'Hidden' })).toBeNull()
  expect(request).toHaveBeenCalledTimes(2)
  expect(request.mock.calls.every(([url]) => !String(url).includes('/notebook'))).toBe(true)
})

it('orders folders and files separately, navigates the visible tree, and opens identical names by full path', async () => {
  const first = 'a/part2/notes.md'
  const second = 'a/part10/notes.md'
  request.mockResolvedValueOnce(Response.json({
    head, paths: ['z.md', second, 'a/overview.md', first, 'a/part2/intro.md'], notebooks: ['work/analysis.ipynb'],
  })).mockResolvedValueOnce(Response.json({ head, markdown: '# Part 2' }))
  render(repository())
  const tree = within(await screen.findByRole('tree', { name: 'Files' }))
  expect(tree.getAllByRole('treeitem').map((row) => row.textContent)).toEqual([
    'a', 'part2', 'part10', 'overview.md', 'work', 'analysis.ipynb', 'z.md',
  ])
  expect(item('part2')).toHaveAttribute('aria-expanded', 'false')
  fireEvent.keyDown(item('a'), { key: 'ArrowRight' })
  expect(item('part2')).toHaveFocus()
  fireEvent.keyDown(item('part2'), { key: 'ArrowRight' })
  expect(item(first)).toHaveAttribute('aria-level', '3')
  fireEvent.keyDown(item('part2'), { key: 'ArrowRight' })
  expect(item('a/part2/intro.md')).toHaveFocus()
  fireEvent.keyDown(item('a/part2/intro.md'), { key: 'ArrowDown' })
  expect(item(first)).toHaveFocus()
  fireEvent.keyDown(item(first), { key: 'ArrowLeft' })
  expect(item('part2')).toHaveFocus()
  fireEvent.keyDown(item('part2'), { key: 'End' })
  expect(item('z.md')).toHaveFocus()
  fireEvent.keyDown(item('z.md'), { key: 'Home' })
  expect(item('a')).toHaveFocus()
  fireEvent.click(item('part10'))
  expect(tree.getAllByText('notes.md')).toHaveLength(2)
  expect(request).toHaveBeenCalledTimes(1)
  fireEvent.click(item(first))
  expect(await screen.findByRole('heading', { name: 'Part 2' })).toBeVisible()
  expect(new URL(String(request.mock.calls[1][0])).searchParams.get('path')).toBe(first)
  expect(item(first)).toHaveAttribute('aria-selected', 'true')
  expect(item(second)).toHaveAttribute('aria-selected', 'false')
  fireEvent.click(item('a'))
  expect(tree.queryByText('notes.md')).toBeNull()
  expect(screen.getByText('Part 2')).toBeVisible()
  fireEvent.click(item('a'))
  expect(item('part10')).toHaveAttribute('aria-expanded', 'true')
  expect(item(first)).toHaveAttribute('aria-selected', 'true')
})

it('cancels a slower request when another tree item is opened', async () => {
  let resolve!: (value: Response) => void
  request.mockResolvedValueOnce(Response.json(files))
    .mockReturnValueOnce(new Promise<Response>((deliver) => { resolve = deliver }))
    .mockResolvedValueOnce(Response.json({ head, markdown: '# Current' }))
  render(repository())
  fireEvent.click(await screen.findByRole('treeitem', { name: path }))
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2))
  const signal = request.mock.calls[1][1]?.signal
  expect(signal?.aborted).toBe(false)
  fireEvent.click(item('intro.md'))
  await waitFor(() => expect(signal?.aborted).toBe(true))
  resolve(Response.json({ head, notebook }))
  expect(await screen.findByRole('heading', { name: 'Current' })).toBeVisible()
  expect(item('intro.md')).toHaveAttribute('aria-selected', 'true')
  expect(screen.queryByRole('article', { name: 'Jupyter Notebook' })).toBeNull()
})

it('filters by the whole path without fetching or disturbing the folder state', async () => {
  const book = 'projects/demo/2026-04-01-calculus.ipynb'
  request.mockResolvedValueOnce(Response.json({ head, paths: ['README.md'], notebooks: [book] }))
    .mockResolvedValueOnce(Response.json({ head, notebook }))
  render(repository())
  const search = await screen.findByRole('textbox', { name: 'Find by name or path' })
  fireEvent.click(item('projects'))
  fireEvent.change(search, { target: { value: ' Demo/2026 ' } })
  expect(item('demo')).toHaveAttribute('aria-expanded', 'true')
  expect(item(book)).toHaveAttribute('title', book)
  expect(screen.queryByText('README.md')).toBeNull()
  fireEvent.change(search, { target: { value: 'missing' } })
  expect(screen.getByRole('status')).toHaveTextContent('No matching files')
  fireEvent.keyDown(search, { key: 'Escape' })
  expect(item('projects')).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByRole('treeitem', { name: book })).toBeNull()
  fireEvent.change(search, { target: { value: 'calculus' } })
  fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
  expect(request).toHaveBeenCalledTimes(1)
  fireEvent.keyDown(search, { key: 'Enter' })
  await screen.findByText('42')
  expect(new URL(String(request.mock.calls[1][0])).searchParams.get('path')).toBe(book)
  fireEvent.click(button('Clear search'))
  expect(search).toHaveFocus()
  expect(search).toHaveValue('')
  expect(item('projects')).toHaveAttribute('aria-expanded', 'false')
})

it('reveals a newly created Markdown file inside nested folders and keeps its Git path', async () => {
  const created = 'plans/冬/guide.md'
  const change = { head: '2'.repeat(40), markdown: '# Checklist' }
  const history = createMemoryHistory({ initialEntries: ['/team/research'] })
  // The refreshed tree can arrive before an asynchronous navigation has settled.
  let proceed!: () => void
  history.block({ blockerFn: () => new Promise<boolean>(resolve => { proceed = () => resolve(false) }) })
  request.mockResolvedValueOnce(Response.json(files))
    .mockResolvedValueOnce(Response.json(change))
    .mockResolvedValueOnce(Response.json({ ...files, head: change.head, paths: [...files.paths, created] }))
  render(repository(false, history))
  await screen.findByRole('tree')
  fireEvent.click(button('New Markdown file'))
  fireEvent.change(screen.getByRole('textbox', { name: 'File path' }), { target: { value: created } })
  fireEvent.change(screen.getByRole('textbox', { name: 'Markdown' }), { target: { value: change.markdown } })
  await act(async () => { fireEvent.click(button('Save')) })
  expect(proceed).toBeDefined()
  await act(async () => proceed())
  expect(await screen.findByRole('treeitem', { name: '冬' })).toHaveAttribute('aria-expanded', 'true')
  expect(item(created)).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByRole('heading', { name: 'Checklist' })).toBeVisible()
  expect(history.location.href).toContain('#file=' + encodeURIComponent(created))
  expect(request).toHaveBeenCalledTimes(3)
  expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toMatchObject({ path: created, expected_head: head, create: true })
})

async function editNotebook() {
  request.mockResolvedValueOnce(Response.json(files))
    .mockResolvedValueOnce(Response.json({ head, notebook, can_edit: true }))
  const page = render(repository())
  fireEvent.click(await screen.findByRole('treeitem', { name: path }))
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }, { timeout: 5_000 }))
  await screen.findByRole('button', { name: 'Edit cell 3' }, { timeout: 5_000 })
  return page
}

function editCode(source = '6 * 8') {
  fireEvent.click(button('Edit cell 3'))
  const input = screen.getByRole('textbox', { name: 'Edit cell 3' })
  fireEvent.change(input, { target: { value: source } })
  return input
}

it('reviews cells and commits only ordered source edits to main with the original SHA and session', async () => {
  await editNotebook()
  expect(button('Commit…')).toBeDisabled()
  expect(button('Reload')).toBeDisabled()
  expect(screen.getByRole('treeitem', { name: 'intro.md' })).toBeDisabled()
  expect(button('New Markdown file')).toBeDisabled()
  const input = editCode()
  expect(screen.queryByText('42')).toBeNull()
  expect(screen.getByText(/clear this cell’s previous output/)).toBeVisible()
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
  expect(document.querySelector('[data-jupyter-run]')).toBeNull()
  expect(screen.queryByText('Set up Python execution')).toBeNull()
  fireEvent.click(button('Move cell up'))
  fireEvent.click(button('Code'))
  const added = screen.getByRole('textbox', { name: 'Edit cell 3' })
  fireEvent.change(added, { target: { value: 'print(48)' } })
  fireEvent.keyDown(added, { key: 's', metaKey: true })
  expect(dialog().getByText('Added 1 · Edited 1 · Deleted 0')).toBeVisible()
  expect(dialog().getByText('Cell order changed')).toBeVisible()
  expect(dialog().getByText('Code cells that will lose saved output and execution counts · 1')).toBeVisible()
  expect(dialog().getByText(/11111111/)).toHaveTextContent(path)
  const subject = dialog().getByRole('textbox', { name: 'Commit message' })
  expect(subject).toHaveValue('Update 売上 + #1.IPYNB')
  fireEvent.change(subject, { target: { value: ' ' } })
  expect(button('Commit to main')).toBeDisabled()
  fireEvent.change(subject, { target: { value: '  売上を再計算  ' } })
  fireEvent.click(dialog().getByRole('button', { name: 'Cancel' }))
  expect(added).toHaveValue('print(48)')
  expect(request).toHaveBeenCalledTimes(2)
  fireEvent.click(button('Commit…'))
  const updated = {
    ...notebook, cells: [notebook.cells[0],
      ...['6 * 8', 'print(48)'].map((source) => ({ cell_type: 'code', source, execution_count: null,
        outputs: { outputs: [], failed: false, truncated: false, unsupported: false } })),
      notebook.cells[1]],
  }
  const next = 'b'.repeat(40)
  request.mockResolvedValueOnce(Response.json({ head: next, notebook: updated, can_edit: true }))
  fireEvent.click(button('Commit to main'))
  expect(await screen.findByText('Committed bbbbbbbb to main.')).toBeVisible()
  const [url, init] = request.mock.calls[2]
  expect(String(url)).toBe('https://library.example.test/v1beta/repos/team/research/notebook')
  expect(init).toMatchObject({ method: 'PUT', cache: 'no-store',
    headers: { Authorization: 'Bearer user-token', 'x-operator-id': 'tenant', 'content-type': 'application/json' } })
  expect(JSON.parse(String(init?.body))).toEqual({ path, expected_head: head, message: '売上を再計算',
    cells: [{ kind: 'existing', index: 0 }, { kind: 'existing', index: 2, source: '6 * 8' },
      { kind: 'code', source: 'print(48)' }, { kind: 'existing', index: 1 }] })
  expect(screen.queryByText('42')).toBeNull()
  expect(screen.getByRole('article')).toHaveTextContent('print(48)')
  expect(button('Reload')).toBeEnabled()
  expect(invoke).not.toHaveBeenCalled()
  fireEvent.click(button('Edit'))
  fireEvent.click(await screen.findByRole('button', { name: 'Edit cell 3' }))
  expect(screen.getByRole('textbox', { name: 'Edit cell 3' })).toHaveValue('print(48)')
  fireEvent.click(button('Delete cell'))
  fireEvent.click(dialog().getByRole('button', { name: 'Delete' }))
  fireEvent.click(button('Commit…'))
  expect(dialog().getByText('Added 0 · Edited 0 · Deleted 1')).toBeVisible()
  expect(dialog().queryByText(/lose saved output/)).toBeNull()
  request.mockResolvedValueOnce(Response.json({ head: 'c'.repeat(40), notebook, can_edit: false }))
  fireEvent.click(button('Commit to main'))
  await screen.findByText('Committed cccccccc to main.')
  expect(JSON.parse(String(request.mock.calls[3][1]?.body))).toMatchObject({ expected_head: next,
    cells: [0, 1, 3].map((index) => ({ kind: 'existing', index })) })
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
})

it('uses BlockNote for existing and new Markdown cells and never sends outputs or attachments', async () => {
  vi.stubGlobal('ClipboardEvent', Event)
  await editNotebook()
  fireEvent.click(button('Edit cell 1'))
  expect(await screen.findByRole('textbox', { name: 'Edit cell 1' }, { timeout: 5_000 })).toHaveClass('bn-editor')
  expect(document.querySelector('img[src^="https://example.org"]')).toBeNull()
  fireEvent.click(button('Markdown source'))
  fireEvent.change(screen.getByRole('textbox', { name: 'Edit cell 1' }), { target: { value: '# Sales' } })
  fireEvent.click(button('Markdown'))
  const blocks = await screen.findByRole('textbox', { name: 'Edit cell 2' })
  expect(blocks).toHaveClass('bn-editor')
  fireEvent.paste(blocks, { clipboardData: { types: ['text/markdown'], getData: () => '**利益**', files: [] } })
  await waitFor(() => expect(blocks).toHaveTextContent('利益'))
  fireEvent.keyDown(blocks, { key: 's', ctrlKey: true })
  expect(request).toHaveBeenCalledTimes(2)
  request.mockResolvedValueOnce(Response.json({ head: 'c'.repeat(40), notebook, can_edit: true }))
  fireEvent.click(button('Commit to main'))
  await screen.findByText('Committed cccccccc to main.')
  expect(JSON.parse(String(request.mock.calls[2][1]?.body)).cells).toEqual([
    { kind: 'existing', index: 0, source: '# Sales' }, { kind: 'markdown', source: '**利益**' },
    { kind: 'existing', index: 1 }, { kind: 'existing', index: 2 },
  ])
  expect(invoke).not.toHaveBeenCalled()
})

it('keeps a conflicted draft until the user agrees to discard and reopen the latest notebook', async () => {
  await editNotebook()
  const input = editCode()
  request.mockResolvedValueOnce(Response.json({}, { status: 409 }))
    .mockResolvedValueOnce(Response.json(files))
    .mockResolvedValueOnce(Response.json({ head: 'a'.repeat(40), notebook, can_edit: false }))
  fireEvent.click(button('Commit…'))
  fireEvent.click(button('Commit to main'))
  expect(await screen.findByRole('alert')).toHaveTextContent('Copy your edits')
  expect(input).toHaveValue('6 * 8')
  expect(button('Commit…')).toBeDisabled()
  const reload = within(screen.getByRole('article')).getByRole('button', { name: 'Reload' })
  fireEvent.click(reload)
  fireEvent.click(dialog().getByRole('button', { name: 'Cancel' }))
  expect(input).toHaveValue('6 * 8')
  expect(request).toHaveBeenCalledTimes(3)
  fireEvent.click(reload)
  fireEvent.click(dialog().getByRole('button', { name: 'Discard' }))
  await screen.findByText('42')
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
  expect(request.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1)
})

it.each([401, 403])('removes all notebook content on a %i commit response', async (status) => {
  await editNotebook()
  editCode()
  request.mockResolvedValueOnce(Response.json({}, { status }))
  fireEvent.click(button('Commit…'))
  fireEvent.click(button('Commit to main'))
  expect(await screen.findByRole('alert')).toHaveTextContent('permission')
  expect(screen.queryByRole('treeitem', { name: path })).toBeNull()
  expect(screen.queryByRole('article')).toBeNull()
  expect(screen.queryByRole('textbox')).toBeNull()
})

it('prevents duplicate submits and preserves the message and edits after a failed commit', async () => {
  await editNotebook()
  const input = editCode()
  let resolve!: (value: Response) => void
  request.mockReturnValueOnce(new Promise<Response>((deliver) => { resolve = deliver }))
  fireEvent.click(button('Commit…'))
  const subject = dialog().getByRole('textbox', { name: 'Commit message' })
  fireEvent.change(subject, { target: { value: 'Keep this draft' } })
  const submit = button('Commit to main')
  fireEvent.click(submit)
  expect(submit).toBeDisabled()
  fireEvent.click(submit)
  await waitFor(() => expect(request).toHaveBeenCalledTimes(3))
  resolve(Response.json({}, { status: 413 }))
  expect(await screen.findByRole('alert')).toHaveTextContent('4 MiB')
  expect(subject).toHaveValue('Keep this draft')
  fireEvent.click(dialog().getByRole('button', { name: 'Cancel' }))
  expect(input).toHaveValue('6 * 8')
  fireEvent.click(button('Cancel'))
  fireEvent.click(dialog().getByRole('button', { name: 'Discard' }))
  expect(await screen.findByText('42')).toBeVisible()
  expect(request).toHaveBeenCalledTimes(3)
})
