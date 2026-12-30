// [phone] Asks again every PHONE_POLL_MS while the page is visible. Never two at a time: asking now drops the one on its way,
// so an answer from before an action can never bring an old card back.
import { useCallback, useEffect, useRef } from 'react'
import { PHONE_POLL_MS } from '../../shared/phoneApi'

export function usePoll<T>(load: (signal: AbortSignal) => Promise<T>, onData: (d: T) => void, onError: (e: unknown) => void): () => void {
  const fns = useRef({ load, onData, onError })
  fns.current = { load, onData, onError }
  const now = useRef(() => {})
  useEffect(() => {
    let timer = 0
    let running: AbortController | null = null
    const stop = (): void => {
      clearTimeout(timer)
      running?.abort()
      running = null
    }
    const run = async (): Promise<void> => {
      stop()
      if (document.hidden) return
      const mine = (running = new AbortController())
      let report: () => void
      try {
        const d = await fns.current.load(mine.signal)
        report = () => fns.current.onData(d)
      } catch (e) {
        report = () => fns.current.onError(e)
      }
      if (running !== mine) return
      running = null
      timer = window.setTimeout(run, PHONE_POLL_MS)
      report()
    }
    now.current = () => void run()
    const seen = (): void => (document.hidden ? stop() : void run())
    document.addEventListener('visibilitychange', seen)
    void run()
    return () => {
      document.removeEventListener('visibilitychange', seen)
      now.current = () => {}
      stop()
    }
  }, [])
  return useCallback(() => now.current(), [])
}
