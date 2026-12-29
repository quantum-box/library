export interface RepositoryDocument {
  path: string
  cellId?: string
}

function cellId(params: URLSearchParams) {
  const id = params.get('cell-id')
  return id && /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : undefined
}

// Keep private filenames out of HTTP requests and referrers. Use the raw
// href: the router's decoded hash can contain a literal '&' or '+' in a name.
export function documentHash({ path, cellId }: RepositoryDocument) {
  const params = new URLSearchParams({ file: path })
  if (cellId) params.set('cell-id', cellId)
  return params.toString()
}

export function readDocumentHash(href: string): RepositoryDocument | undefined {
  const hash = href.indexOf('#')
  if (hash < 0) return
  const params = new URLSearchParams(href.slice(hash + 1))
  const path = params.get('file')
  if (path) return { path, cellId: cellId(params) }
}

// undefined leaves ordinary links alone. null means an unavailable document:
// don't open it as an app route or try to fetch a path outside the listing.
export function resolveDocumentLink(
  from: string, href: string, files: ReadonlySet<string>,
): RepositoryDocument | null | undefined {
  if (!href || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) return
  const [address, fragment] = href.split('#', 2)
  const id = cellId(new URLSearchParams(fragment))
  if (!address && id && /\.ipynb$/i.test(from)) {
    return files.has(from) ? { path: from, cellId: id } : null
  }
  const [raw] = address.split('?', 1)
  if (!/\.(?:md|ipynb)$/i.test(raw)) return
  if (raw.startsWith('/') || raw.includes('\\')) return null

  const parts = from.split('/').slice(0, -1)
  for (const segment of raw.split('/')) {
    let name: string
    try { name = decodeURIComponent(segment) } catch { return null }
    if (!name || name === '.') continue
    if (name === '..') {
      if (!parts.length) return null
      parts.pop()
    } else {
      if (/[/\\\p{Cc}]/u.test(name)) return null
      parts.push(name)
    }
  }
  const path = parts.join('/')
  return files.has(path) ? { path, cellId: /\.ipynb$/i.test(path) ? id : undefined } : null
}
