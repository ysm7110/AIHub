;(async () => {
  const bs = String.fromCharCode(92)
  const cwd = 'C:/Users/ysm71/AppData/Local/Temp/wr-test/c'.replaceAll('/', bs)
  const room = await window.hub.invoke('cc:createRoom', { name: '시험 바 (없는 모델)', cwd, model: 'custom', modelSlug: 'no-such-model-xyz', permission: 'read', engine: 'claude' })
  const sent = await window.hub.invoke('cc:send', { roomId: room.id, text: '안녕' })
  const slow = await window.hub.invoke('cc:send', { roomId: 'e9fc2bdf-1536-4f77-b526-2faa8e0ce0bc', text: 'PowerShell 로 Start-Sleep -Seconds 90 을 실행해 주세요. 다른 일은 하지 마세요.' })
  return { id: room.id, sent, slow }
})()
