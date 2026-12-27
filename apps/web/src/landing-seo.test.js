import { describe, expect, it } from 'vitest'
import worker from '../public/_worker.js'
import { renderLanding, renderLlmsTxt, renderPageSitemap, renderSitemap } from './landing-prerender'

const publicOrigin = 'https://txlibrary.com'
const pagesOrigin = 'https://deployment.planet-library.pages.dev'

function request(path, host = 'txlibrary.com') {
  return new Request(pagesOrigin + path, { headers: { 'X-Forwarded-Host': host } })
}

const indexablePaths = [
  '/',
  '/en/',
  '/sitemap.xml',
  '/sitemap-pages.xml',
  '/llms.txt',
  '/favicon.ico',
  '/brand/planet-library-logo-512.png',
  '/brand/planet-library-share-ja.png',
  '/brand/planet-library-share-en.png',
]

const env = {
  ASSETS: {
    fetch(assetRequest) {
      const path = new URL(assetRequest.url).pathname
      const status = indexablePaths.includes(path) ? 200 : 404
      return new Response(path, {
        status,
        headers: { 'X-Robots-Tag': 'noindex', 'Content-Type': 'text/html' },
      })
    },
  },
}

describe('public landing SEO', () => {
  it.each([
    ['ja', '/', /社内ナレッジ基盤/],
    ['en', '/en/', /A knowledge base/],
  ])('renders %s copy and canonical metadata in the initial HTML', (lang, path, heading) => {
    const { body, head } = renderLanding(lang)
    expect(body).toMatch(heading)
    expect(body).toContain('id="use-cases"')
    expect(body).toContain(`hrefLang="${lang === 'ja' ? 'en' : 'ja'}"`)
    expect(head).toContain(`rel="canonical" href="${publicOrigin + path}"`)
    expect(head).toContain(`hreflang="ja" href="${publicOrigin}/"`)
    expect(head).toContain(`hreflang="en" href="${publicOrigin}/en/"`)
    expect(head).toContain(`/brand/planet-library-share-${lang}.png`)
    expect(renderPageSitemap()).toContain(`<loc>${publicOrigin + path}</loc>`)
  })

  it('describes the product as a SoftwareApplication in JSON-LD', () => {
    const { head } = renderLanding('ja')
    const json = head.match(/<script type="application\/ld\+json">(.*)<\/script>/)[1]
    const graph = JSON.parse(json)['@graph']
    const app = graph.find(node => node['@type'] === 'SoftwareApplication')
    expect(app).toMatchObject({ name: 'Planet Library', operatingSystem: 'Web' })
    expect(app.image).toBe(`${publicOrigin}/brand/planet-library-logo-512.png`)
    const page = graph.find(node => node['@type'] === 'WebPage')
    expect(page.about).toEqual({ '@id': app['@id'] })
  })

  it('lists hreflang alternates for every page in the sitemap', () => {
    const sitemap = renderPageSitemap()
    expect(sitemap).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"')
    expect(sitemap.match(/hreflang="en"/g)).toHaveLength(2)
    expect(sitemap.match(/hreflang="x-default"/g)).toHaveLength(2)
  })

  it('submits the landing pages and the user guide from one sitemap index', () => {
    const locations = [...renderSitemap().matchAll(/<loc>(.*?)<\/loc>/g)].map(match => match[1])
    expect(locations).toEqual([
      `${publicOrigin}/sitemap-pages.xml`,
      'https://app.txlibrary.com/public/library/userguide/sitemap.xml?page=1',
    ])
  })

  it('summarizes both pages and the guides in llms.txt', () => {
    const text = renderLlmsTxt()
    expect(text).toMatch(/^# Planet Library\n/)
    expect(text).toContain(`(${publicOrigin}/en/)`)
    expect(text).toContain('/public/library/userguide/')
  })

  it.each(indexablePaths)('replaces Pages preview noindex on the public host for %s', async path => {
    const response = await worker.fetch(request(path), env)
    expect(response.status).toBe(200)
    expect(response.headers.get('X-Robots-Tag')).toBe('index, follow, max-image-preview:large')
  })

  it('redirects plain http on the public host to https', async () => {
    const insecure = request('/en/?utm_source=x')
    insecure.headers.set('X-Forwarded-Proto', 'http')
    const response = await worker.fetch(insecure, env)
    expect(response.status).toBe(301)
    expect(response.headers.get('Location')).toBe(`${publicOrigin}/en/?utm_source=x`)
  })

  it('keeps previews out of search and omits sitemap discovery on their robots.txt', async () => {
    const preview = 'pr123--planet-library.txcloud.app'
    const response = await worker.fetch(request('/', preview), env)
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow')
    const robots = await worker.fetch(request('/robots.txt', preview), env)
    expect(robots.headers.get('Content-Type')).toMatch(/^text\/plain/)
    expect(await robots.text()).not.toContain('Sitemap')
  })

  it.each(['/', '/en/?utm_source=x', '/sitemap.xml'])(
    'moves %s on the former host to txlibrary.com',
    async path => {
      const response = await worker.fetch(request(path, 'planet-library.txcloud.app'), env)
      expect(response.status).toBe(301)
      expect(response.headers.get('Location')).toBe(publicOrigin + path)
    }
  )

  it.each([
    ['/?lang=en&utm_source=newsletter', '/en/?utm_source=newsletter'],
    ['/?lang=ja', '/'],
    ['/en', '/en/'],
  ])('permanently redirects %s to %s', async (path, location) => {
    const response = await worker.fetch(request(path), env)
    expect(response.status).toBe(308)
    expect(response.headers.get('Location')).toBe(location)
  })

  it.each([
    ['/sign_in', '/'],
    ['/auth/callback?code=secret', '/'],
    ['/v1beta/organization/new', '/'],
    ['/v1beta/example', '/'],
    ['/v1beta/example/team/settings', '/example/team'],
    ['/v1beta/example/team/data/new', '/example/team'],
    ['/v1beta/example/team/data/data_123', '/example/team/data/data_123'],
  ])('sends the retired app URL %s to the client', async (path, to) => {
    const response = await worker.fetch(request(path), env)
    expect(response.status).toBe(302)
    expect(response.headers.get('Location')).toBe(`https://app.txlibrary.com${to}`)
  })

  it.each(['/missing', '/app', '/app.html'])('returns a non-indexable 404 at %s', async path => {
    const response = await worker.fetch(request(path), env)
    expect(response.status).toBe(404)
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow')
  })
})
