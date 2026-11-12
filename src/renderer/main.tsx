import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'
import { AppLayout } from './layout/AppLayout'
import { MiniStatus } from './Activity/MiniStatus'
import { QuickAsk } from './QuickAsk/QuickAsk'
import { CaptureOverlay } from './QuickAsk/CaptureOverlay'

const route = location.hash
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {route === '#mini' ? <MiniStatus /> : route === '#quick' ? <QuickAsk /> : route === '#capture' ? <CaptureOverlay /> : <AppLayout />}
  </StrictMode>
)
