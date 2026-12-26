import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'
import { Button } from '@tachyon-sdk/native-ui'
import { useCallback, useRef, useState } from 'react'
import { loadCatalog, useI18n } from '../i18n'
import { DataEditorHeader } from './DataEditorHeader'
import { PageTitle } from './PageTitle'
import { RecordBodyEditor, type RecordBodyEditorProps } from './RecordBodyEditor'

const artifactSource = `<!doctype html>
<html>
<head>
<style>
  body { font-family: system-ui, sans-serif; margin: 2rem; background: #f8fafc; }
  h1 { color: #1d4ed8; }
  button { padding: 0.5rem 1rem; border-radius: 0.375rem; border: 1px solid #1d4ed8; background: white; cursor: pointer; }
</style>
</head>
<body>
<h1>Sandboxed artifact</h1>
<p>Styles and scripts run inside the frame, cut off from the app.</p>
<button onclick="this.textContent = 'Clicked ' + (++this.dataset.n || (this.dataset.n = 1)) + '×'">Click me</button>
<p id="js">Scripts are blocked</p>
<script>document.getElementById('js').textContent = 'Scripts run in the sandbox ✔'</script>
</body>
</html>`

const richTextWithHtmlBlock = JSON.stringify([
  {
    id: 'b1',
    type: 'paragraph',
    content: [{ type: 'text', text: 'A rich text body with an embedded HTML artifact:', styles: {} }],
  },
  {
    id: 'b2',
    type: 'htmlPreview',
    props: { source: artifactSource },
    children: [],
  },
  {
    id: 'b3',
    type: 'paragraph',
    content: [{ type: 'text', text: 'Prose continues after the block.', styles: {} }],
  },
])

const markdownBody = [
  '# Release notes',
  '',
  'The editor keeps Markdown, HTML and RichText bodies in one component.',
  '',
  '```typescript',
  'const greet = (name: string) => `hi ${name}`',
  '```',
].join('\n')

const imagePreviewBody = JSON.stringify([
  {
    id: 'image-preview-intro',
    type: 'paragraph',
    content: [{
      type: 'text',
      text: '写真をタップすると拡大します。拡大後はピンチ、ダブルタップ、ホイール、画面右上のボタンでズームできます。',
      styles: {},
    }],
  },
  {
    id: 'image-preview-photo',
    type: 'image',
    props: {
      url: 'https://images.unsplash.com/photo-1500530855697-b586d89ba3ee?auto=format&fit=crop&w=1600&q=85',
      caption: '山あいの景色',
    },
    children: [],
  },
])

