import { renderToString } from 'react-dom/server'
import LP from './app/lp'
import {
	landingLanguages,
	landingOrigin,
	landingPages,
	type LpLanguage,
} from './components/lp/seo'

function escapeHtml(value: string) {
	return value
		.replace(/&/g, '&amp;')
		.replace(/"/g, '&quot;')
		.replace(/</g, '&lt;')
}

const siteName = 'Planet Library'
const publisher = {
	'@type': 'Organization',
	'@id': 'https://quantum-box.com/#organization',
	name: 'Quantum Box, Inc.',
	url: 'https://quantum-box.com/',
}

export function renderLanding(lang: LpLanguage) {
	const page = landingPages[lang]
	const url = landingOrigin + page.path
	const image = `${landingOrigin}/brand/planet-library-share-${lang}.png`
	const title = escapeHtml(page.title)
	const description = escapeHtml(page.description)
	const imageAlt = escapeHtml(page.imageAlt)
	const alternateLinks = landingLanguages.map(
		language =>
			`<link rel="alternate" hreflang="${language}" href="${landingOrigin + landingPages[language].path}" />`,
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
				'@type': 'WebPage',
				'@id': url,
				url,
				name: page.title,
				description: page.description,
				inLanguage: lang,
				isPartOf: { '@id': `${landingOrigin}/#website` },
				primaryImageOfPage: { '@type': 'ImageObject', url: image },
			},
		],
	}

	return {
		body: renderToString(<LP lang={lang} />),
		head: [
			`<title>${title}</title>`,
			`<meta name="description" content="${description}" />`,
			'<meta name="robots" content="index, follow, max-image-preview:large" />',
			`<link rel="canonical" href="${url}" />`,
			...alternateLinks,
			`<link rel="alternate" hreflang="x-default" href="${landingOrigin}/" />`,
			'<meta property="og:type" content="website" />',
			`<meta property="og:site_name" content="${siteName}" />`,
			`<meta property="og:locale" content="${page.locale}" />`,
			`<meta property="og:locale:alternate" content="${landingPages[lang === 'ja' ? 'en' : 'ja'].locale}" />`,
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
	const urls = landingLanguages.map(
		lang =>
			`  <url><loc>${landingOrigin + landingPages[lang].path}</loc></url>`,
	)
	return [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
		...urls,
		'</urlset>',
		'',
	].join('\n')
}

export { landingLanguages, landingOrigin, landingPages }
