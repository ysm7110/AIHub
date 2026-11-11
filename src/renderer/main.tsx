import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'
import { AppLayout } from './layout/AppLayout'
import { MiniStatus } from './Activity/MiniStatus'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {location.hash === '#mini' ? <MiniStatus /> : <AppLayout />}
  </StrictMode>
)
