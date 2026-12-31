import { createRoot } from 'react-dom/client'
import { App } from './app/App'
import './style.css'
import { I18nProvider } from './i18n'
import { ThemeProvider } from './theme'

async function mount(): Promise<void> {
  const systemLanguages = await window.preferences
    .systemLanguages()
    .catch(() => [...navigator.languages])
  createRoot(document.getElementById('root')!).render(
    <ThemeProvider>
      <I18nProvider systemLanguages={systemLanguages}>
        <App />
      </I18nProvider>
    </ThemeProvider>
  )
}
void mount()
