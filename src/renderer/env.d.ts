/// <reference types="vite/client" />
import type { HubApi } from '../preload/app'

declare global {
  interface Window {
    hub: HubApi
  }
}

export {}
