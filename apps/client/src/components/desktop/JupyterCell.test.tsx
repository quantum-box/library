import { BlockNoteEditor } from '@blocknote/core'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ThemeProvider } from '../../contexts/ThemeContext'
import {
  openPreviewFeatures, setJupyterEnabled, supportsJupyter, useJupyterDocument,
} from '../../lib/desktop/jupyter'
import { RecordBodyEditor } from '../RecordBodyEditor'
import { recordBodySchema } from '../blocknote/schema'
import { MarkdownRenderer } from '../chat/MarkdownRenderer'
import { PreviewFeatures } from './PreviewFeatures'
import { JupyterCell } from './JupyterCell'

const invoke = vi.fn()
let notify: (event: { payload: boolean }) => void
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}))
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (_event: string, callback: typeof notify) => {
    notify = callback
    return () => {}
  },
}))

const owner = {}
function Example({ source = 'x = 6' }: { source?: string }) {
  useJupyterDocument(owner)
  return <JupyterCell owner={owner} source={source} />
}

function calls(action: string) {
  return invoke.mock.calls.filter(([name, payload]) => name === 'local_jupyter' && payload.request.action === action)
}

beforeEach(() => {
  vi.stubEnv('TAURI_ENV_PLATFORM', 'darwin')
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  vi.stubGlobal('ResizeObserver', class { observe() {}; unobserve() {}; disconnect() {} })
  invoke.mockReset().mockImplementation(async (_command, { request }) => {
    if (request.action === 'enabled') return false
    if (request.action === 'set_enabled') return request.enabled
    if (request.action === 'auto_connect') return { id: 'session', port: 9010, source: 'detected' }
    if (request.action === 'connect') return { id: 'manual', port: request.port, source: 'manual' }
    if (request.action === 'execute') return {
      outputs: [
        { kind: 'text', value: '<script>bad()</script>' },
        { kind: 'stderr', value: '\u001b[31mtraceback\u001b[0m' },
        { kind: 'png', value: 'iVBORw==' },
      ],
      failed: false, truncated: false,
    }
  })
})

afterEach(async () => {
  cleanup()
  if (supportsJupyter()) await setJupyterEnabled(false)
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function connect() {
  await act(async () => setJupyterEnabled(true))
}

function confirm() {
  const dialog = screen.getByRole('dialog')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Run Python' }))
}

it.each(['android', 'ios', ''])('never offers execution on %s', (platform) => {
  vi.stubEnv('TAURI_ENV_PLATFORM', platform)
  expect(supportsJupyter()).toBe(false)
  const { container } = render(<Example />)
  expect(container).toBeEmptyDOMElement()
  expect(invoke).not.toHaveBeenCalled()
})

it('requires a real desktop shell even with the desktop build flag', () => {
  vi.stubGlobal('__TAURI_INTERNALS__', undefined)
  expect(supportsJupyter()).toBe(false)
})

it('starts off, connects automatically on opt-in and keeps manual access after disconnect', async () => {
  render(<><PreviewFeatures /><Example /></>)
  await waitFor(() => expect(calls('enabled')).toHaveLength(1))
  expect(screen.queryByText('Connect to Jupyter')).toBeNull()
  act(openPreviewFeatures)
  const toggle = screen.getByRole('switch', { name: 'Local Jupyter' })
  expect(toggle).not.toBeChecked()
  expect(calls('auto_connect')).toHaveLength(0)
  fireEvent.click(toggle)
  await screen.findByText('Connected to 127.0.0.1:9010')
  expect(screen.getByText('Detected on this device')).toBeVisible()
  expect(calls('auto_connect')).toHaveLength(1)
  expect(calls('auto_connect')[0][1].request).toEqual({ action: 'auto_connect', download: false })
  expect(screen.queryByLabelText('Jupyter token')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
  fireEvent.click(await screen.findByText('Connect manually'))
  const token = await screen.findByLabelText('Jupyter token')
  expect(token).toHaveAttribute('type', 'password')
  expect(calls('connect')).toHaveLength(0)
  fireEvent.change(token, { target: { value: 'local-token' } })
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Connect to Jupyter' }))
  await screen.findByText('Connected to 127.0.0.1:8888')
  expect(calls('connect')[0][1].request).toEqual({ action: 'connect', port: 8888, token: 'local-token' })
  expect(document.body.innerHTML).not.toContain('local-token')
  expect(calls('execute')).toHaveLength(0)
  expect(calls('auto_connect')).toHaveLength(1)
  act(() => notify({ payload: false }))
  expect(toggle).not.toBeChecked()
  expect(screen.queryByText('Run Python')).toBeNull()
  expect(screen.queryByText('Disconnect')).toBeNull()
})

it('restores a saved flag without executing code or launching twice on a duplicate event', async () => {
  invoke.mockResolvedValueOnce(true)
    .mockResolvedValueOnce({ id: 'started', port: 51201, source: 'managed' })
  render(<><PreviewFeatures /><Example /></>)
  await screen.findByRole('button', { name: 'Run Python' })
  act(() => notify({ payload: true }))
  act(openPreviewFeatures)
  expect(screen.getByText('Started by Library')).toBeVisible()
  expect(screen.getByText('Connected to 127.0.0.1:51201')).toBeVisible()
  expect(calls('auto_connect')).toHaveLength(1)
  expect(calls('execute')).toHaveLength(0)
})

it('requires an explicit click to download a missing environment', async () => {
  invoke.mockResolvedValueOnce(true).mockRejectedValueOnce('setup_required')
  render(<PreviewFeatures />)
  act(openPreviewFeatures)
  const prepare = await screen.findByRole('button', { name: 'Download and start' })
  expect(calls('auto_connect').map(([, payload]) => payload.request.download)).toEqual([false])
  fireEvent.click(prepare)
  await screen.findByRole('button', { name: 'Disconnect' })
  expect(calls('auto_connect').map(([, payload]) => payload.request.download)).toEqual([false, true])
  expect(calls('execute')).toHaveLength(0)
})

it('ignores late startup completion after another tab disables the feature', async () => {
  let finish!: (info: unknown) => void
  invoke.mockResolvedValueOnce(true).mockImplementationOnce(() => new Promise((resolve) => {
    finish = resolve
  }))
  render(<><PreviewFeatures /><Example /></>)
  act(openPreviewFeatures)
  await screen.findByRole('button', { name: 'Cancel' })
  act(() => notify({ payload: false }))
  await act(async () => finish({ id: 'late', port: 8888, source: 'managed' }))
  expect(screen.getByRole('switch')).not.toBeChecked()
  expect(screen.queryByText('Run Python')).toBeNull()
  expect(screen.queryByText('Started by Library')).toBeNull()
})

it('reconnects after losing the server without replaying the execution', async () => {
  render(<Example />)
  await connect()
  invoke.mockRejectedValueOnce('unavailable')
  fireEvent.click(screen.getByRole('button', { name: 'Run Python' }))
  confirm()
  await screen.findByText(/Jupyter reconnected/)
  expect(calls('auto_connect')).toHaveLength(2)
  expect(calls('execute')).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: 'Run Python' }))
  expect(screen.getByRole('dialog')).toBeVisible()
  expect(calls('execute')).toHaveLength(1)
})

