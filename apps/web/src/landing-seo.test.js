import { describe, expect, it } from 'vitest'
import { landingLocation, legacyDestination } from './components/lp/seo'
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
  '/pricing/',
  '/en/pricing/',
  '/use-cases/',
  '/en/use-cases/',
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
    ['ja', 'home', '/', '人とAIのための'],
    ['en', 'home', '/en/', 'A world model'],
    ['ja', 'use-cases', '/use-cases/', '企業での活用'],
    ['en', 'use-cases', '/en/use-cases/', 'How teams use Library'],
    ['ja', 'pricing', '/pricing/', '料金とお見積もり'],
    ['en', 'pricing', '/en/pricing/', 'Usage-based pricing'],
  ])('renders %s %s and its canonical metadata before hydration', (lang, page, path, heading) => {
    const { body, head } = renderLanding(lang, page)
    const base = lang === 'ja' ? '/' : '/en/'
    const suffix = path.slice(base.length)
    expect(landingLocation(path)).toEqual({ lang, page })
    expect(body.match(/<h1\b/g)).toHaveLength(1)
    expect(body).toContain(heading)
    expect(body).toContain(`href="${base}use-cases/"`)
    expect(body).toContain(`href="${base}pricing/"`)
    const other = lang === 'ja' ? 'en' : 'ja'
    expect(body).toContain(`hrefLang="${other}"`)
    expect(body).toContain(`href="${lang === 'ja' ? '/en/' : '/'}${suffix}"`)
    expect(head).toContain(`rel="canonical" href="${publicOrigin + path}"`)
    expect(head).toContain(`hreflang="ja" href="${publicOrigin}/${suffix}"`)
    expect(head).toContain(`hreflang="en" href="${publicOrigin}/en/${suffix}"`)
    expect(head).toContain(`hreflang="x-default" href="${publicOrigin}/${suffix}"`)
    expect(head).toContain(`/brand/planet-library-share-${lang}.png`)
    expect(renderSitemap()).toContain(`<loc>${publicOrigin + path}</loc>`)
  })

  it.each(['ja', 'en'])('keeps the model on the %s homepage and the details on dedicated pages', lang => {
    const ja = lang === 'ja'
    const home = renderLanding(lang).body
    const cases = renderLanding(lang, 'use-cases').body
    const pricing = renderLanding(lang, 'pricing').body
    expect(home).toContain('id="features"')
    expect(home).toContain('id="challenges"')
    expect(home).toContain('id="roadmap"')
    expect(home).toContain('planet-library-earth.webp')
    expect(home).toContain(ja ? 'B案だけが目標を満たします' : 'Only plan B meets the goal.')
    expect(home).not.toMatch(/id="(?:capabilities|use-cases|pricing)"|Request Count|Request Unit|6,000万円|¥60M/)
    expect(cases).toContain('id="use-cases"')
    expect(cases).toContain('id="capabilities"')
    expect(cases).toContain(ja ? '4月に8人、10月に4人' : '8 in April, 4 in October')
    expect(cases).toContain(ja ? '6,000万円' : '¥60M')
    expect(cases).toContain(ja ? '出張規程' : 'Travel policy')
    expect(cases).not.toContain('id="pricing"')
    expect(pricing).toContain('id="pricing"')
    expect(pricing).toContain('Request Count')
    expect(pricing).toContain('Request Unit')
    expect(pricing).toContain(ja ? '2,000〜10,000円' : '¥2,000 – ¥10,000')
    expect(pricing).not.toContain('id="capabilities"')
  })

  it.each(['ja', 'en'])('preserves %s bookmarks without redirecting the live sections', lang => {
    const path = lang === 'ja' ? '/' : '/en/'
    expect(legacyDestination(lang, '#pricing')).toBe(`${path}pricing/`)
    expect(legacyDestination(lang, '#use-cases')).toBe(`${path}use-cases/`)
    expect(legacyDestination(lang, '#capabilities')).toBe(`${path}use-cases/#capabilities`)
    expect(legacyDestination(lang, '#features')).toBeNull()
    expect(landingLocation(`${path}use-cases`)).toEqual({ lang, page: 'use-cases' })
    expect(landingLocation(`${path}pricing/unknown`)).toBeUndefined()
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
    expect(sitemap.match(/hreflang="en"/g)).toHaveLength(6)
    expect(sitemap.match(/hreflang="x-default"/g)).toHaveLength(6)
  })

  it('summarizes all pages and the guides in llms.txt', () => {
    const text = renderLlmsTxt()
    expect(text).toMatch(/^# Planet Library\n/)
    for (const path of indexablePaths.filter(p => p.endsWith('/'))) {
      expect(text).toContain(`(${publicOrigin}${path})`)
    }
    expect(text).toContain('/public/library/userguide/')
  })

  it.each(indexablePaths)('replaces Pages preview noindex on the public host for %s', async path => {
    const response = await worker.fetch(request(path), env)
    expect(response.status).toBe(200)
    expect(response.headers.get('X-Robots-Tag')).toBe('index, follow, max-image-preview:large')
  })

  it.each(['/', '/en/pricing/', '/use-cases/'])('keeps previews of %s and their sitemaps out of search', async path => {
    const preview = 'pr123--planet-library.txcloud.app'
    const response = await worker.fetch(request(path, preview), env)
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow')
    const robots = await worker.fetch(request('/robots.txt', preview), env)
    expect(robots.headers.get('Content-Type')).toMatch(/^text\/plain/)
    expect(await robots.text()).not.toContain('Sitemap')
  })

  it.each([
    ['/?lang=en&utm_source=newsletter', '/en/?utm_source=newsletter'],
    ['/?lang=ja', '/'],
    ['/en', '/en/'],
    ['/pricing?campaign=demo', '/pricing/?campaign=demo'],
    ['/en/use-cases', '/en/use-cases/'],
    ['/pricing/?lang=en', '/en/pricing/'],
    ['/en/use-cases/?lang=ja&from=docs', '/use-cases/?from=docs'],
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
