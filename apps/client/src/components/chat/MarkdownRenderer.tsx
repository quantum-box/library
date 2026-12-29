import { useContext, useMemo } from 'react'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter'
import { oneDark, oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism'
import type { Components } from 'react-markdown'
import { useTheme } from '../../contexts/ThemeContext'
import { useI18n } from '../../i18n'
import { handleExternalLinkClick } from '../../lib/desktop/openExternalUrl'
import { isPython, type NotebookImage } from '../../lib/notebook'
import { JupyterCell } from '../desktop/JupyterCell'
import { linkNotebookNames, MarkdownLinkContext } from './markdownLinks'

function useMarkdownComponents(jupyterDocument?: object) {
  const renderLink = useContext(MarkdownLinkContext)
  const { resolved } = useTheme()
  const { t } = useI18n()
  const syntaxTheme = resolved === 'dark' ? oneDark : oneLight

  const components = useMemo<Components>(() => ({
    code({ className, children, ...props }) {
      const match = /(?:^|\s)language-(\S+)/.exec(className || '')
      const codeString = String(children).replace(/\n$/, '')

      if (match) {
        return (
          <div className="my-2 rounded-lg overflow-hidden bg-code">
            <div className="flex items-center justify-between px-3 py-1.5 text-xs bg-surface-hover text-subtle">
              <span>{match[1]}</span>
              <button
                onClick={() => navigator.clipboard.writeText(codeString)}
                className="hover:opacity-80 transition-opacity cursor-pointer text-muted"
              >
                {t('common.copy')}
              </button>
            </div>
            <SyntaxHighlighter
              style={syntaxTheme}
              language={match[1]}
              PreTag="div"
              customStyle={{
                margin: 0,
                padding: '12px 16px',
                background: 'var(--bg-code)',
                fontSize: '13px',
              }}
            >
              {codeString}
            </SyntaxHighlighter>
            {jupyterDocument && isPython(match[1]) && (
              <JupyterCell owner={jupyterDocument} source={codeString} />
            )}
          </div>
        )
      }

      return (
        <code
          className="px-1.5 py-0.5 rounded text-sm bg-surface-hover text-code-text"
          {...props}
        >
          {children}
        </code>
      )
    },
  p({ children }) {
    return <p className="mb-3 leading-relaxed last:mb-0">{children}</p>
  },
  ul({ children }) {
    return <ul className="mb-3 ml-5 list-disc space-y-1">{children}</ul>
  },
  ol({ children }) {
    return <ol className="mb-3 ml-5 list-decimal space-y-1">{children}</ol>
  },
  li({ children }) {
    return <li className="leading-relaxed">{children}</li>
  },
  h1({ children }) {
    return <h1 className="text-xl font-bold mb-3 mt-4">{children}</h1>
  },
  h2({ children }) {
    return <h2 className="text-lg font-bold mb-2 mt-3">{children}</h2>
  },
  h3({ children }) {
    return <h3 className="text-base font-semibold mb-2 mt-3">{children}</h3>
  },
  blockquote({ children }) {
    return (
      <blockquote className="my-3 pl-4 border-l-2 italic border-accent text-muted">
        {children}
      </blockquote>
    )
  },
  table({ children }) {
    return (
      <div className="my-3 overflow-x-auto overscroll-x-contain rounded-lg border border-border">
        <table className="w-full text-sm">{children}</table>
      </div>
    )
  },
  th({ children }) {
    return (
      <th className="px-3 py-2 text-left text-xs font-semibold bg-surface-hover text-muted border-b border-border">
        {children}
      </th>
    )
  },
  td({ children }) {
    return (
      <td className="px-3 py-2 border-b border-border">
        {children}
      </td>
    )
  },
  a({ href, children }) {
    const className = 'underline underline-offset-2 hover:opacity-80 transition-opacity text-primary'
    const link = href && renderLink?.(href, children, className)
    if (link) return <>{link}</>
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={handleExternalLinkClick}
        className={className}
      >
        {children}
      </a>
    )
  },
    hr() {
      return <hr className="my-4 border-border" />
    },
  }), [syntaxTheme, jupyterDocument, t, renderLink])
  return { components, renderLink }
}

// Notebook attachments belong to a single Markdown cell. Resolve exactly
// that cell's image names, with no network, filesystem or raw data URLs.
function attachedImage(url: string, images: Record<string, NotebookImage>) {
  if (!url.startsWith('attachment:')) return
  let name = url.slice('attachment:'.length)
  if (!Object.hasOwn(images, name)) {
    try { name = decodeURIComponent(name) } catch { return }
  }
  if (!Object.hasOwn(images, name)) return
  const image = images[name]
  if (image.kind === 'png' || image.kind === 'jpeg') {
    return `data:image/${image.kind};base64,${image.value}`
  }
}

export function MarkdownRenderer({ content, allowImages = true, jupyterDocument }: {
  content: string
  allowImages?: boolean | Record<string, NotebookImage>
  jupyterDocument?: object
}) {
  const { components, renderLink } = useMarkdownComponents(jupyterDocument)
  const attachments = typeof allowImages === 'object' ? allowImages : undefined
  return (
    <div className="text-sm text-foreground">
      <ReactMarkdown
        remarkPlugins={renderLink ? [remarkGfm, linkNotebookNames] : [remarkGfm]}
        components={components}
        disallowedElements={allowImages ? undefined : ['img']}
        urlTransform={attachments ? (url, key) => key === 'src'
          ? attachedImage(url, attachments) : defaultUrlTransform(url) : undefined}
        allowElement={attachments ? (node) => node.tagName !== 'img' || !!node.properties.src : undefined}
      >
        {content}
      </ReactMarkdown>
    </div>
  )
}
