import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ThemeProvider } from '../../contexts/ThemeContext'
import { setJupyterEnabled } from '../../lib/desktop/jupyter'
import { LocalWorkspace } from './LocalWorkspace'
// Load Prism's language modules during test collection. The first
// interaction should only wait for the UI, not for Vitest to transform them.
import './LocalFilePreview'
import './LocalMarkdownEditor'

const invoke = vi.fn()
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}))
let requestClose: (event: { payload: string }) => void
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (_name: string, callback: typeof requestClose) => {
    requestClose = callback
    return () => {}
  },
}))
vi.mock('./WindowTabStrip', () => ({ WindowTabStrip: () => null }))

const folder = { id: 'grant', name: 'project', path: '/tmp/project', last: null }
const rootFiles = [
  { path: 'src', directory: true },
  { path: 'notebook.md', directory: false },
  { path: 'analysis.IPYNB', directory: false },
  { path: 'file.bin', directory: false },
  { path: 'big.txt', directory: false },
]
const source = { path: 'src/main.py', directory: false }
const saved = {
  outputs: [
    { kind: 'text', value: 'Previous result' },
    { kind: 'stderr', value: '\u001b[31merror text\u001b[0m' },
    { kind: 'png', value: 'iVBORw==' },
    { kind: 'jpeg', value: '/9j/photo' },
  ],
  failed: false, truncated: false, unsupported: true,
}
const book = {
  path: 'analysis.IPYNB', revision: 'v1', handle: 'selected-book',
  notebook: {
    language: 'python',
    cells: [
      { cell_type: 'markdown', source: '# Sales\n\n![remote](https://example.org/pixel)\n\n```python\nnot_a_cell()\n```' },
      { cell_type: 'raw', source: '<script>ignored()</script>' },
      { cell_type: 'code', source: 'x = 1\nprint(x)\n', execution_count: 5, outputs: saved },
      { cell_type: 'code', source: 'x+2', execution_count: null, outputs: { ...saved, outputs: [], unsupported: false } },
    ],
  },
}

function calls(action: string) {
  return invoke.mock.calls.filter(([, payload]) => payload.request.action === action)
}

function button(name: string) {
  return screen.getByRole('button', { name })
}

async function treeButton(name: string) {
  // Wait for the row label before computing its accessible name. Querying
  // every button repeatedly delays the timers that populate nested rows.
  const row = (await screen.findByText(name)).closest('button')!
  expect(row).toHaveAccessibleName(name)
  return row
}

async function openFolder() {
  render(<ThemeProvider><LocalWorkspace /></ThemeProvider>)
  fireEvent.click(await screen.findByText('Open folder'))
  return treeButton('src')
}

beforeEach(() => {
  vi.stubEnv('TAURI_ENV_PLATFORM', 'darwin')
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  vi.stubGlobal('ResizeObserver', class { observe() {}; unobserve() {}; disconnect() {} })
  invoke.mockReset().mockImplementation(async (_command, { request }) => {
    switch (request.action) {
      case 'restore': return null
      case 'recent': return { places: [
        { id: 'saved-project', path: folder.path, kind: 'folder', files: [
          { root: 'files', path: 'src/main.py' }, { root: 'notes', path: 'guide.md' },
        ] },
        { id: 'saved-note', path: '/tmp/other/solo.md', kind: 'file', files: [] },
      ], saved: true }
      case 'reopen': return { path: 'solo.md', markdown: '# Reopened note', revision: 'v2', handle: 'solo' }
      case 'choose_folder': return folder
      case 'choose_file': return book
      case 'create': {
        if ('suggested_name' in request.destination) return null
        const { path } = request.destination
        if (path === 'notebook.md') throw 'already_exists'
        const file = { path, revision: 'created', handle: 'new-file' }
        return request.kind === 'markdown' ? { ...file, markdown: '' } : {
          ...file, notebook: { language: 'python', cells: [{
            ...book.notebook.cells[3], source: '',
          }] },
        }
      }
      case 'save_markdown':
      case 'save_notebook': return { revision: 'v2' }
      case 'explore':
        if (request.query) return { entries: request.query === 'none' ? [] : [source], limited: false }
        return { entries: request.path === 'src' ? [source] : rootFiles, limited: false }
      case 'preview': return {
        path: request.path,
        text: request.path === 'file.bin' ? null : request.path === 'big.txt' ? '<script>bad()</script>' : 'print(42)',
        truncated: request.path === 'big.txt',
      }
      case 'list': return request.query === 'missing' ? [] : ['guide.md']
      case 'read': return request.path === book.path ? book : {
        path: request.path, markdown: '# Test note\n\n```python\n1 + 2\n```', revision: 'v1', handle: 'md-' + request.path,
      }
      case 'set_enabled': return request.enabled
      case 'auto_connect': return { id: 'session', port: 9000, source: 'managed' }
      case 'execute': return { outputs: [{ kind: 'text', value: '3' }], failed: false, truncated: false }
    }
  })
})

