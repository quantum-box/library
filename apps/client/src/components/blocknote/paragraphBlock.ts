import {
  addDefaultPropsExternalHTML,
  createBlockSpec,
  createExtension,
  createParagraphBlockSpec,
  isLinkInlineContent,
  type ExtensionOptions,
} from '@blocknote/core'
import { attachChildPagePreview } from './childPagePreview'
import { repositoryDataId } from '../../lib/libraryTable/childPageLink'

export type WatchChildPageTitle = (href: string, showTitle: (title: string) => void) => (() => void) | undefined

export const ChildPageExtension = createExtension(
  ({ options }: ExtensionOptions<{
    watch?: WatchChildPageTitle
    getParentPath: () => string | undefined
  }>) => ({
    key: 'childPages',
    ...options,
  }),
)

const paragraph = createParagraphBlockSpec()
const paragraphConfig = {
  ...paragraph.config,
  propSchema: {
    ...paragraph.config.propSchema,
    childPage: { default: undefined, type: 'boolean' },
  },
} as const

function renderParagraph() {
  const dom = document.createElement('p')
  return { dom, contentDOM: dom }
}

// Keep the link as standard paragraph content so readers and exports that
// only know the default BlockNote schema can still display and open it.
export const paragraphBlock = createBlockSpec<'paragraph', typeof paragraphConfig.propSchema, 'inline'>(
  paragraphConfig,
  {
    meta: paragraph.implementation.meta,
    runsBefore: paragraph.implementation.runsBefore,
    parse: (element) => paragraph.implementation.parse?.(element),
    render(block, editor) {
      const view = renderParagraph()
      const [link] = block.content
      if (
        this.renderType !== 'nodeView' || !block.props.childPage || block.content.length !== 1 ||
        !link || !isLinkInlineContent(link) || !repositoryDataId(link.href)
      ) {
        return view
      }

      // This label belongs to the node view. Resolving it never changes the
      // stored link, the document's undo history or a collaborative edit.
      const card = document.createElement('a')
      card.href = link.href
      card.className = 'library-child-page-link'
      card.contentEditable = 'false'
      const label = document.createElement('span')
      card.append(label)
      const childPages = editor.getExtension(ChildPageExtension)
      const preview = childPages?.getParentPath()
        ? attachChildPagePreview(card, childPages.getParentPath)
        : undefined
      const showTitle = (title: string) => {
        if (label.textContent === title) return
        label.textContent = title
        if (preview) preview.setTitle(title)
        else card.title = title
      }
      showTitle(link.content.map((part) => part.text).join(''))
      const unwatch = childPages?.watch?.(link.href, showTitle)

      view.contentDOM.classList.add('library-child-page-source')
      view.contentDOM.setAttribute('aria-hidden', 'true')
      const dom = document.createElement('div')
      dom.className = 'library-child-page'
      dom.append(card, view.contentDOM)
      return {
        dom,
        contentDOM: view.contentDOM,
        destroy() {
          preview?.destroy()
          unwatch?.()
        },
        // Only changes inside the editable paragraph belong to the document.
        ignoreMutation: ({ type, target }: { type: string; target: Node }) =>
          type !== 'selection' && card.contains(target),
      }
    },
    toExternalHTML: ({ props }) => {
      const view = renderParagraph()
      addDefaultPropsExternalHTML(props, view.dom)
      return view
    },
  },
  paragraph.extensions,
)()
