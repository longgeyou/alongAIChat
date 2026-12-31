import { createRoot } from 'react-dom/client'
import { App } from './app/App.js'
import { applyBrandThemeColor, setupTheme } from './app/theme.js'
import { FONT_FAMILY_STACKS, useSettings } from './services/settings.js'
import { ensureKatex } from './services/markdown/katex.js'
import './app/theme.css'
import './app/global.css'

ensureKatex()
setupTheme()
const initialSettings = useSettings.getState()
applyBrandThemeColor(initialSettings.brandIcon, document.body.classList.contains('dark'))
const initialFont = FONT_FAMILY_STACKS[initialSettings.fontFamily]
if (initialFont) {
  document.body.style.setProperty('--dsw-font-family', initialFont)
}

createRoot(document.getElementById('root') as HTMLElement).render(<App />)