afterEach(async () => {
  cleanup()
  await setJupyterEnabled(false)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('opens only requested levels under an opaque folder grant and previews source without Jupyter', async () => {
  const dir = await openFolder()
  expect(calls('explore')).toHaveLength(1)
  expect(calls('explore')[0][1].request).toEqual({ action: 'explore', folder: 'grant', path: '', query: '' })
  expect(dir).toHaveAttribute('aria-expanded', 'false')
  expect(calls('preview')).toHaveLength(0)
  fireEvent.click(dir)
  fireEvent.click(await treeButton('main.py'))
  expect(await screen.findByRole('heading', { name: 'src/main.py' })).toBeVisible()
  expect(calls('preview')[0][1].request).toEqual({ action: 'preview', folder: 'grant', path: 'src/main.py' })
  expect(await screen.findByText('print')).toBeVisible()
  expect(screen.queryByText('Run Python')).toBeNull()
  expect(invoke.mock.calls.every(([command]) => command === 'local_workspace')).toBe(true)
  fireEvent.click(dir)
  expect(screen.queryByText('main.py')).toBeNull()
})

it('searches paths, uses Enter to preview a match, and restores expanded folders on Escape', async () => {
  const dir = await openFolder()
  fireEvent.click(dir)
  await screen.findByText('main.py')
  const field = screen.getByRole('textbox', { name: 'Find by name or path' })
  fireEvent.change(field, { target: { value: 'src/ma' } })
  const match = await screen.findByTitle('src/main.py')
  expect(match).toHaveAccessibleName(/main\.py\s*src/)
  expect(within(match).getByText('src')).toBeVisible()
  expect(calls('explore').at(-1)?.[1].request.query).toBe('src/ma')
  fireEvent.keyDown(field, { key: 'Enter' })
  await screen.findByRole('heading', { name: 'src/main.py' })
  fireEvent.change(field, { target: { value: 'none' } })
  expect(await screen.findByText('No matching files.')).toBeVisible()
  fireEvent.keyDown(field, { key: 'Escape' })
  expect(field).toHaveValue('')
  expect(await treeButton('main.py')).toHaveAttribute('aria-current', 'page')
  fireEvent.keyDown(field, { key: 'ArrowDown' })
  expect(button('src')).toHaveFocus()
  fireEvent.keyDown(button('src'), { key: 'ArrowUp' })
  expect(field).toHaveFocus()
})

it('accepts Enter during search, cancels it for a new query, and respects IME composition', async () => {
  await openFolder()
  const field = screen.getByRole('textbox', { name: 'Find by name or path' })
  fireEvent.change(field, { target: { value: 'src' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  fireEvent.change(field, { target: { value: 'src/m' } })
  fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 })
  const first = await screen.findByTitle('src/main.py')
  fireEvent.keyDown(field, { key: 'Enter', isComposing: true })
  expect(calls('preview')).toHaveLength(0)
  fireEvent.keyDown(field, { key: 'ArrowDown' })
  expect(first).toHaveFocus()
  fireEvent.keyDown(first, { key: 'Escape' })
  expect(field).toHaveFocus()
  expect(field).toHaveValue('')
  fireEvent.change(field, { target: { value: 'main.py' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(await screen.findByRole('heading', { name: 'src/main.py' })).toBeVisible()
  expect(calls('preview')).toHaveLength(1)
})

it('keeps the original Markdown search and reads notes relative to the configured root', async () => {
  await openFolder()
  fireEvent.click(button('Notes'))
  fireEvent.change(screen.getByRole('textbox', { name: 'Search notes' }), { target: { value: 'inside' } })
  fireEvent.click(await screen.findByRole('button', { name: 'guide.md' }))
  expect(await screen.findByRole('heading', { name: 'Test note' })).toBeVisible()
  expect(calls('list').at(-1)?.[1].request).toEqual({ action: 'list', folder: 'grant', query: 'inside' })
  expect(calls('read')[0][1].request.root).toBe('notes')
  expect(calls('preview')).toHaveLength(0)
  fireEvent.click(button('Files'))
  await screen.findByText('notebook.md')
  expect(screen.getByRole('textbox', { name: 'Find by name or path' })).toHaveValue('')
})

it('keeps the selected folder on picker cancellation and renders truncated or binary files as inert previews', async () => {
  const copy = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', Object.assign(Object.create(window.navigator), { clipboard: { writeText: copy } }))
  await openFolder()
  invoke.mockResolvedValueOnce(null)
  fireEvent.click(button('Open folder'))
  await waitFor(() => expect(button('big.txt')).toBeEnabled())
  fireEvent.click(button('big.txt'))
  expect(await screen.findByText('<script>bad()</script>')).toBeVisible()
  expect(screen.getByText('Showing only the beginning of this file.')).toBeVisible()
  expect(document.querySelector('main script')).toBeNull()
  fireEvent.click(button('Copy relative path'))
  expect(copy).toHaveBeenCalledWith('big.txt')
  await screen.findByText('Copied')
  fireEvent.click(button('file.bin'))
  expect(await screen.findByText('Preview not available for this file type')).toBeVisible()
  expect(screen.queryByText('Copied')).toBeNull()
})

it('ignores a late response from a previous search and keeps the preview on a missing file', async () => {
  await openFolder()
  const search = screen.getByRole('textbox', { name: 'Find by name or path' })
  let resolve!: (result: unknown) => void
  invoke.mockImplementationOnce(() => new Promise((done) => { resolve = done }))
  fireEvent.change(search, { target: { value: 'old' } })
  await waitFor(() => expect(calls('explore').at(-1)?.[1].request.query).toBe('old'))
  fireEvent.change(search, { target: { value: 'main' } })
  const found = await screen.findByTitle('src/main.py')
  await act(async () => resolve({ entries: rootFiles, limited: false }))
  expect(screen.queryByText('file.bin')).toBeNull()
  fireEvent.click(found)
  await screen.findByRole('heading', { name: 'src/main.py' })
  invoke.mockRejectedValueOnce('missing')
  fireEvent.click(found)
  expect(await screen.findByRole('alert')).toHaveTextContent('The file or folder could not be found.')
  expect(screen.getByRole('heading', { name: 'src/main.py' })).toBeVisible()
})

it('retains the note and its kernel across a file preview and an unchanged reload', async () => {
  await openFolder()
  await act(async () => setJupyterEnabled(true))
  fireEvent.click(button('notebook.md'))
  await screen.findByText('Run Python')
  fireEvent.click(button('Run Python'))
  expect(calls('read')[0][1].request.root).toBe('files')
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Run Python' }))
  await screen.findByText('Finished')
  fireEvent.click(button('Edit Markdown'))
  expect(screen.getByText('Finished')).not.toBeVisible()
  fireEvent.click(button('Done'))
  expect(screen.getByText('Finished')).toBeVisible()
  fireEvent.click(button('big.txt'))
  await screen.findByText('Showing only the beginning of this file.')
  expect(screen.getByText('Finished')).not.toBeVisible()
  expect(screen.queryByRole('button', { name: 'Run Python' })).toBeNull()
  const back = screen.getAllByRole('button', { name: 'notebook.md' }).find((el) => !el.closest('nav'))
  fireEvent.click(back!)
  expect(calls('back_to_note')[0][1].request).toEqual({
    action: 'back_to_note', folder: 'grant', root: 'files', path: 'notebook.md',
  })
  await waitFor(() => expect(button('Reload')).toBeEnabled())
  expect(screen.getByText('Finished')).toBeVisible()
  fireEvent.click(button('Reload'))
  await waitFor(() => expect(calls('read')).toHaveLength(2))
  await screen.findByText('big.txt')
  expect(calls('release')).toHaveLength(0)
  expect(calls('execute')).toHaveLength(1)
  expect(screen.getByText('Finished')).toBeVisible()
  fireEvent.click(button('Open folder'))
  await waitFor(() => expect(calls('release')).toHaveLength(1))
  expect(screen.queryByText('Finished')).toBeNull()
})

it('restores a nested file with a fresh grant and expanded parents once, including in StrictMode', async () => {
  invoke.mockResolvedValueOnce({ ...folder, id: 'restored', last: { root: 'files', path: 'src/main.py' } })
  render(<StrictMode><ThemeProvider><LocalWorkspace /></ThemeProvider></StrictMode>)
  expect(await treeButton('main.py')).toHaveAttribute('aria-current', 'page')
  expect(button('src')).toHaveAttribute('aria-expanded', 'true')
  expect(await screen.findByRole('heading', { name: 'src/main.py' })).toBeVisible()
  expect(calls('restore')).toHaveLength(1)
  expect(calls('preview')[0][1].request).toEqual({ action: 'preview', folder: 'restored', path: 'src/main.py' })
  expect(calls('choose_folder')).toHaveLength(0)
  expect(calls('execute')).toHaveLength(0)
})

it('restores the notes view relative to the manifest and never re-executes a restored block', async () => {
  await setJupyterEnabled(true)
  invoke.mockResolvedValueOnce({ ...folder, last: { root: 'notes', path: 'guide.md' } })
  render(<ThemeProvider><LocalWorkspace /></ThemeProvider>)
  await screen.findByRole('heading', { name: 'Test note' })
  expect(button('Notes')).toHaveAttribute('aria-pressed', 'true')
  // Restoring file content and listing the notes tree are independent.
  expect(await screen.findByRole('button', { name: 'guide.md' })).toHaveAttribute('aria-current', 'page')
  expect(calls('read')[0][1].request.root).toBe('notes')
  expect(calls('execute')).toHaveLength(0)
})

it('leaves the folder open after a remembered file disappears and lets the next selection recover', async () => {
  invoke.mockResolvedValueOnce({ ...folder, last: { root: 'files', path: 'moved.csv' } })
    .mockRejectedValueOnce('missing')
  render(<ThemeProvider><LocalWorkspace /></ThemeProvider>)
  expect(await screen.findByRole('alert')).toHaveTextContent('The file or folder could not be found.')
  fireEvent.click(await screen.findByRole('button', { name: 'notebook.md' }))
  await screen.findByRole('heading', { name: 'Test note' })
  expect(screen.queryByRole('alert')).toBeNull()
})

async function recentItem(name: RegExp) {
  fireEvent.keyDown(button('Open recent'), { key: 'ArrowDown' })
  return screen.findByRole('menuitem', { name })
}

it('opens recent files, switches locations by ID, and clears history without closing the note', async () => {
  await openFolder()
  fireEvent.click(await recentItem(/main\.py/))
  expect(await treeButton('main.py')).toHaveAttribute('aria-current', 'page')
  fireEvent.click(await recentItem(/solo\.md/))
  await screen.findByRole('heading', { name: 'Reopened note' })
  expect(calls('reopen')[0][1].request).toEqual({ action: 'reopen', id: 'saved-note' })
  expect(screen.queryByRole('textbox', { name: 'Find by name or path' })).not.toBeInTheDocument()
  fireEvent.click(await recentItem(/Clear local history/))
  await waitFor(() => expect(calls('clear_recent')).toHaveLength(1))
  expect(screen.getByRole('heading', { name: 'Reopened note' })).toBeVisible()
})

it('opens a standalone notebook offline and renders only saved passive outputs', async () => {
  render(<ThemeProvider><LocalWorkspace /></ThemeProvider>)
  fireEvent.click(await screen.findByText('Open file'))
  expect(await screen.findByRole('heading', { name: 'Sales' })).toBeVisible()
  expect(screen.getByRole('heading', { name: book.path })).toBeVisible()
  expect(screen.getByText('[5]')).toBeVisible()
  expect(screen.getByText('Previous result')).toBeVisible()
  expect(screen.getByText('Saved output')).toBeVisible()
  expect(screen.getByText('error text')).toBeVisible()
  expect(screen.getByText(/Some output/)).toBeVisible()
  expect(screen.getByText('<script>ignored()</script>')).toBeVisible()
  expect(document.querySelector('article script')).toBeNull()
  expect(screen.getAllByRole('img').map((img) => img.getAttribute('src'))).toEqual([
    'data:image/png;base64,iVBORw==', 'data:image/jpeg;base64,/9j/photo',
  ])
  expect(screen.queryByText('Run Python')).toBeNull()
  const openSettings = vi.fn()
  window.addEventListener('library-open-preview-features', openSettings, { once: true })
  fireEvent.click(screen.getByText('Set up Python execution'))
  expect(openSettings).toHaveBeenCalledOnce()
  expect(invoke.mock.calls.every(([command]) => command === 'local_workspace')).toBe(true)
})

it('opens ipynb through Files, shares one kernel for real code cells and distinguishes live output', async () => {
  await openFolder()
  await act(async () => setJupyterEnabled(true))
  fireEvent.click(await treeButton(book.path))
  await screen.findByText('Previous result')
  expect(calls('read')[0][1].request).toEqual({ action: 'read', folder: folder.id, path: book.path, root: 'files' })
  expect(calls('preview')).toHaveLength(0)
  expect(calls('execute')).toHaveLength(0)
  const buttons = screen.getAllByRole('button', { name: 'Run Python' })
  expect(buttons).toHaveLength(2)
  for (const [i, run] of buttons.entries()) {
    fireEvent.click(run)
    expect(calls('execute')).toHaveLength(i)
    const review = screen.getByRole('dialog')
    expect(review.querySelector('pre')?.textContent).toEqual(book.notebook.cells[i + 2].source)
    fireEvent.click(within(review).getByRole('button', { name: 'Run Python' }))
    await waitFor(() => expect(screen.getAllByText('Finished')).toHaveLength(i + 1))
  }
  const runs = calls('execute').map(([, { request }]) => request)
  expect(runs.map((run) => run.code)).toEqual(['x = 1\nprint(x)\n', 'x+2'])
  expect(runs[0].document).toBe(runs[1].document)
  expect(screen.queryByText('Saved output')).toBeNull()
  expect(screen.queryByText('Previous result')).toBeNull()
  fireEvent.click(button('Show saved output again'))
  expect(screen.getByText('Previous result')).toBeVisible()
  fireEvent.click(button('big.txt'))
  await screen.findByText('Showing only the beginning of this file.')
  const back = screen.getAllByRole('button', { name: book.path }).find((el) => !el.closest('nav'))
  fireEvent.click(back!)
  await waitFor(() => expect(button('Reload')).toBeEnabled())
  expect(screen.getByText('Finished')).toBeVisible()
  expect(calls('release')).toHaveLength(0)
  expect(calls('execute')).toHaveLength(2)
})

it('toggles details in an offline notebook without editing, executing or changing the Markdown', async () => {
  const source = [
    '<details>', '<summary>Guide to <code>run</code></summary>', '',
    '- Use **Run**', '- See the chart', '</details>',
  ].join('\n')
  invoke.mockResolvedValueOnce({ ...book, notebook: { ...book.notebook, cells: [{ cell_type: 'markdown', source }] } })
  render(<ThemeProvider><LocalWorkspace /></ThemeProvider>)
  const summary = (await screen.findByText('run', { selector: 'code' })).closest('summary')!
  const details = summary.closest('details')!
  expect(details.open).toBe(false)
  fireEvent.click(summary)
  expect(details.open).toBe(true)
  expect(within(details).getAllByRole('listitem')).toHaveLength(2)
  fireEvent.click(summary)
  fireEvent.doubleClick(summary.querySelector('code')!)
  expect(details.open).toBe(false)
  expect(button('Edit cell 1')).toBeVisible()
  expect(button('Saved')).toBeDisabled()
  expect(calls('execute')).toHaveLength(0)
  expect(calls('save_notebook')).toHaveLength(0)
  fireEvent.click(button('Edit cell 1'))
  await screen.findByRole('textbox', { name: 'Edit cell 1' })
  fireEvent.click(button('Markdown source'))
  expect(cellInput(1)).toHaveValue(source)
})

it('loads only embedded raster attachments belonging to the current Markdown cell', async () => {
  const source = [
    '![diagram](attachment:my%20diagram.png)',
    '![remote](https://example.org/private)',
    '![relative](../private.png)',
    '![local](file:///private.png)',
    '![inline](data:image/png;base64,iVBORw==)',
    '![invalid](attachment:%E0%AA)',
    '![missing](attachment:constructor)',
  ].join('\n\n')
  const attachments = { 'my diagram.png': { kind: 'png', value: 'iVBORw==' } }
  invoke.mockResolvedValueOnce({ ...book, notebook: {
    language: null,
    cells: [
      { cell_type: 'markdown', source, attachments },
      { cell_type: 'markdown', source },
    ],
  } })
  render(<ThemeProvider><LocalWorkspace /></ThemeProvider>)
  expect(await screen.findByAltText('diagram')).toHaveAttribute('src', 'data:image/png;base64,iVBORw==')
  expect(document.querySelectorAll('article img')).toHaveLength(1)
  expect(screen.queryByText('Set up Python execution')).toBeNull()
})

it('restores an ipynb selected from Notes without executing code and resets the kernel on revision change', async () => {
  await setJupyterEnabled(true)
  invoke.mockResolvedValueOnce({ ...folder, last: { root: 'notes', path: book.path } })
  render(<ThemeProvider><LocalWorkspace /></ThemeProvider>)
  await screen.findByText('Previous result')
  expect(button('Notes')).toHaveAttribute('aria-pressed', 'true')
  expect(calls('read')[0][1].request.root).toBe('notes')
  expect(calls('execute')).toHaveLength(0)
  await screen.findByText('guide.md')
  invoke.mockResolvedValueOnce({ ...book, revision: 'v2', notebook: { language: 'python', cells: [] } })
  fireEvent.click(button('Reload'))
  expect(await screen.findByText('This notebook has no cells.')).toBeVisible()
  expect(screen.queryByText('Previous result')).toBeNull()
  // The document hook releases the old kernel in a passive effect.
  await waitFor(() => expect(calls('release')).toHaveLength(1))
  expect(calls('release')[0][1].request.connection).toBe('session')
  expect(calls('execute')).toHaveLength(0)
})

it('does not offer Python execution for other kernels, even in an embedded Python example', async () => {
  await setJupyterEnabled(true)
  invoke.mockResolvedValueOnce({ ...book, notebook: { ...book.notebook, language: 'R' } })
  render(<ThemeProvider><LocalWorkspace /></ThemeProvider>)
  expect(await screen.findByText('Previous result')).toBeVisible()
  expect(screen.getByText('R')).toBeVisible()
  expect(screen.queryByText('Run Python')).toBeNull()
  expect(screen.queryByText('Set up Python execution')).toBeNull()
  expect(calls('execute')).toHaveLength(0)
})

it.each([
  ['invalid_notebook', /valid \.ipynb/],
  ['notebook_too_large', /32 MiB/],
] as const)('keeps the current note when the notebook picker reports %s', async (error, label) => {
  await openFolder()
  fireEvent.click(await treeButton('notebook.md'))
  await screen.findByText('Test note')
  invoke.mockRejectedValueOnce(error)
  fireEvent.click(button('Open file'))
  expect(await screen.findByRole('alert')).toHaveTextContent(label)
  expect(screen.getByText('Test note')).toBeVisible()
})

async function openNotebook() {
  render(<ThemeProvider><LocalWorkspace /></ThemeProvider>)
  fireEvent.click(await screen.findByText('Open file'))
  await screen.findByRole('heading', { name: 'Sales' })
}

function cellInput(index: number) {
  return screen.getByRole('textbox', { name: 'Edit cell ' + index }) as HTMLTextAreaElement
}

it('edits Markdown offline, inserts both cell types, and saves only deltas to the original handle', async () => {
  await openNotebook()
  expect(button('Saved')).toBeDisabled()
  fireEvent.doubleClick(screen.getByRole('heading', { name: 'Sales' }))
  const blocks = await screen.findByRole('textbox', { name: 'Edit cell 1' })
  expect(blocks).toHaveClass('bn-editor')
  expect(blocks).toHaveTextContent('Sales')
  expect(blocks.querySelector('img')).toBeNull()
  expect(button('Saved')).toBeDisabled()
  fireEvent.click(button('Markdown source'))
  expect(cellInput(1)).toHaveFocus()
  expect(cellInput(1)).toHaveValue(book.notebook.cells[0].source)
  fireEvent.change(cellInput(1), { target: { value: '# 月別レポート\n\n説明' } })
  fireEvent.click(button('Code'))
  expect(cellInput(2)).toHaveFocus()
  fireEvent.change(cellInput(2), { target: { value: 'value = 21\nprint(value * 2)' } })
  fireEvent.click(button('Markdown'))
  expect(await screen.findByRole('textbox', { name: 'Edit cell 3' })).toHaveClass('bn-editor')
  fireEvent.click(button('Markdown source'))
  fireEvent.change(cellInput(3), { target: { value: '**answer**' } })
  fireEvent.keyDown(cellInput(3), { key: 'Enter', shiftKey: true })
  expect(await screen.findByText('answer')).toBeVisible()
  expect(screen.getByRole('heading', { name: '月別レポート' })).toBeVisible()
  expect(screen.getByText('Previous result')).toBeVisible()
  expect(calls('save_notebook')).toHaveLength(0)
  fireEvent.keyDown(window, { key: 's', metaKey: true })
  await screen.findByText('Saved')
  expect(calls('save_notebook')[0][1].request).toEqual({
    action: 'save_notebook', handle: 'selected-book', revision: 'v1', cells: [
      { kind: 'existing', index: 0, source: '# 月別レポート\n\n説明' },
      { kind: 'code', source: 'value = 21\nprint(value * 2)' },
      { kind: 'markdown', source: '**answer**' },
      { kind: 'existing', index: 1 }, { kind: 'existing', index: 2 }, { kind: 'existing', index: 3 },
    ],
  })
  expect(calls('execute')).toHaveLength(0)
  fireEvent.click(button('Edit cell 4'))
  fireEvent.change(cellInput(4), { target: { value: 'Raw **text**' } })
  fireEvent.keyDown(cellInput(4), { key: 's', ctrlKey: true })
  await screen.findByText('Saved')
  const second = calls('save_notebook')[1][1].request
  expect(second.revision).toBe('v2')
  expect(second.cells[1]).toEqual({ kind: 'existing', index: 1 })
  expect(second.cells[3]).toEqual({ kind: 'existing', index: 3, source: 'Raw **text**' })
  expect(JSON.stringify(second)).not.toContain('iVBOR')
  expect(calls('document_dirty').map(([, { request }]) => request.dirty)).toContain(true)
  // The native close guard is updated by an effect after "Saved" renders.
  await waitFor(() => expect(calls('document_dirty').at(-1)?.[1].request).toMatchObject({
    handle: 'selected-book', dirty: false,
  }))
})

it('opens Markdown files in BlockNote and saves the same file after switching to source and back', async () => {
  await openFolder()
  fireEvent.click(await treeButton('notebook.md'))
  await screen.findByText('Test note', {}, { timeout: 10000 })
  fireEvent.click(button('Edit Markdown'))
  const blocks = await screen.findByRole('textbox', { name: 'Edit Markdown' })
  expect(blocks).toHaveClass('bn-editor')
  expect(blocks).toHaveTextContent('Test note')
  expect(button('Saved')).toBeDisabled()
  fireEvent.click(button('Markdown source'))
  const contents = '# 新しい見出し\n\n<details>\n<summary>補足</summary>\n\n**太字**\n\n```python\n1 + 2\n```\n</details>\n'
  fireEvent.change(screen.getByRole('textbox', { name: 'Edit Markdown' }), { target: { value: contents } })
  fireEvent.click(button('BlockNote'))
  expect(await screen.findByRole('textbox', { name: 'Edit Markdown' })).toHaveTextContent('新しい見出し')
  fireEvent.click(button('Done'))
  expect(screen.getByRole('heading', { name: '新しい見出し' })).toBeVisible()
  const summary = screen.getByText('補足').closest('summary')!
  fireEvent.click(summary)
  fireEvent.doubleClick(summary)
  expect(summary.closest('details')!.open).toBe(true)
  expect(button('Edit Markdown')).toBeVisible()
  expect(screen.getByText('太字').tagName).toBe('STRONG')
  fireEvent.click(button('Reload'))
  expect(screen.getByRole('dialog')).toHaveTextContent('Save changes to the file?')
  fireEvent.click(within(screen.getByRole('dialog')).getByText('Cancel'))
  fireEvent.keyDown(window, { key: 's', metaKey: true })
  await screen.findByText('Saved')
  expect(calls('save_markdown')[0][1].request).toEqual({
    action: 'save_markdown', handle: 'md-notebook.md', revision: 'v1', markdown: contents,
  })
  expect(calls('save_notebook')).toHaveLength(0)
  expect(calls('execute')).toHaveLength(0)
})

it('saves rich text from a new BlockNote cell without switching to Markdown source', async () => {
  // jsdom does not expose the ClipboardEvent constructor used by ProseMirror.
  vi.stubGlobal('ClipboardEvent', Event)
  await openNotebook()
  fireEvent.click(button('Markdown'))
  const blocks = await screen.findByRole('textbox', { name: 'Edit cell 5' })
  fireEvent.paste(blocks, { clipboardData: {
    types: ['text/markdown'], getData: () => '**計算結果**', files: [],
  } })
  await waitFor(() => expect(blocks).toHaveTextContent('計算結果'))
  fireEvent.keyDown(blocks, { key: 's', metaKey: true })
  await screen.findByText('Saved')
  expect(calls('save_notebook')[0][1].request.cells.at(-1)).toEqual({ kind: 'markdown', source: '**計算結果**' })
  expect(calls('execute')).toHaveLength(0)
})

it('preserves CRLF when editing a standalone Markdown file and cancels a native close', async () => {
  const note = { path: 'plan.md', markdown: '# Plan\r\n\r\nStep one\r\n', revision: 'r4', handle: 'plan' }
  invoke.mockResolvedValueOnce(note)
  render(<ThemeProvider><LocalWorkspace /></ThemeProvider>)
  await screen.findByText('Step one')
  fireEvent.click(button('Edit Markdown'))
  fireEvent.click(button('Markdown source'))
  const input = screen.getByRole('textbox', { name: 'Edit Markdown' })
  fireEvent.change(input, { target: { value: '# Plan\n\nStep two\n' } })
  act(() => requestClose({ payload: note.handle }))
  fireEvent.click(within(screen.getByRole('dialog')).getByText('Cancel'))
  expect(calls('finish_document_close')[0][1].request).toMatchObject({ handle: note.handle, confirmed: false })
  expect(input).toHaveValue('# Plan\n\nStep two\n')
  fireEvent.keyDown(input, { key: 's', ctrlKey: true })
  await screen.findByText('Saved')
  expect(calls('save_markdown')[0][1].request.markdown).toEqual('# Plan\r\n\r\nStep two\r\n')
})

it('keeps edits through a source preview and a cancelled reload', async () => {
  await openFolder()
  fireEvent.click(await treeButton(book.path))
  fireEvent.click(await screen.findByRole('button', { name: 'Edit cell 3' }))
  fireEvent.change(cellInput(3), { target: { value: 'x = 2' } })
  expect(screen.queryByText('Previous result')).toBeNull()
  expect(screen.getByText(/previous output/)).toBeVisible()
  fireEvent.click(button('big.txt'))
  await screen.findByText('Showing only the beginning of this file.')
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.keyDown(window, { key: 's', metaKey: true })
  expect(calls('save_notebook')).toHaveLength(0)
  fireEvent.click(screen.getAllByRole('button', { name: book.path }).find((el) => !el.closest('nav'))!)
  await waitFor(() => expect(button('Reload')).toBeEnabled())
  expect(cellInput(3)).toHaveValue('x = 2')
  fireEvent.click(button('Reload'))
  fireEvent.click(within(screen.getByRole('dialog')).getByText('Cancel'))
  expect(calls('read')).toHaveLength(1)
  expect(cellInput(3)).toHaveValue('x = 2')
})

it('keeps edits after a conflicting save and discards only after confirmation', async () => {
  await openFolder()
  fireEvent.click(await treeButton(book.path))
  fireEvent.click(await screen.findByRole('button', { name: 'Edit cell 3' }))
  fireEvent.change(cellInput(3), { target: { value: 'x = 2' } })
  fireEvent.click(button('notebook.md'))
  invoke.mockRejectedValueOnce('document_conflict')
  fireEvent.click(within(screen.getByRole('dialog')).getByText('Save'))
  expect(await screen.findByRole('alert')).toHaveTextContent('changed on disk')
  expect(cellInput(3)).toHaveValue('x = 2')
  expect(calls('read')).toHaveLength(1)
  fireEvent.click(button('notebook.md'))
  fireEvent.click(within(screen.getByRole('dialog')).getByText('Don’t save'))
  await screen.findByRole('heading', { name: 'Test note' })
  expect(calls('read')).toHaveLength(2)
  expect(calls('save_notebook')).toHaveLength(1)
  expect(screen.queryByRole('alert')).toBeNull()
})

it('saves the reviewed Python result with the changed cell and keeps the kernel across saves', async () => {
  await setJupyterEnabled(true)
  await openNotebook()
  fireEvent.click(button('Edit cell 3'))
  const code = 'x = 3\nprint(x)'
  fireEvent.change(cellInput(3), { target: { value: code } })
  fireEvent.keyDown(cellInput(3), { key: 'Enter', shiftKey: true, isComposing: true, keyCode: 229 })
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.keyDown(cellInput(3), { key: 'Enter', shiftKey: true })
  const review = screen.getByRole('dialog')
  expect(review.querySelector('pre')?.textContent).toBe(code)
  expect(calls('execute')).toHaveLength(0)
  fireEvent.click(within(review).getByText('Run Python'))
  await screen.findByText('Finished')
  fireEvent.click(button('Save'))
  await screen.findByText('Saved')
  expect(calls('save_notebook')[0][1].request.cells[2]).toEqual({
    kind: 'existing', index: 2, source: code, result: { outputs: [{ kind: 'text', value: '3' }] },
  })
  expect(screen.getByText('Saved output')).toBeVisible()
  expect(screen.queryByText('Previous result')).toBeNull()
  expect(calls('release')).toHaveLength(0)
  fireEvent.click(button('Code'))
  fireEvent.change(cellInput(4), { target: { value: 'print(x)' } })
  fireEvent.keyDown(cellInput(4), { key: 'Enter', shiftKey: true })
  fireEvent.click(within(screen.getByRole('dialog')).getByText('Run Python'))
  await screen.findByText('Finished')
  expect(calls('execute')[0][1].request.document).toBe(calls('execute')[1][1].request.document)
  expect(calls('release')).toHaveLength(0)
})

it('keeps identity when moving a cell and asks before removing it', async () => {
  await openNotebook()
  fireEvent.click(button('Edit cell 3'))
  fireEvent.click(button('Move cell up'))
  expect(cellInput(2)).toHaveValue(book.notebook.cells[2].source)
  expect(screen.getByText('Previous result')).toBeVisible()
  fireEvent.click(button('Delete cell'))
  fireEvent.click(within(screen.getByRole('dialog')).getByText('Cancel'))
  expect(cellInput(2)).toBeVisible()
  fireEvent.click(button('Delete cell'))
  fireEvent.click(within(screen.getByRole('dialog')).getByText('Delete'))
  expect(screen.queryByText('Previous result')).toBeNull()
  fireEvent.click(button('Save'))
  await screen.findByText('Saved')
  expect(calls('save_notebook')[0][1].request.cells.map((c: { index: number }) => c.index)).toEqual([0, 1, 3])
})

it('adds to an empty notebook, cancels a cloud switch, guards native close, and submits once', async () => {
  invoke.mockResolvedValueOnce({ ...book, notebook: { language: null, cells: [] } })
  render(<ThemeProvider><LocalWorkspace /></ThemeProvider>)
  fireEvent.click(await screen.findByRole('button', { name: 'Code' }))
  fireEvent.change(cellInput(1), { target: { value: 'if True:' } })
  fireEvent.keyDown(cellInput(1), { key: 'Enter' })
  expect(cellInput(1)).toHaveValue('if True:\n    ')
  fireEvent.click(screen.getByRole('link', { name: 'Cloud' }))
  fireEvent.click(within(screen.getByRole('dialog')).getByText('Cancel'))
  act(() => requestClose({ payload: 'stale' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  act(() => requestClose({ payload: book.handle }))
  let finish!: (result: unknown) => void
  invoke.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
  fireEvent.click(within(screen.getByRole('dialog')).getByText('Save'))
  expect(cellInput(1)).toHaveAttribute('readonly')
  fireEvent.keyDown(window, { key: 's', metaKey: true })
  expect(calls('save_notebook')).toHaveLength(1)
  expect(calls('finish_document_close')).toHaveLength(0)
  await act(async () => finish({ revision: 'saved-on-close' }))
  expect(calls('finish_document_close')[0][1].request.handle).toBe(book.handle)
})

function newFileDialog() {
  fireEvent.click(screen.getByText('New file'))
  return within(screen.getByRole('dialog'))
}

it('creates Markdown under the selected Notes root and opens the empty BlockNote editor', async () => {
  await openFolder()
  fireEvent.click(screen.getByText('Notes'))
  const dialog = newFileDialog()
  const create = dialog.getByText('Create')
  expect(create).toBeDisabled()
  const path = dialog.getByLabelText('File path')
  fireEvent.change(path, { target: { value: 'notebook.md' } })
  fireEvent.click(create)
  expect(await dialog.findByRole('alert')).toHaveTextContent('already in use')
  expect(path).toHaveValue('notebook.md')
  expect(path).toHaveFocus()
  expect((path as HTMLInputElement).selectionEnd).toBe('notebook'.length)
  fireEvent.change(path, { target: { value: '議事録/今日' } })
  fireEvent.click(create)
  // BlockNote mounts asynchronously on the first document.
  const editor = await screen.findByRole('textbox', { name: 'Edit Markdown' }, { timeout: 5_000 })
  expect(editor).toHaveClass('bn-editor')
  expect(calls('create').at(-1)?.[1].request).toEqual({
    action: 'create', kind: 'markdown', destination: { folder: folder.id, root: 'notes', path: '議事録/今日.md' },
  })
  expect(screen.getByText('Notes').closest('button')).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByText('Saved')).toBeDisabled()
  fireEvent.click(screen.getByText('Markdown source'))
  fireEvent.change(screen.getByLabelText('Edit Markdown'), { target: { value: '# 今日' } })
  fireEvent.click(screen.getByText('Save'))
  await waitFor(() => expect(calls('save_markdown')[0][1].request).toMatchObject({
    handle: 'new-file', revision: 'created', markdown: '# 今日',
  }))
})

it('creates a notebook beside the selected file and saves edits to its first code cell without starting Jupyter', async () => {
  fireEvent.click(await openFolder())
  fireEvent.click(await treeButton('main.py'))
  await screen.findByRole('heading', { name: source.path })
  const dialog = newFileDialog()
  const path = dialog.getByLabelText('File path')
  expect(path).toHaveValue('src/')
  const create = dialog.getByText('Create')
  expect(create).toBeDisabled()
  fireEvent.change(path, { target: { value: 'src/test.md' } })
  fireEvent.click(dialog.getByText('Jupyter Notebook'))
  expect(path).toHaveValue('src/test.ipynb')
  fireEvent.click(create)
  const code = await screen.findByLabelText('Edit cell 1')
  expect(code).toHaveValue('')
  expect(calls('create')[0][1].request).toEqual({
    action: 'create', kind: 'notebook', destination: { folder: folder.id, root: 'files', path: 'src/test.ipynb' },
  })
  fireEvent.change(code, { target: { value: 'print(42)' } })
  fireEvent.click(screen.getByText('New file'))
  fireEvent.click(within(screen.getByRole('dialog')).getByText('Cancel'))
  expect(code).toHaveValue('print(42)')
  expect(calls('create')).toHaveLength(1)
  fireEvent.click(screen.getByText('Save'))
  await waitFor(() => expect(calls('save_notebook')[0][1].request).toMatchObject({
    handle: 'new-file', revision: 'created', cells: [{ kind: 'existing', index: 0, source: 'print(42)' }],
  }))
  expect(calls('auto_connect')).toHaveLength(0)
  expect(calls('execute')).toHaveLength(0)
})

it('reveals a new notebook even when its parent sorts past the first page of the folder', async () => {
  const original = invoke.getMockImplementation()!
  invoke.mockImplementation(async (command, { request }) => {
    if (request.action !== 'explore') return original(command, { request })
    const entries = request.path === 'zz'
      ? [{ directory: false, path: 'zz/日記.ipynb' }]
      : [...Array.from({ length: 151 }, (_, i) => ({ directory: true, path: 'a' + i })), { directory: true, path: 'zz' }]
    return { entries, limited: false }
  })
  render(<ThemeProvider><LocalWorkspace /></ThemeProvider>)
  fireEvent.click(await screen.findByText('Open folder'))
  // Both the initial listing and the refresh render a full page of rows.
  await screen.findByTitle('a0', {}, { timeout: 5_000 })
  expect(screen.queryByTitle('zz')).toBeNull()
  const dialog = newFileDialog()
  fireEvent.change(dialog.getByLabelText('File path'), { target: { value: 'zz/日記.ipynb' } })
  fireEvent.click(dialog.getByText('Create'))
  // The refreshed root and its expanded child are separate directory reads.
  const parent = await screen.findByTitle('zz', {}, { timeout: 5_000 })
  expect(parent).toHaveAttribute('aria-expanded', 'true')
  const row = await within(parent.closest('li')!).findByTitle('zz/日記.ipynb')
  expect(row).toHaveAccessibleName('日記.ipynb')
  expect(row).toHaveAttribute('aria-current', 'page')
  expect(screen.getByLabelText('Edit cell 1')).toHaveFocus()
  expect(calls('create')[0][1].request).toMatchObject({ kind: 'notebook', destination: { path: 'zz/日記.ipynb' } })
})

it('leaves standalone destination selection to the native picker and keeps the previous file on cancel', async () => {
  await openNotebook()
  const dialog = newFileDialog()
  expect(dialog.queryByLabelText('File path')).toBeNull()
  fireEvent.click(dialog.getByText('Choose location…'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(calls('create')[0][1].request).toEqual({
    action: 'create', kind: 'markdown', destination: { suggested_name: 'Untitled' },
  })
  expect(screen.getByRole('heading', { name: 'Sales' })).toBeVisible()
})
