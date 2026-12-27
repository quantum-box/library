import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const app = new URL('../', import.meta.url)
const dist = new URL('dist/', app)
const verification = process.env.VITE_GOOGLE_SITE_VERIFICATION?.trim()
if (verification && !/^[A-Za-z0-9_-]+$/.test(verification)) {
  throw new Error('VITE_GOOGLE_SITE_VERIFICATION must contain only the Google verification value')
}

const server = await createServer({
  configFile: false,
  root: fileURLToPath(app),
  appType: 'custom',
  optimizeDeps: { noDiscovery: true },
  resolve: { alias: { '@': fileURLToPath(new URL('src', app)) } },
  server: { middlewareMode: true, watch: null, ws: false },
})

try {
  const { landingLanguages, landingOrigin, landingPages, renderLanding, renderLlmsTxt, renderPageSitemap, renderSitemap } =
    await server.ssrLoadModule('/src/landing-prerender.tsx')
  const templateUrl = new URL('landing.html', dist)
  const template = await readFile(templateUrl, 'utf8')
  if (!template.includes('<!-- landing-metadata -->') || !template.includes('<div id="root"></div>')) {
    throw new Error('The built landing template is missing its metadata or root placeholder')
  }

  for (const lang of landingLanguages) {
    const directory = new URL(landingPages[lang].path.slice(1), dist)
    const { body, head } = renderLanding(lang)
    const metadata =
      lang === 'ja' && verification
        ? `${head}\n    <meta name="google-site-verification" content="${verification}" />`
        : head
    await mkdir(directory, { recursive: true })
    await writeFile(
      new URL('index.html', directory),
      template
        .replace('<html lang="ja">', `<html lang="${lang}">`)
        .replace('<!-- landing-metadata -->', () => metadata)
        .replace('<div id="root"></div>', () => `<div id="root">${body}</div>`),
    )
  }
  await writeFile(new URL('sitemap.xml', dist), renderSitemap())
  await writeFile(new URL('sitemap-pages.xml', dist), renderPageSitemap())
  await writeFile(new URL('llms.txt', dist), renderLlmsTxt())
  await writeFile(new URL('robots.txt', dist),
    `User-agent: *\nAllow: /\nSitemap: ${landingOrigin}/sitemap.xml\n`,
  )
  await unlink(templateUrl)
} finally {
  await server.close()
}
