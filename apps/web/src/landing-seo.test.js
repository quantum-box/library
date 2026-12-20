import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import worker from '../public/_worker.js'
import { landingLocation, legacyDestination } from './components/lp/seo'
import { renderLanding, renderLlmsTxt, renderSitemap } from './landing-prerender'

const publicOrigin = 'https://planet-library.txcloud.app'
const pagesOrigin = 'https://deployment.planet-library.pages.dev'

function request(path, host = 'planet-library.txcloud.app') {
  return new Request(pagesOrigin + path, { headers: { 'X-Forwarded-Host': host } })
}

const tourSlugs = ['connections', 'history', 'scenarios', 'ai']
const productViews = ['table', 'page', 'board', 'plan']
const indexablePaths = [
  ...productViews.flatMap(view => [`/brand/product/${view}-ja.jpg`, `/brand/product/${view}-en.jpg`]),
  ...tourSlugs.flatMap(name => [
    `/${name}/`,
    `/en/${name}/`,
    `/brand/hoshimi/${name}-ja.jpg`,
    `/brand/hoshimi/${name}-en.jpg`,
  ]),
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
    ['ja', 'home', '/', 'あの日の記録から、'],
    ['en', 'home', '/en/', 'Revisit the past.'],
    ['ja', 'use-cases', '/use-cases/', '企業での活用'],
    ['en', 'use-cases', '/en/use-cases/', 'How teams use Library'],
    ['ja', 'pricing', '/pricing/', '料金とお見積もり'],
    ['en', 'pricing', '/en/pricing/', 'Usage-based pricing'],
    ['ja', 'connections', '/connections/', 'ひとつの数字から、'],
    ['en', 'connections', '/en/connections/', 'One number.'],
    ['ja', 'history', '/history/', 'あの日の判断を、'],
    ['en', 'history', '/en/history/', 'See what people'],
    ['ja', 'scenarios', '/scenarios/', '同じ今日から、'],
    ['en', 'scenarios', '/en/scenarios/', 'One starting point.'],
    ['ja', 'ai', '/ai/', 'AIが提案し、'],
    ['en', 'ai', '/en/ai/', 'AI proposes.'],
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
    const image = tourSlugs.includes(page)
      ? `/brand/hoshimi/${page}-${lang}.jpg`
      : `/brand/planet-library-share-${lang}.png`
    expect(head).toContain(`property="og:image" content="${publicOrigin}${image}"`)
    expect(head).toContain(`name="twitter:image" content="${publicOrigin}${image}"`)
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
    expect(home).toContain('id="tour"')
    const tour = home.split('id="tour"')[1].split('</section>')[0]
    for (const slug of tourSlugs) {
      const prefix = ja ? '/' : '/en/'
      expect(tour).toContain(`href="${prefix}${slug}/"`)
      expect(landingLocation(prefix + slug)).toEqual({ lang, page: slug })
      const chapter = renderLanding(lang, slug).body
      expect(chapter).toContain('id="experience"')
      expect(chapter).toContain(`href="${prefix}#tour"`)
      expect(chapter).not.toMatch(/Request Count|Request Unit|6,000万円|¥60M/)
    }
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

  it.each(['ja', 'en'])('shows the time axis and both branches before hydration in %s', lang => {
    const ja = lang === 'ja'
    const { body, head } = renderLanding(lang)
    const hero = body.split('id="lp-headline"')[1].split('</section>')[0]
    const timeline = body.split('id="timeline"')[1].split('</section>')[0]
    expect(hero).toContain(ja ? 'いくつもの未来へ。' : 'Test different futures.')
    expect(hero).toContain('aria-controls="timeline"')
    expect(hero).toContain('href="#product"')
    expect(body.indexOf('id="timeline"')).toBeLessThan(body.indexOf('id="try"'))
    expect(body).toContain(`href="${ja ? '/' : '/en/'}#timeline"`)
    expect(timeline.match(/aria-controls="time-plans"/g)).toHaveLength(2)
    expect(timeline).toContain(ja ? '7月3日時点' : 'As of Jul 3')
    expect(timeline).toContain(ja ? '7月6日時点' : 'As of Jul 6')
    for (const plan of ['boats=3&amp;shows=2', 'boats=2&amp;shows=3']) {
      expect(timeline).toContain(`href="${ja ? '/' : '/en/'}scenarios/?${plan}&amp;asOf=2026-07-06#experience"`)
    }
    expect(timeline).toContain(ja ? '60人' : '60 guests')
    expect(timeline).toContain(ja ? '48人' : '48 guests')
    expect(timeline).toContain(`href="${ja ? '/' : '/en/'}history/?event=2026-07-24&amp;asOf=2026-07-06#experience"`)
    expect(head).toContain(ja ? '複数のシナリオに分岐' : 'branch into different scenarios')
    expect(legacyDestination(lang, '#timeline')).toBeNull()
  })

  it.each(['ja', 'en'])('shows the records behind the plans and the product in %s', lang => {
    const base = lang === 'ja' ? '/' : '/en/'
    const { body, head } = renderLanding(lang)
    const gallery = body.split('id="product"')[1].split('</section>')[0]
    const demo = body.split('id="try"')[1].split('</section>')[0]
    expect(body.indexOf('id="try"')).toBeLessThan(body.indexOf('id="product"'))
    expect(body.indexOf('id="product"')).toBeLessThan(body.indexOf('id="tour"'))
    expect(body.indexOf('id="tour"')).toBeLessThan(body.indexOf('id="features"'))
    expect(body).toContain(`href="${base}#try"`)
    expect(legacyDestination(lang, '#try')).toBeNull()
    expect(head).toContain(lang === 'ja' ? 'チームの文書とデータベース' : 'team’s documents and databases')
    expect(demo).toContain(lang === 'ja' ? '表の一行が' : 'Every row is a page.')
    expect(demo).toContain(lang === 'ja' ? '夏の星空観測会' : 'Summer stargazing')
    expect(demo).toContain(lang === 'ja' ? '変更は保存されません' : 'changes won’t be saved')
    // Back navigation must not restore the old page's owner or date over a different row.
    expect(demo).toMatch(/<form\b[^>]*autocomplete="off"[^>]*>.*<select\b.*<\/form>/i)
    expect(demo).toContain('href="#product"')
    expect(body).toContain('href="#product"')
    expect(body).toContain(`href="${base}#product"`)
    expect(legacyDestination(lang, '#product')).toBeNull()
    expect(gallery).toContain(lang === 'ja' ? '実際の製品画面' : 'Inside Library')
    expect(gallery).toContain(lang === 'ja' ? '7月8日に採用した3便の計画から' : 'adopted three sailings on July 8')
    expect(gallery).toContain(lang === 'ja' ? 'サンプルデータ' : 'Sample data')
    expect(gallery).toContain('/public/library/userguide/')
    expect(gallery).toContain(`href="${base}scenarios/?boats=3&amp;shows=2#experience"`)
    expect(gallery).toContain(lang === 'ja' ? 'ページを開く' : 'Open page')
    expect(gallery.match(/aria-controls="product-preview"/g)).toHaveLength(4)
    expect(gallery.match(/aria-pressed="true"/g)).toHaveLength(1)
    expect(gallery).toContain('aria-haspopup="dialog"')
    const images = gallery.match(/<img [^>]*data-view="[^"]+"[^>]*>/g)
    expect(images).toHaveLength(productViews.length)
    for (const [index, view] of productViews.entries()) {
      const asset = `/brand/product/${view}-${lang}.jpg`
      expect(existsSync(new URL(`../public${asset}`, import.meta.url))).toBe(true)
      expect(images[index]).toContain(`src="${asset}"`)
      expect(images[index]).toMatch(/alt="[^"]+"/)
      expect(images[index]).toContain(`aria-hidden="${index !== 0}"`)
      expect(head).toContain(publicOrigin + asset)
    }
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
    expect(app.screenshot).toEqual(productViews.map(view => `${publicOrigin}/brand/product/${view}-ja.jpg`))
    expect(app.image).toBe(`${publicOrigin}/brand/planet-library-logo-512.png`)
    const page = graph.find(node => node['@type'] === 'WebPage')
    expect(page.about).toEqual({ '@id': app['@id'] })
  })

  it('lists hreflang alternates for every page in the sitemap', () => {
    const sitemap = renderSitemap()
    expect(sitemap).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"')
    expect(sitemap.match(/hreflang="en"/g)).toHaveLength(14)
    expect(sitemap.match(/hreflang="x-default"/g)).toHaveLength(14)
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

  it.each(['/', '/en/pricing/', '/use-cases/', '/connections/', '/en/history/', '/scenarios/', '/en/ai/'])('keeps previews of %s and their sitemaps out of search', async path => {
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
    ['/history', '/history/'],
    ['/en/connections', '/en/connections/'],
    ['/scenarios/?lang=en&boats=2&shows=1', '/en/scenarios/?boats=2&shows=1'],
    ['/en/ai?boats=3&shows=2', '/en/ai/?boats=3&shows=2'],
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
