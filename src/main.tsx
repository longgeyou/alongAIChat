import { createRoot } from 'react-dom/client'
import { App } from './app/App.js'
import { LoginPage } from './components/auth/LoginPage.js'
import { bootstrapApp } from './services/bootstrap.js'
import { applyBrandThemeColor, setupTheme } from './app/theme.js'
import { FONT_FAMILY_STACKS, useSettings } from './services/settings.js'
import { ensureKatex } from './services/markdown/katex.js'
import './app/theme.css'
import './app/global.css'

const start = async () => {
  ensureKatex()
  // 所有设置、用户、会话都来自后端数据库；启动前先取回并完成旧浏览器数据的一次性迁移。
  const state = await bootstrapApp()
  setupTheme()
  const initialSettings = useSettings.getState()
  applyBrandThemeColor(initialSettings.brandIcon, document.body.classList.contains('dark'))
  const initialFont = FONT_FAMILY_STACKS[initialSettings.fontFamily]
  if (initialFont) {
    document.body.style.setProperty('--dsw-font-family', initialFont)
  }
  const container = document.getElementById('root') as HTMLElement
  if (state === 'login') {
    createRoot(container).render(<LoginPage />)
    return
  }
  createRoot(container).render(<App />)
}

void start()
