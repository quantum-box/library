import { createRoot, hydrateRoot } from 'react-dom/client'
import LP from './app/lp'
import './app/globals.css'
import './app/animations.css'

const lang =
	location.pathname === '/en/' || location.pathname === '/en' ? 'en' : 'ja'
const root = document.getElementById('root')!

if (root.hasChildNodes()) {
	hydrateRoot(root, <LP lang={lang} />)
} else {
	document.documentElement.lang = lang
	createRoot(root).render(<LP lang={lang} />)
}
