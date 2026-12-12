import { describe, expect, it } from 'vitest'
import worker from '../public/_worker.js'
import { renderLanding, renderLlmsTxt, renderSitemap } from './landing-prerender'

const publicOrigin = 'https://planet-library.txcloud.app'
const pagesOrigin = 'https://deployment.planet-library.pages.dev'

function request(path, host = 'planet-library.txcloud.app') {
  return new Request(pagesOrigin + path, { headers: { 'X-Forwarded-Host': host } })
}

const indexablePaths = [
  '/',
  '/en/',
  '/sitemap.xml',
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
      const status = [...indexablePaths, '/app'].includes(path) ? 200 : 404
      return new Response(path, {
        status,
        headers: { 'X-Robots-Tag': 'noindex', 'Content-Type': 'text/html' },
      })
    },
  },
}

describe('public landing SEO', () => {
  it.each([
    ['ja', '/', /知識をつなぎ、/],
    ['en', '/en/', /Connect the facts/],
  ])('renders %s copy and canonical metadata in the initial HTML', (lang, path, heading) => {
    const { body, head } = renderLanding(lang)
    expect(body).toMatch(heading)
    expect(body).toContain('id="use-cases"')
    expect(body).toContain('id="capabilities"')
    expect(body).toContain(lang === 'ja' ? '4月に8人、10月に4人' : '8 in April, 4 in October')
    expect(body).toContain(lang === 'ja' ? '6,000万円' : '¥60M')
    expect(body).toContain(`hrefLang="${lang === 'ja' ? 'en' : 'ja'}"`)
    expect(head).toContain(`rel="canonical" href="${publicOrigin + path}"`)
    expect(head).toContain(`hreflang="ja" href="${publicOrigin}/"`)
    expect(head).toContain(`hreflang="en" href="${publicOrigin}/en/"`)
    expect(head).toContain(`/brand/planet-library-share-${lang}.png`)
    expect(renderSitemap()).toContain(`<loc>${publicOrigin + path}</loc>`)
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
    const sitemap = renderSitemap()
    expect(sitemap).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"')
    expect(sitemap.match(/hreflang="en"/g)).toHaveLength(2)
    expect(sitemap.match(/hreflang="x-default"/g)).toHaveLength(2)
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

  it('keeps previews out of search and omits sitemap discovery on their robots.txt', async () => {
    const preview = 'pr123--planet-library.txcloud.app'
    const response = await worker.fetch(request('/', preview), env)
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow')
    const robots = await worker.fetch(request('/robots.txt', preview), env)
    expect(robots.headers.get('Content-Type')).toMatch(/^text\/plain/)
    expect(await robots.text()).not.toContain('Sitemap')
  })

  it.each([
    ['/?lang=en&utm_source=newsletter', '/en/?utm_source=newsletter'],
    ['/?lang=ja', '/'],
    ['/en', '/en/'],
  ])('permanently redirects %s to %s', async (path, location) => {
    const response = await worker.fetch(request(path), env)
    expect(response.status).toBe(308)
    expect(response.headers.get('Location')).toBe(location)
  })

  it.each(['/sign_in', '/v1beta/example/team/data/data_123'])('serves the non-indexable app shell at %s', async path => {
    const response = await worker.fetch(request(path), env)
    expect(response.status).toBe(200)
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow')
    expect(await response.text()).toBe('/app')
  })

  it.each(['/missing', '/app', '/app.html'])('returns a non-indexable 404 at %s', async path => {
    const response = await worker.fetch(request(path), env)
    expect(response.status).toBe(404)
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow')
  })
})
