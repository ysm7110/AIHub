;(async () => {
  const base = 'C:/Users/ysm71/AppData/Local/Temp/wr-test/'
  const mk = (name, dir, engine, permission, model) =>
    window.hub.invoke('cc:createRoom', { name, cwd: (base + dir).replaceAll('/', String.fromCharCode(92)), model, permission, engine })
  const a = await mk('시험 가 (보조 AI)', 'a', 'claude', 'ask', 'sonnet')
  const b = await mk('시험 나 (허락 받기)', 'b', 'claude', 'ask', 'haiku')
  const c = await mk('시험 다 (Codex)', 'c', 'codex', 'read', 'default')
  const d = await mk('시험 라 (쉬는 방)', 'c', 'claude', 'read', 'haiku')
  return [a, b, c, d].map((r) => ({ id: r.id, name: r.name, engine: r.engine }))
})()
