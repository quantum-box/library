const publicHost = 'planet-library.txcloud.app'
const chapters = ['connections', 'history', 'scenarios', 'ai']
const landingPaths = new Set([
  '/',
  '/en/',
  ...['pricing', 'use-cases', ...chapters].flatMap(page => [`/${page}/`, `/en/${page}/`]),
])
const indexablePaths = new Set([
  ...landingPaths,
  '/sitemap.xml',
  '/llms.txt',
  '/favicon.ico',
  '/brand/planet-library-logo-512.png',
  '/brand/planet-library-share-ja.png',
  '/brand/planet-library-share-en.png',
  ...['table', 'page', 'board', 'plan'].flatMap(view => [
    `/brand/product/${view}-ja.jpg`,
    `/brand/product/${view}-en.jpg`,
  ]),
  ...chapters.flatMap(page => [`/brand/hoshimi/${page}-ja.jpg`, `/brand/hoshimi/${page}-en.jpg`]),
])
const standaloneAppRoutes = new Set([
  '/sign_in',
  '/sign_up',
  '/sign_out',
  '/forgot-password',
  '/reset-password',
  '/verify-email/otp',
  '/account/security',
  '/auth/callback',
])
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

    if (path === '/robots.txt' && !isPublicHost) {
      return new Response('User-agent: *\nAllow: /\n', {
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Robots-Tag': 'noindex' },
      })
    }

    const legacyLanguage = url.searchParams.get('lang')
    const canonical = path.endsWith('/') ? path : path + '/'
    const languageSwitch = legacyLanguage === 'ja' || legacyLanguage === 'en'
    if (landingPaths.has(canonical) && (canonical !== path || languageSwitch)) {
      const suffix = canonical.replace(/^\/en\//, '/')
      url.pathname = languageSwitch ? (legacyLanguage === 'en' ? '/en' : '') + suffix : canonical
      if (languageSwitch) url.searchParams.delete('lang')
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

    const isAppRoute = standaloneAppRoutes.has(route) || /^\/v1beta(?:\/|$)/.test(path)
    if (isAppRoute) {
      const asset = new Request(new URL('/app', url), request)
      return withRobots(await env.ASSETS.fetch(asset), 'noindex, nofollow')
    }

    if (route === '/app' || route === '/app.html') {
      const missing = await env.ASSETS.fetch(new Request(new URL('/404', url), request))
      return withRobots(new Response(missing.body, { status: 404, headers: missing.headers }), 'noindex, nofollow')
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
