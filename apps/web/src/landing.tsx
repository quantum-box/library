import { flushSync } from 'react-dom'
import { createRoot, hydrateRoot } from 'react-dom/client'
import LP from './app/lp'
import { AUTH_STORAGE_KEY } from './auth/storage-key'
import './app/globals.css'
import { landingLocation, legacyDestination } from './components/lp/seo'

function hasStoredSession() {
	try {
		return localStorage.getItem(AUTH_STORAGE_KEY) !== null
	} catch {
		return false
	}
}

const { lang, page } = landingLocation(location.pathname) ?? {
	lang: 'ja',
	page: 'home',
}
const root = document.getElementById('root')!

// Fragments never reach the edge worker. Handle an incoming bookmark and
// links pasted while the old landing page is already open in this tab.
function followLegacyLink() {
	const redirect = page === 'home' && legacyDestination(lang, location.hash)
	if (!redirect) return false
	const target = new URL(redirect, location.href)
	target.search = location.search
	location.replace(target)
	return true
}

function start() {
	if (followLegacyLink()) return
	if (page === 'home' && lang === 'ja' && hasStoredSession()) {
		// The existing auth provider validates and refreshes the stored session.
		void import('./main')
		return
	}
	if (page === 'home') window.addEventListener('hashchange', followLegacyLink)
	const landing = <LP lang={lang} page={page} />
	if (root.hasChildNodes()) {
		hydrateRoot(root, landing)
	} else {
		document.documentElement.lang = lang
		// A dev build starts with an empty template. Mount the fragment target
		// before trying to reach it, just as the prerendered pages do.
		const client = createRoot(root)
		flushSync(() => client.render(landing))
		if (location.hash)
			document.getElementById(location.hash.slice(1))?.scrollIntoView()
	}
}

start()
