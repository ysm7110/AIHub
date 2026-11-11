async (cfg) => {
  // Runs in isolated world 1002. Returns { ok, reason? }. Selectors come from the service registry.
  const W = window
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const visible = (el) => !!(el && (el.offsetParent !== null || el.getClientRects().length > 0))
  const findAll = (list) => {
    for (const s of list || []) {
      try {
        const els = [...document.querySelectorAll(s)].filter(visible)
        if (els.length) return els
      } catch (e) { /* invalid selector candidate: try next */ }
    }
    return []
  }
  const count = () => {
    let m = 0
    for (const s of cfg.selectors.userMessage || []) {
      try { m = Math.max(m, document.querySelectorAll(s).length) } catch (e) { /* skip */ }
    }
    return m
  }
  const norm = (t) => (t || '').replace(/\s+/g, ' ').trim()
  const read = (el) => ('value' in el && el.tagName !== 'DIV' ? el.value : el.innerText || el.textContent || '')

  const input = findAll(cfg.selectors.input)[0]
  if (!input) return { ok: false, reason: 'input-not-found' }
  const text = cfg.text
  input.focus()

  if (input.tagName === 'TEXTAREA' || input.tagName === 'INPUT') {
    const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
    setter.call(input, cfg.replace ? text : input.value + text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  } else {
    const sel = W.getSelection()
    const range = document.createRange()
    range.selectNodeContents(input)
    if (!cfg.replace) range.collapse(false)
    sel.removeAllRanges()
    sel.addRange(range)
    document.execCommand('insertText', false, text)
    if (!norm(read(input)).includes(norm(text).slice(0, 20))) {
      // Fallback for editors that ignore execCommand: synthetic paste
      const dt = new DataTransfer()
      dt.setData('text/plain', text)
      input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
      await sleep(100)
    }
  }
  if (!norm(read(input)).includes(norm(text).slice(0, 20))) return { ok: false, reason: 'insert-failed' }
  if (!cfg.send) return { ok: true }

  const before = count()
  await sleep(300)
  let clicked = false
  for (let i = 0; i < 15 && !clicked; i++) {
    const btn = findAll(cfg.selectors.send).find((b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true')
    if (btn) {
      if (W.__hubDetect) W.__hubDetect.expectSend()
      btn.click()
      clicked = true
    } else {
      await sleep(200)
    }
  }
  if (!clicked) {
    if (W.__hubDetect) W.__hubDetect.expectSend()
    for (const type of ['keydown', 'keypress', 'keyup']) {
      input.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }))
    }
  }

  for (let i = 0; i < 20; i++) {
    await sleep(150)
    if (count() > before) return { ok: true }
  }
  // Message list selector may be stale: an emptied input also means the site took the message
  if (!norm(read(input))) return { ok: true }
  return { ok: false, reason: 'send-not-confirmed' }
}
