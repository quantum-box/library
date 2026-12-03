import { createRoot, hydrateRoot } from 'react-dom/client'
import LP from './app/lp'
import { AUTH_STORAGE_KEY } from './auth/storage-key'
import './app/globals.css'
import './app/animations.css'

function hasStoredSession() {
	try {
		return localStorage.getItem(AUTH_STORAGE_KEY) !== null
	} catch {
		return false
	}
}

const lang =
	location.pathname === '/en/' || location.pathname === '/en' ? 'en' : 'ja'
const root = document.getElementById('root')!

if (lang === 'ja' && hasStoredSession()) {
	// The existing auth provider validates and refreshes the stored session.
	void import('./main')
} else if (root.hasChildNodes()) {
	hydrateRoot(root, <LP lang={lang} />)
} else {
	document.documentElement.lang = lang
	createRoot(root).render(<LP lang={lang} />)
}
