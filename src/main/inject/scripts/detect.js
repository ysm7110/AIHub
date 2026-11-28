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
  // "still writing" mark of the site (selectors.streaming, optional): while it is on, the answer is not finished
  let sawLive = false
  let liveOff = 0
  let stopAt = 0
  const limitSeen = new Map()
  // Sites re-draw the conversation (opening a chat, long chats loading lazily): messages vanish for a moment and come
  // back. Without these, "one more user message" looked like a send and the old answer like a new one.
  const norm = (s) => (s || '').replace(/\s+/g, '')
  /** user messages: only runs of spaces / line breaks are made equal, so "a b" and "ab" stay different */
  const words = (s) => (s || '').replace(/\s+/g, ' ').trim()
  let lastUserSeen = '' // newest user message on the page (updated also when the count grows)
  let submitAt = 0 // the person pressed Enter in the message box or clicked send, with text in the box
  const recentAnswers = [] // answers already reported (normalized), newest last

  // A real send starts with Enter / the send button: seen the moment it happens (also a paste sent at once).
  // Isolated-world listeners see the page's events but never change them.
  const inside = (el, list) => {
    for (const s of list || []) {
      try {
        if (el && el.closest && el.closest(s)) return true
      } catch (e) { /* bad selector */ }
    }
    return false
  }
  const boxHasText = () => !!words(lastRaw(c.input))
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && inside(e.target, c.input) && boxHasText()) submitAt = Date.now()
  }, true)
  document.addEventListener('click', (e) => {
    if (inside(e.target, c.send) && boxHasText()) submitAt = Date.now()
    // the person pressed the site's stop button (selectors.stop, optional): what is on the page is not a finished answer
    else if (awaiting && inside(e.target, c.stop)) stopAt = Date.now()
  }, true)

  const sentEvent = () => {
    const now = Date.now()
    const quiet = now < expectUntil // broadcast: main reports this send itself
    expectUntil = 0
    awaiting = true
    sentAt = now
    lastReported = lastRaw(c.assistantMessage) // old answer must not be reported as new
    ansText = lastReported
    ansChange = now
    sawLive = false
    liveOff = 0
    stopAt = 0
    if (!quiet) queue.push({ type: 'message-sent', text: lastText(c.userMessage).slice(0, 4000), at: now })
  }

  /**
   * One more user message is a send only if it says something new, or the person just pressed Enter / send (the same
   * words sent again). Otherwise the page drew the same message again (re-draw, a second copy of the node): no
   * "sent", so no "working" and no "answer done" for an old answer. A draft in the box alone proves nothing.
   */
  const isSend = (now) => {
    const newest = words(lastRaw(c.userMessage))
    const yes = !lastUserSeen || newest !== lastUserSeen || now - submitAt < 10000
    lastUserSeen = newest
    if (yes) submitAt = 0 // one press = one send: a copy drawn right after is not another one
    return yes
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
      if (n === base + 1 && isSend(now)) sentEvent() // bigger jumps = history loading, not a send
      base = n
    } else if (n < base) {
      base = n
    } else if (n > 0) {
      lastUserSeen = words(lastRaw(c.userMessage))
    }
    lastSeen = n

    if (awaiting) {
      const t = lastRaw(c.assistantMessage)
      if (t !== ansText) {
        ansText = t
        ansChange = now
      }
      const live = count(c.streaming) > 0
      if (live) {
        sawLive = true
        liveOff = 0
      } else if (sawLive && !liveOff) liveOff = now
      // the same words as before (only spaces / re-drawn) are not a new answer
      const known = norm(t) === norm(lastReported) || recentAnswers.includes(norm(t))
      // finished = the site's "writing" mark went off; without that mark, the text stood still for 3.5 s
      const still = sawLive ? now - liveOff >= 3000 && now - ansChange >= 1500 : now - ansChange >= 3500
      if (stopAt) {
        // stopped by the person: no "answer done", whether or not part of an answer is on the page. The part
        // that is there must not be reported later as a new answer.
        if (now - stopAt >= 2000 && !live) {
          awaiting = false
          stopAt = 0
          lastReported = t
          if (t) {
            recentAnswers.push(norm(t))
            if (recentAnswers.length > 5) recentAnswers.shift()
          }
          queue.push({ type: 'idle', at: now })
        } else if (now - stopAt > 15000) stopAt = 0 // still writing: that click did not stop it
      } else if (t && !known && !live && now - sentAt > 2500 && still) {
        lastReported = t
        awaiting = false
        recentAnswers.push(norm(t))
        if (recentAnswers.length > 5) recentAnswers.shift()
        queue.push({ type: 'response', text: lastText(c.assistantMessage).slice(0, 20000), at: now })
      } else if (
        // gave up: nothing moved for 5 minutes (a long answer that keeps moving is waited for), the site stopped
        // writing without a new answer (stopped by the person), or one hour passed. Main then drops "working".
        (!live && now - Math.max(sentAt, ansChange) > 300000) ||
        (!live && sawLive && now - liveOff > 8000) ||
        now - sentAt > 3600000
      ) {
        awaiting = false
        queue.push({ type: 'idle', at: now })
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
