import { renderToString } from 'react-dom/server'
import LP from './app/lp'
import {
	LIBRARY_APP_URL,
	LIBRARY_MCP_GUIDE_URL,
	LIBRARY_USER_GUIDE_URL,
} from './components/lp/links'
import { productImage, productViews } from './components/lp/product'
import {
	type LpLanguage,
	type PageName,
	landingLanguages,
	landingOrigin,
	pageInfo,
	pageNames,
} from './components/lp/seo'

function escapeHtml(value: string) {
	return value
		.replace(/&/g, '&amp;')
		.replace(/"/g, '&quot;')
		.replace(/</g, '&lt;')
}

const siteName = 'Planet Library'
const logo = `${landingOrigin}/brand/planet-library-logo-512.png`
const applicationId = `${landingOrigin}/#software`
const publisher = {
	'@type': 'Organization',
	'@id': 'https://quantum-box.com/#organization',
	name: 'Quantum Box, Inc.',
	url: 'https://quantum-box.com/',
}

export function renderLanding(lang: LpLanguage, name: PageName = 'home') {
	const page = pageInfo(lang, name)
	const url = landingOrigin + page.path
	const image = landingOrigin + page.image
	const title = escapeHtml(page.title)
	const description = escapeHtml(page.description)
	const imageAlt = escapeHtml(page.imageAlt)
	const alternateLinks = landingLanguages.map(
		language =>
			`<link rel="alternate" hreflang="${language}" href="${landingOrigin + pageInfo(language, name).path}" />`,
	)
	const schema = {
		'@context': 'https://schema.org',
		'@graph': [
			publisher,
			{
				'@type': 'WebSite',
				'@id': `${landingOrigin}/#website`,
				url: `${landingOrigin}/`,
				name: siteName,
				inLanguage: landingLanguages,
				publisher: { '@id': publisher['@id'] },
			},
			{
				'@type': 'SoftwareApplication',
				'@id': applicationId,
				name: siteName,
				alternateName: 'Library',
				url: `${landingOrigin}/`,
				image: logo,
				screenshot: productViews.map(
					view => landingOrigin + productImage(lang, view),
				),
				description: pageInfo(lang).description,
				applicationCategory: 'BusinessApplication',
				applicationSubCategory: 'Knowledge management',
				operatingSystem: 'Web',
				inLanguage: landingLanguages,
				installUrl: LIBRARY_APP_URL,
				softwareHelp: { '@type': 'CreativeWork', url: LIBRARY_USER_GUIDE_URL },
				publisher: { '@id': publisher['@id'] },
			},
			{
				'@type': 'WebPage',
				'@id': url,
				url,
				name: page.title,
				description: page.description,
				inLanguage: lang,
				isPartOf: { '@id': `${landingOrigin}/#website` },
				about: { '@id': applicationId },
				primaryImageOfPage: { '@type': 'ImageObject', url: image },
			},
		],
	}

	return {
		body: renderToString(<LP lang={lang} page={name} />),
		head: [
			`<title>${title}</title>`,
			`<meta name="description" content="${description}" />`,
			'<meta name="robots" content="index, follow, max-image-preview:large" />',
			'<meta name="theme-color" content="#ffffff" />',
			`<link rel="canonical" href="${url}" />`,
			...alternateLinks,
			`<link rel="alternate" hreflang="x-default" href="${landingOrigin + pageInfo('ja', name).path}" />`,
			'<meta property="og:type" content="website" />',
			`<meta property="og:site_name" content="${siteName}" />`,
			`<meta property="og:locale" content="${page.locale}" />`,
			`<meta property="og:locale:alternate" content="${pageInfo(lang === 'ja' ? 'en' : 'ja').locale}" />`,
			`<meta property="og:title" content="${title}" />`,
			`<meta property="og:description" content="${description}" />`,
			`<meta property="og:url" content="${url}" />`,
			`<meta property="og:image" content="${image}" />`,
			'<meta property="og:image:width" content="1200" />',
			'<meta property="og:image:height" content="630" />',
			`<meta property="og:image:alt" content="${imageAlt}" />`,
			'<meta name="twitter:card" content="summary_large_image" />',
			`<meta name="twitter:title" content="${title}" />`,
			`<meta name="twitter:description" content="${description}" />`,
			`<meta name="twitter:image" content="${image}" />`,
			`<meta name="twitter:image:alt" content="${imageAlt}" />`,
			`<script type="application/ld+json">${JSON.stringify(schema).replace(/</g, '\\u003c')}</script>`,
		].join('\n    '),
	}
}

export function renderSitemap() {
	const urls = pageNames.flatMap(name => {
		const alternates = [
			...landingLanguages.map(
				language =>
					`    <xhtml:link rel="alternate" hreflang="${language}" href="${landingOrigin + pageInfo(language, name).path}" />`,
			),
			`    <xhtml:link rel="alternate" hreflang="x-default" href="${landingOrigin + pageInfo('ja', name).path}" />`,
		]
		return landingLanguages.flatMap(lang => [
			'  <url>',
			`    <loc>${landingOrigin + pageInfo(lang, name).path}</loc>`,
			...alternates,
			'  </url>',
		])
	})
	return [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
		...urls,
		'</urlset>',
		'',
	].join('\n')
}

// A plain-text summary for AI search tools (https://llmstxt.org).
export function renderLlmsTxt() {
	return [
		`# ${siteName}`,
		'',
		`> ${pageInfo('en').description}`,
		'',
		pageInfo('ja').description,
		'',
		'## Pages',
		'',
		...pageNames.flatMap(name =>
			landingLanguages.map(lang => {
				const page = pageInfo(lang, name)
				return `- [${page.title}](${landingOrigin + page.path})`
			}),
		),
		'',
		'## Docs',
		'',
		`- [User guide](${LIBRARY_USER_GUIDE_URL}): How to organize and share documents in Library`,
		`- [MCP setup](${LIBRARY_MCP_GUIDE_URL}): Connect AI tools to Library through MCP`,
		`- [Sign in](${LIBRARY_APP_URL}): Open the Library app`,
		'',
	].join('\n')
}

export { landingLanguages, landingOrigin, pageNames, pageInfo }
