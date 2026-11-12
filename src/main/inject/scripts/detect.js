(cfg) => {
  // Runs in isolated world 1002. Queues events; main drains them via drain(). Idempotent install.
  const W = window
  if (W.__hubDetect) {
    W.__hubDetect.setCfg(cfg)
    return 'updated'
  }
  let c = cfg
  const queue = []
  const count = (list) => {
    let m = 0
    for (const s of list || []) {
      try { m = Math.max(m, document.querySelectorAll(s).length) } catch (e) { /* skip */ }
    }
    return m
  }
  // innerText forces a layout pass: only use it for text we actually report.
  // The 1-second polling compares textContent, which reads the DOM without layout.
  const lastNode = (list) => {
    for (const s of list || []) {
      try {
        const n = document.querySelectorAll(s)
        if (n.length) return n[n.length - 1]
      } catch (e) { /* skip */ }
    }
    return null
  }
  const lastText = (list) => {
    const n = lastNode(list)
    return n ? (n.innerText || '').trim() : ''
  }
  const lastRaw = (list) => {
    const n = lastNode(list)
    return n ? (n.textContent || '').trim() : ''
  }

  let base = -1 // set after the first settle (history may still be loading)
  let lastSeen = 0
  let href = location.href
  let settleUntil = Date.now() + 3000
  let navPrev = -1
  let expectUntil = 0
  let awaiting = false
  let sentAt = 0
  let ansText = ''
  let ansChange = 0
  let lastReported = ''
  const limitSeen = new Map()

  const sentEvent = () => {
    const now = Date.now()
    const quiet = now < expectUntil // broadcast: main reports this send itself
    expectUntil = 0
    awaiting = true
    sentAt = now
    lastReported = lastRaw(c.assistantMessage) // old answer must not be reported as new
    ansText = lastReported
    ansChange = now
    if (!quiet) queue.push({ type: 'message-sent', text: lastText(c.userMessage).slice(0, 4000), at: now })
  }

  const checkLimit = (now) => {
    const pats = (c.limitText || []).map((p) => p.toLowerCase())
    if (!pats.length) return
    const texts = []
    document.querySelectorAll('[role="alert"], [role="status"], [data-testid*="toast"], [class*="toast"]').forEach((n) => {
      texts.push((n.textContent || '').slice(0, 600))
    })
    if (awaiting || now - sentAt < 15000) texts.push(lastRaw(c.assistantMessage).slice(0, 1500))
    for (const t of texts) {
      const low = t.toLowerCase()
      if (!pats.some((p) => low.includes(p))) continue
      const key = low.slice(0, 80)
      if (now - (limitSeen.get(key) || 0) < 600000) continue
      limitSeen.set(key, now)
      queue.push({ type: 'limit-hit', text: t.trim().slice(0, 300), at: now })
      return
    }
  }

  const tick = () => {
    const now = Date.now()
    if (location.href !== href) {
      navPrev = lastSeen
      href = location.href
      settleUntil = now + 2500
    }
    const n = count(c.userMessage)
    if (now < settleUntil) return
    if (navPrev !== -1 || base === -1) {
      // Settled after navigation / first load: a new chat whose first message moved the URL still counts
      if (navPrev === 0 && n === 1) sentEvent()
      base = n
      navPrev = -1
    } else if (n > base) {
      if (n === base + 1) sentEvent() // bigger jumps = history loading, not a send
      base = n
    } else if (n < base) {
      base = n
    }
    lastSeen = n

    if (awaiting) {
      const t = lastRaw(c.assistantMessage)
      if (t !== ansText) {
        ansText = t
        ansChange = now
      }
      if (t && t !== lastReported && now - sentAt > 2500 && now - ansChange >= 3500) {
        lastReported = t
        awaiting = false
        queue.push({ type: 'response', text: lastText(c.assistantMessage).slice(0, 20000), at: now })
      } else if (now - sentAt > 300000) {
        awaiting = false
      }
    }
    checkLimit(now)
  }
  setInterval(tick, 1000)

  W.__hubDetect = {
    setCfg(next) { c = next },
    /** Broadcast is about to send: the next user-message increase is reported by main, not by us. */
    expectSend() { expectUntil = Date.now() + 8000 },
    drain() { return queue.splice(0, queue.length) }
  }
  return 'installed'
}
