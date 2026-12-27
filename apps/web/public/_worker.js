const publicHost = 'txlibrary.com'
// The public host before txlibrary.com; kept links move to the new one.
const formerHost = 'planet-library.txcloud.app'
const indexablePaths = new Set([
  '/',
  '/en/',
  '/sitemap.xml',
  '/sitemap-pages.xml',
  '/llms.txt',
  '/favicon.ico',
  '/brand/planet-library-logo-512.png',
  '/brand/planet-library-share-ja.png',
  '/brand/planet-library-share-en.png',
])
// The product lives in the Library client; this site is only the landing page.
const appOrigin = 'https://app.txlibrary.com'
const retiredAppRoutes = new Set([
  '/sign_in',
  '/sign_up',
  '/sign_out',
  '/forgot-password',
  '/reset-password',
  '/verify-email/otp',
  '/account/security',
  '/auth/callback',
])

// Sends bookmarks of the retired web app to the same place in the client.
function clientUrl(route, search) {
  if (retiredAppRoutes.has(route)) return `${appOrigin}/`
  const match = route.match(/^\/v1beta(?:\/(.*))?$/)
  if (!match) return null
  const [org, repo, page, dataId] = (match[1] ?? '').split('/')
  if (!org || !repo || org === 'organization') return `${appOrigin}/`
  const record = page === 'data' && dataId && dataId !== 'new' ? `/data/${dataId}` : ''
  return `${appOrigin}/${org}/${repo}${record}${search}`
}
const legalPages = new Set(['/terms', '/privacy', '/security'])

function withRobots(response, value) {
  const result = new Response(response.body, response)
  result.headers.set('X-Robots-Tag', value)
  return result
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const host = request.headers.get('X-Forwarded-Host') ?? url.hostname
    const isPublicHost = host === publicHost
    const path = url.pathname

    // The proxy in front serves plain http too; search engines see one scheme.
    if (isPublicHost && request.headers.get('X-Forwarded-Proto') === 'http') {
      return Response.redirect(`https://${publicHost}${path}${url.search}`, 301)
    }

    if (path === '/robots.txt' && !isPublicHost) {
      return new Response('User-agent: *\nAllow: /\n', {
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Robots-Tag': 'noindex' },
      })
    }

    const legacyLanguage = url.searchParams.get('lang')
    if (path === '/en' || (path === '/' && (legacyLanguage === 'ja' || legacyLanguage === 'en'))) {
      url.pathname = path === '/en' || legacyLanguage === 'en' ? '/en/' : '/'
      url.searchParams.delete('lang')
      // Keep the redirect on the original host when a proxy fronts this deployment.
      return new Response(null, {
        status: 308,
        headers: { Location: url.pathname + url.search },
      })
    }

    const route = path.replace(/\/$/, '')
    if (legalPages.has(route)) {
      return Response.redirect(`https://quantum-box.com${route}`, 308)
    }

    const target = clientUrl(route, url.search)
    if (target) {
      // Sign-in callbacks carry codes in the query; only record links keep it.
      return Response.redirect(target, 302)
    }

    if (host === formerHost) {
      return Response.redirect(`https://${publicHost}${path}${url.search}`, 301)
    }

    const response = await env.ASSETS.fetch(request)
    if (isPublicHost && indexablePaths.has(path) && (response.ok || response.status === 304)) {
      return withRobots(response, 'index, follow, max-image-preview:large')
    }
    if (!isPublicHost || response.status === 404) {
      return withRobots(response, 'noindex, nofollow')
    }
    return response
  },
}
