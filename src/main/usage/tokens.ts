// [usage] Approximate token counting (js-tiktoken o200k_base, lazy). Always an estimate.
import { Tiktoken } from 'js-tiktoken/lite'
import o200k from 'js-tiktoken/ranks/o200k_base'

let enc: Tiktoken | null = null
let failed = false

export function approxTokens(text: string | undefined): number {
  if (!text) return 0
  const t = text.length > 200_000 ? text.slice(0, 200_000) : text
  if (!failed) {
    try {
      enc ??= new Tiktoken(o200k)
      return enc.encode(t, 'all').length
    } catch {
      failed = true
    }
  }
  return Math.ceil(t.length / 3.5)
}
