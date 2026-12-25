import { createRoot } from 'react-dom/client'
import '@blocknote/core/fonts/inter.css'
import '@blocknote/shadcn/style.css'
import { App } from './App'
import { cellColors } from './cellColors'
import './style.css'

document.head.append(Object.assign(document.createElement('style'), { textContent: cellColors() }))
createRoot(document.getElementById('root')!).render(<App />)
