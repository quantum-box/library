import { useMemo, useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { useI18n } from '../../i18n'
import { getLibraryDataPropertyValue, type LibraryDataItem, type LibraryProperty } from '../../lib/recordsApi'

type NavigationNode = {
  key: string
  children: NavigationNode[]
  activePath?: boolean
} & ({ article: LibraryDataItem; label?: never } | { article?: never; label: string })

function articleNode(article: LibraryDataItem): NavigationNode {
  return { key: article.id, article, children: [] }
}

function buildPublicDocsNavigation(
  articles: LibraryDataItem[],
  property: LibraryProperty | undefined,
  dataId: string | undefined,
  otherLabel: string,
): NavigationNode[] | undefined {
  if (property?.typ === 'Parent') return buildArticleTree(articles, property.id, dataId)
  if (property?.typ !== 'Select' && property?.typ !== 'MultiSelect') return undefined

  const groups = new Map<string, NavigationNode>()
  const other: NavigationNode = { key: 'other', label: otherLabel, children: [] }
  for (const option of property.meta?.options ?? []) {
    const label = option.name || option.key
    if (label) groups.set(option.id, { key: `option:${option.id}`, label, children: [] })
  }

  for (const article of articles) {
    const value = getLibraryDataPropertyValue(article, property.id)
    const ids = property.typ === 'MultiSelect'
      ? value?.optionIds ?? []
      : value?.optionId ? [value.optionId] : []
    let categorized = false
    for (const id of new Set(ids)) {
      const group = groups.get(id)
      if (!group) continue
      categorized = true
      group.children.push(articleNode(article))
      if (article.id === dataId) group.activePath = true
    }
    if (!categorized) {
      other.children.push(articleNode(article))
      if (article.id === dataId) other.activePath = true
    }
  }
  return [...groups.values(), other].filter((group) => group.children.length > 0)
}

function buildArticleTree(articles: LibraryDataItem[], propertyId: string, dataId: string | undefined) {
  const nodes = new Map(articles.map((article) => [article.id, articleNode(article)]))
  const parents = new Map<string, string>()
  for (const article of articles) {
    const parent = getLibraryDataPropertyValue(article, propertyId)?.dataIds?.[0]
    if (parent && parent !== article.id && nodes.has(parent)) parents.set(article.id, parent)
  }

  // Parent edits validate cycles on the server. Break any legacy cycle so
  // that those articles still have a reachable entry in the public tree.
  const checked = new Set<string>()
  for (const article of articles) {
    const path = new Set<string>()
    let id: string | undefined = article.id
    while (id !== undefined && !checked.has(id) && !path.has(id)) {
      path.add(id)
      id = parents.get(id)
    }
    if (id !== undefined && path.has(id)) parents.delete(id)
    for (const visited of path) checked.add(visited)
  }

  let active = dataId
  while (active !== undefined) {
    const node = nodes.get(active)
    if (node) node.activePath = true
    active = parents.get(active)
  }

  const roots: NavigationNode[] = []
  for (const [id, node] of nodes) {
    const parent = parents.get(id)
    const parentNode = parent ? nodes.get(parent) : undefined
    if (parentNode) parentNode.children.push(node)
    else roots.push(node)
  }
  return roots
}

type NavigationProps = {
  dataId?: string
  articleLink: (article: LibraryDataItem) => ReactNode
}

export function PublicDocsNavigation({ articles, property, dataId, articleLink }: NavigationProps & {
  articles: LibraryDataItem[]
  property?: LibraryProperty
}) {
  const { t } = useI18n()
  const otherLabel = t('docs.uncategorized')
  const nodes = useMemo(() => buildPublicDocsNavigation(
    articles, property, dataId, otherLabel,
  ), [articles, property, dataId, otherLabel])
  if (!nodes) return articles.map(articleLink)
  return <NavigationList nodes={nodes} dataId={dataId} articleLink={articleLink} />
}

function NavigationList({ nodes, ...props }: NavigationProps & { nodes: NavigationNode[] }) {
  return (
    <ul className="docs-nav-list">
      {nodes.map((node) => <NavigationItem key={node.key} node={node} {...props} />)}
    </ul>
  )
}

function NavigationItem({ node, dataId, articleLink }: NavigationProps & { node: NavigationNode }) {
  const { t } = useI18n()
  const activeArticle = node.activePath ? dataId : undefined
  const [override, setOverride] = useState<{ articleId?: string; expanded: boolean }>()
  const expanded = override && override.articleId === activeArticle
    ? override.expanded
    : Boolean(node.activePath)
  const label = node.label ?? (node.article?.name || t('common.untitled'))
  const hasChildren = node.children.length > 0
  return (
    <li>
      <div className="docs-nav-row">
        {hasChildren && (
          <button
            type="button"
            className={node.article ? 'docs-nav-toggle' : 'docs-nav-group'}
            aria-expanded={expanded}
            aria-label={node.article ? t('docs.childPages', { title: label }) : undefined}
            onClick={() => setOverride({ articleId: activeArticle, expanded: !expanded })}
          >
            <ChevronRight size={14} aria-hidden="true" />
            {!node.article && <span>{label}</span>}
          </button>
        )}
        {node.article && articleLink(node.article)}
      </div>
      {hasChildren && expanded && (
        <NavigationList nodes={node.children} dataId={dataId} articleLink={articleLink} />
      )}
    </li>
  )
}