const meta = {
  title: 'Library/RecordBodyEditor',
  component: RecordBodyEditor,
  args: {
    onCommit: fn(),
  },
  decorators: [
    (Story) => (
      <div className="max-w-[720px] p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof RecordBodyEditor>

export default meta
type Story = StoryObj<typeof meta>

/** An Html Property opens as a sandboxed live preview, artifact-style. */
export const HtmlArtifact: Story = {
  args: {
    value: artifactSource,
    format: 'html',
  },
}

/** An empty Html Property opens on the Code tab, ready to write. */
export const HtmlArtifactEmpty: Story = {
  args: {
    value: '',
    format: 'html',
  },
}

/** A rich text body holding the custom htmlPreview block. */
export const RichTextWithHtmlBlock: Story = {
  args: {
    value: richTextWithHtmlBlock,
    format: 'richText',
  },
}

/** The read-only view of the same rich text body. */
export const RichTextWithHtmlBlockReadOnly: Story = {
  args: {
    value: richTextWithHtmlBlock,
    format: 'richText',
    editable: false,
  },
}

/** A Markdown body with a highlighted code block. */
export const MarkdownWithCode: Story = {
  args: {
    value: markdownBody,
  },
}

/**
 * With a repository to store them in, the image block offers an upload tab —
 * without one it can only embed an image that already has a URL.
 */
export const WithImageUploads: Story = {
  args: {
    value: markdownBody,
    surface: 'page',
    imageTarget: { org: 'acme', repo: 'handbook' },
  },
}

/** Try the full-screen image preview and zoom gestures. */
export const ImagePreviewZoom: Story = {
  name: '写真の拡大とズーム',
  globals: { locale: 'ja' },
  args: {
    value: imagePreviewBody,
    format: 'richText',
    editable: false,
    surface: 'page',
  },
  decorators: [
    (Story) => <div className="mx-auto max-w-4xl py-6"><Story /></div>,
  ],
}

/** A diagram too wide to read in the page column. */
export const DiagramPreviewZoom: Story = {
  name: '図の拡大とズーム',
  globals: { locale: 'ja' },
  args: {
    value: JSON.stringify([{
      id: 'wide-diagram',
      type: 'codeBlock',
      props: { language: 'mermaid' },
      content: [{
        type: 'text',
        text: `flowchart LR
  Chrome -->|パスキー| Ext[macOSの自動入力の拡張]
  Chrome -->|パスワードとTOTP| CE[Chromeの拡張機能]
  Safari --> Ext
  CE --> Host[Chrome用の接続プログラム]
  subgraph Mac
    App[アプリ] --> D[保管庫デーモン]
    Ext --> D
    Host --> D
    D --> DB[(暗号文だけのDB)]
    D -->|ルールで許した鍵だけ| P[代行プロセス]
    AI[AI・git・ssh] --> P
  end
  D <-->|暗号文だけ| S[同期サーバー]
  S <-->|暗号文だけ| I[iPhoneアプリ]
  P --> G[GitHubなど]`,
        styles: {},
      }],
      children: [],
    }]),
    format: 'richText',
    editable: false,
    surface: 'page',
  },
  decorators: [
    (Story) => <div className="mx-auto max-w-4xl py-6"><Story /></div>,
  ],
}

const untitled = '無題'
const parentTitle = 'リリースノート'
const parentId = 'release-notes'
const parentPath = `acme / Handbook / ${parentTitle}`
const renamedChildTitle = '公開前チェック'
const childPagePath = '/acme/handbook/data/'
const childPageBody = JSON.stringify([
  {
    id: 'release-overview',
    type: 'paragraph',
    content: [{ type: 'text', text: '公開前に確認する項目を子ページにまとめます。', styles: {} }],
  },
  {
    id: 'release-schedule',
    type: 'paragraph',
    content: [{
      type: 'link',
      href: 'https://example.com/release-schedule',
      content: [{ type: 'text', text: '公開スケジュール', styles: {} }],
    }],
  },
  { id: 'child-page-insertion', type: 'paragraph', content: [] },
])
const createChildPage = fn<NonNullable<RecordBodyEditorProps['onCreateChildPage']>>(async (id, name) => ({
  name,
  href: `${childPagePath}${id}`,
}))
const childPageStory = {
  globals: { locale: 'ja' },
  beforeEach: async () => {
    await loadCatalog('ja')
  },
  args: {
    value: childPageBody,
    format: 'richText',
    surface: 'page',
    onCreateChildPage: createChildPage,
  },
  decorators: [
    (Story) => <div className="mx-auto max-w-2xl py-6"><Story /></div>,
  ],
  render: (args) => <ChildPagePreview {...args} />,
} satisfies Story

function ChildPagePreview({ pasteExample, ...args }: RecordBodyEditorProps & {
  pasteExample?: { id: string; name: string }
}) {
  const { t } = useI18n()
  const [parentBody, setParentBody] = useState(args.value)
  const [child, setChild] = useState<{ href: string; title: string }>()
  const [exampleIsChild, setExampleIsChild] = useState(false)
  const titles = useRef(new Map<string, string>())
  const editorSection = useRef<HTMLElement>(null)
  const exampleHref = pasteExample ? `${childPagePath}${pasteExample.id}` : undefined
  const resolveExample = useCallback(
    async (id: string) => pasteExample?.id === id ? pasteExample : undefined,
    [pasteExample],
  )

  const pasteSampleUrl = () => {
    const editor = editorSection.current?.querySelector<HTMLElement>('.bn-editor[contenteditable="true"]')
    if (!editor || !exampleHref) return
    const paragraph = Array.from(editor.querySelectorAll('p:not(.library-child-page-source)')).at(-1)
    editor.focus()
    if (paragraph) editor.ownerDocument.getSelection()?.collapse(paragraph, paragraph.childNodes.length)
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', new URL(exampleHref, window.location.href).href)
    editor.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
  }

  if (child) {
    const ancestors = child.href === exampleHref && !exampleIsChild ? [] : [{ id: parentId, name: parentTitle }]
    return (
      <>
        <DataEditorHeader
          organization="acme"
          repository="handbook"
          item={{ id: child.href.slice(childPagePath.length), name: child.title }}
          ancestors={ancestors}
          dataPath={childPagePath}
          onBack={() => setChild(undefined)}
          onOpenData={() => setChild(undefined)}
        />
        <div className="px-4 pt-7">
          <PageTitle value={child.title} onCommit={(title) => {
            titles.current.set(child.href, title)
            setChild({ ...child, title })
          }} />
          <RecordBodyEditor key="child" value="[]" format="richText" surface="page" onCommit={args.onCommit} />
        </div>
      </>
    )
  }
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-3xl font-semibold">{parentTitle}</h1>
        {exampleHref && (
          <Button size="sm" variant="secondary" onClick={pasteSampleUrl}>
            {t('editor.pastePageSample')}
          </Button>
        )}
      </div>
      <section ref={editorSection} onClickCapture={(event) => {
        const href = event.target instanceof Element
          ? event.target.closest('a[href]')?.getAttribute('href')
          : undefined
        if (!href) return
        const path = href.startsWith(`${window.location.origin}/`) ? new URL(href).pathname : href
        if (!path.startsWith(childPagePath)) return
        event.preventDefault()
        event.stopPropagation()
        const exampleTitle = path === exampleHref ? pasteExample?.name : undefined
        setChild({ href: path, title: titles.current.get(path) ?? exampleTitle ?? untitled })
      }}>
        <RecordBodyEditor
          {...args}
          value={parentBody}
          onResolvePastedPage={pasteExample ? resolveExample : args.onResolvePastedPage}
          onMovePastedPage={pasteExample ? async () => {
            setExampleIsChild(true)
            return pasteExample
          } : args.onMovePastedPage}
          childPageParentPath={parentPath}
          onCommit={(body) => {
            setParentBody(body)
            return args.onCommit(body)
          }}
          watchChildPageTitle={(href, showTitle) => {
            const title = titles.current.get(href)
            if (title) showTitle(title)
            return undefined
          }}
        />
      </section>
    </>
  )
}

async function openCreateChildMenu(canvasElement: HTMLElement) {
  const editor = within(canvasElement)
  await expect(await editor.findByText('公開前に確認する項目を子ページにまとめます。')).toBeVisible()
  const paragraph = canvasElement.querySelector<HTMLElement>('[data-id="child-page-insertion"] p')!
  await userEvent.click(paragraph)
  await userEvent.keyboard('/child')
  const preview = within(canvasElement.ownerDocument.body)
  return preview.findByRole('option', { name: /子ページを作成/ })
}

export const ChildPageFromRichText: Story = {
  ...childPageStory,
  name: '/child で子ページを作成',
  play: async ({ canvasElement }) => {
    await expect(await openCreateChildMenu(canvasElement)).toBeVisible()
  },
}

export const ChildPageLinkInserted: Story = {
  ...childPageStory,
  name: '本文に表示した子ページとURLリンク',
  play: async ({ canvasElement }) => {
    await userEvent.click(await openCreateChildMenu(canvasElement))
    const preview = within(canvasElement)
    const link = await preview.findByRole('link', { name: untitled })
    await expect(preview.getByRole('heading', { name: parentTitle })).toBeVisible()
    await expect(link).toHaveAttribute('href', expect.stringMatching(/^\/acme\/handbook\/data\/data_/))
    await expect(link).toHaveStyle({
      display: 'inline-flex',
      'text-decoration-line': 'none',
      'border-top-width': '0px',
      'background-color': 'rgba(0, 0, 0, 0)',
    })
    await expect(within(link).getByText(untitled)).toHaveStyle({ 'text-decoration-line': 'underline' })
    await expect(preview.getByRole('link', { name: '公開スケジュール' })).toHaveStyle({ display: 'inline' })
    await expect(createChildPage).toHaveBeenCalledWith(expect.stringMatching(/^data_/), untitled)
  },
}

async function renameChildInStory(canvasElement: HTMLElement) {
  await userEvent.click(await openCreateChildMenu(canvasElement))
  const preview = within(canvasElement)
  await userEvent.click(await preview.findByRole('link', { name: untitled }))
  await userEvent.click(await preview.findByRole('heading', { name: untitled }))
  const input = preview.getByRole('textbox', { name: 'データ名' })
  await userEvent.clear(input)
  await userEvent.type(input, `${renamedChildTitle}{Enter}`)
  const breadcrumb = preview.getByRole('navigation', { name: 'ページの階層' })
  await userEvent.click(within(breadcrumb).getByRole('link', { name: parentTitle }))
  await expect(preview.getByRole('heading', { name: parentTitle })).toBeVisible()
  return preview.findByRole('link', { name: renamedChildTitle })
}

export const ChildPageTitleUpdated: Story = {
  ...childPageStory,
  name: 'タイトル変更後の親ページ',
  play: async ({ canvasElement }) => {
    await expect(await renameChildInStory(canvasElement)).toBeVisible()
  },
}

export const ChildPageHierarchy: Story = {
  ...childPageStory,
  name: '子ページのパンくず',
  play: async ({ canvasElement }) => {
    await userEvent.click(await renameChildInStory(canvasElement))
    const header = within(canvasElement).getByRole('banner')
    const breadcrumb = within(header).getByRole('navigation', { name: 'ページの階層' })
    await expect(within(breadcrumb).getByRole('link', { name: parentTitle })).toBeVisible()
    await expect(within(breadcrumb).getByText(renamedChildTitle)).toHaveAttribute('aria-current', 'page')
  },
}

export const ChildPageHoverPreview: Story = {
  ...childPageStory,
  name: '子ページのホバープレビュー',
  play: async ({ canvasElement }) => {
    const link = await renameChildInStory(canvasElement)
    await userEvent.hover(link)
    const path = await within(canvasElement.ownerDocument.body).findByText(parentPath)
    const preview = path.closest('a')!
    await expect(preview).toHaveAccessibleName(renamedChildTitle)
    await expect(preview).toHaveProperty('href', (link as HTMLAnchorElement).href)
  },
}

const pastedPageExample = { id: 'release-checklist', name: renamedChildTitle }

export const PastePageLink: Story = {
  ...childPageStory,
  name: 'ページURLを貼り付けて紐づける',
  args: {
    ...childPageStory.args,
    childPageLinkTarget: { org: 'acme', repo: 'handbook', dataId: parentId },
  },
  render: (args) => <ChildPagePreview {...args} pasteExample={pastedPageExample} />,
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'サンプルURLを貼り付け' }))
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog', { name: 'ページリンクを貼り付け' })
    await waitFor(async () => {
      await expect(within(dialog).getByText(pastedPageExample.name)).toBeVisible()
    })
    await expect(within(dialog).getByRole('button', { name: 'メンション' })).toBeEnabled()
    await expect(within(dialog).getByRole('button', { name: '子ページ' })).toBeEnabled()
  },
}
