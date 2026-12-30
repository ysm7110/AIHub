// [phone] The page a phone gets from the AI Hub entrance (src/main/phoneLink). Separate from the app: no window.hub, no app styles.
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './phone.css'

// The on-screen keyboard: iPhones lay it over the page, so the page takes the height that is really visible.
const vv = window.visualViewport
const SHORT_PX = 460
const fit = (): void => {
  if (!vv || vv.scale > 1.01) return
  const root = document.documentElement
  root.style.setProperty('--page-h', `${Math.round(vv.height)}px`)
  root.toggleAttribute('data-short', vv.height < SHORT_PX)
  window.scrollTo(0, 0)
}
vv?.addEventListener('resize', fit)
fit()

createRoot(document.getElementById('root')!).render(<App />)