it('reviews the exact source, renders inert output and drops it after an edit or disconnect', async () => {
  const view = render(<Example />)
  await connect()
  fireEvent.click(screen.getByRole('button', { name: 'Run Python' }))
  expect(calls('execute')).toHaveLength(0)
  expect(within(screen.getByRole('dialog')).getByText('x = 6')).toBeVisible()
  view.rerender(<Example source="x = 7" />)
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Run Python' }))
  confirm()
  expect(await screen.findByText('<script>bad()</script>')).toBeVisible()
  expect(screen.getByText('traceback')).toBeVisible()
  expect(screen.getByRole('img')).toHaveAttribute('src', 'data:image/png;base64,iVBORw==')
  expect(view.container.querySelector('script')).toBeNull()
  expect(calls('execute')[0][1].request).toEqual({
    action: 'execute', connection: 'session', document: expect.any(String), code: 'x = 7',
  })
  view.rerender(<Example source="x = 8" />)
  expect(screen.queryByText('traceback')).toBeNull()
  expect(calls('execute')).toHaveLength(1)
  await act(async () => setJupyterEnabled(false))
  expect(view.container).toBeEmptyDOMElement()
})

it('clears an invalid token and keeps execution unavailable after authentication fails', async () => {
  render(<><PreviewFeatures /><Example /></>)
  await waitFor(() => expect(calls('enabled')).toHaveLength(1))
  act(openPreviewFeatures)
  invoke.mockResolvedValueOnce(true).mockRejectedValueOnce('missing')
  fireEvent.click(screen.getByRole('switch', { name: 'Local Jupyter' }))
  fireEvent.click(await screen.findByText('Connect manually'))
  const token = await screen.findByLabelText('Jupyter token')
  fireEvent.change(token, { target: { value: 'invalid-token' } })
  invoke.mockRejectedValueOnce('auth')
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Connect to Jupyter' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Check your Jupyter token')
  expect(token).toHaveValue('')
  expect(screen.queryByText('Run Python')).toBeNull()
  expect(calls('execute')).toHaveLength(0)
})

it('stops only the current document and prevents a second run while it is busy', async () => {
  render(<><Example /><JupyterCell owner={owner} source="print(1)" /></>)
  await connect()
  let stop!: () => void
  invoke.mockImplementationOnce(() => new Promise((_resolve, reject) => {
    stop = () => reject('stopped')
  }))
  fireEvent.click(screen.getAllByRole('button', { name: 'Run Python' })[0])
  confirm()
  expect(screen.getByRole('button', { name: 'Run Python' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Stop and reset kernel' }))
  expect(calls('release')[0][1].request).toMatchObject({
    connection: 'session', document: calls('execute')[0][1].request.document,
  })
  await act(async () => stop())
  expect(screen.getByText('Stopped. Variables were cleared.')).toBeVisible()
  expect(screen.getAllByRole('button', { name: 'Run Python' })[1]).toBeEnabled()
  expect(calls('execute')).toHaveLength(1)
})

it('shares a kernel only for Python blocks in a registered local note and releases it on close', async () => {
  const content = [
    '```python\nx=1\n```',
    '```py\nx\n```',
    '```python-extra\nx\n```',
    '```js\nx\n```',
  ].join('\n\n')
  function Note() {
    useJupyterDocument(owner)
    return (
      <ThemeProvider>
        <MarkdownRenderer content={content} jupyterDocument={owner} />
        <MarkdownRenderer content={content} />
      </ThemeProvider>
    )
  }
  const { unmount } = render(<Note />)
  await connect()
  const buttons = screen.getAllByRole('button', { name: 'Run Python' })
  expect(buttons).toHaveLength(2)
  for (const [index, button] of buttons.entries()) {
    fireEvent.click(button)
    confirm()
    await waitFor(() => expect(screen.getAllByText('Finished')).toHaveLength(index + 1))
  }
  const runs = calls('execute').map(([, payload]) => payload.request)
  expect(runs.map((run) => run.code)).toEqual(['x=1', 'x'])
  expect(runs[0].document).toBe(runs[1].document)
  unmount()
  expect(calls('release')[0][1].request.document).toBe(runs[0].document)
})

it('offers Shift+Enter only in an editable Python block without committing controls or output', async () => {
  const commit = vi.fn()
  const value = JSON.stringify([
    { type: 'codeBlock', props: { language: 'python' }, content: 'print(42)' },
    { type: 'codeBlock', props: { language: 'javascript' }, content: 'alert(42)' },
  ])
  const view = render(<RecordBodyEditor format="richText" value={value} onCommit={commit} />)
  await connect()
  expect(await screen.findAllByRole('button', { name: 'Run Python' })).toHaveLength(1)
  const code = view.container.querySelector('pre code')!
  window.getSelection()!.collapse(code.firstChild, 0)
  const editor = view.container.querySelector('.bn-editor')!
  fireEvent.keyDown(editor, { key: 'Enter', shiftKey: true })
  expect(within(screen.getByRole('dialog')).getByText('print(42)')).toBeVisible()
  confirm()
  await screen.findByText('Finished')
  expect(commit).not.toHaveBeenCalled()
  view.rerender(<RecordBodyEditor editable={false} format="richText" value={value} onCommit={commit} />)
  expect(screen.queryByText('Run Python')).toBeNull()
  expect(screen.queryByText('Finished')).toBeNull()
  view.rerender(<RecordBodyEditor editable format="richText" value={value} onCommit={commit} />)
  expect(await screen.findByRole('button', { name: 'Run Python' })).toBeVisible()
  expect(screen.queryByText('Finished')).toBeNull()
  expect(calls('execute')).toHaveLength(1)
})

it('tracks the actual BlockNote language and source and excludes results from export', async () => {
  const editor = BlockNoteEditor.create({
    schema: recordBodySchema,
    initialContent: [{ type: 'codeBlock', props: { language: 'text' }, content: 'x = 6' }],
  })
  function Page() {
    useJupyterDocument(editor)
    return null
  }
  const host = document.createElement('div')
  document.body.append(host)
  try {
    render(<Page />)
    await act(async () => { editor.mount(host) })
    await connect()
    expect(screen.queryByText('Run Python')).toBeNull()
    const id = editor.document[0].id
    await act(async () => { editor.updateBlock(id, { props: { language: 'python' } }) })
    const before = JSON.stringify(editor.document)
    fireEvent.click(await screen.findByRole('button', { name: 'Run Python' }))
    confirm()
    await screen.findByText('Finished')
    expect(JSON.stringify(editor.document)).toBe(before)
    const html = editor.blocksToHTMLLossy(editor.document)
    expect(html).toContain('x = 6')
    expect(html).not.toMatch(/traceback|Run Python|jupyter|data:image/)
    await act(async () => { editor.updateBlock(id, { content: 'x = 8' }) })
    expect(screen.queryByText('Finished')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Run Python' }))
    expect(within(screen.getByRole('dialog')).getByText('x = 8')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(calls('execute')).toHaveLength(1)
    await act(async () => { editor.updateBlock(id, { props: { language: 'javascript' } }) })
    expect(screen.queryByText('Run Python')).toBeNull()
  } finally {
    await act(async () => { editor.unmount(); await Promise.resolve() })
    host.remove()
  }
})
