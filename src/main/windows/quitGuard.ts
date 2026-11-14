// [shell] "작업 중인 방이 있는데 끄려고 할 때" 물어보기. 모든 종료 경로는 결국 app 'before-quit' 을 지나므로 거기서 한 번만 막는다.
import { BrowserWindow, app, dialog } from 'electron'
import { allTargets } from '../activity/state'
import { getMainWindow } from './mainWindow'

const MAX_LISTED = 6

let confirmed = false // 사용자가 "그래도 종료"를 골랐거나, 다른 흐름이 이미 확인을 받음
let asking = false
let systemEnding = false // Windows 종료/로그오프: 대화상자로 막지 않는다
let resetTimer: NodeJS.Timeout | undefined

/** 앱 안 업데이트의 "설치하고 종료"처럼 이미 확인을 받은 종료는 다시 묻지 않는다. */
export const skipQuitConfirm = (): void => {
  confirmed = true
}

/** 일하는 중이거나 승인을 기다리는 방/AI 회의/사이트 이름들 */
const busyNames = (): string[] =>
  allTargets()
    .filter((t) => t.state === 'working' || t.state === 'approval')
    .map((t) => `${t.label} (${t.state === 'approval' ? '승인 기다리는 중' : '작업 중'})`)

export function watchSessionEnd(win: BrowserWindow): void {
  // 종료가 다른 프로그램 때문에 취소될 수도 있어서, query 단계 표시는 잠시 뒤 풀어 준다.
  win.on('query-session-end', () => {
    systemEnding = true
    clearTimeout(resetTimer)
    resetTimer = setTimeout(() => (systemEnding = false), 60_000)
  })
  win.on('session-end', () => {
    systemEnding = true
  })
}

async function ask(names: string[]): Promise<void> {
  asking = true
  try {
    const win = getMainWindow()
    const parent = win && !win.isDestroyed() && win.isVisible() ? win : undefined
    const shown = names.slice(0, MAX_LISTED)
    const more = names.length > shown.length ? `\n외 ${names.length - shown.length}개` : ''
    const options: Electron.MessageBoxOptions = {
      type: 'warning',
      title: 'AI Hub',
      message: `작업 중인 방이 ${names.length}개 있어요`,
      detail: `${shown.map((n) => `· ${n}`).join('\n')}${more}\n\n지금 끄면 이 작업들이 중간에 끊겨요.`,
      buttons: ['트레이로 숨기기', '그래도 종료', '취소'],
      defaultId: 0,
      cancelId: 2,
      noLink: true
    }
    const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options)
    if (response === 1) {
      confirmed = true
      app.quit()
    } else if (response === 0) {
      const w = getMainWindow()
      // 개발 모드에서 숨기면 콘솔을 닫아도 보이지 않는 electron.exe 가 남기 때문에 최소화만 한다.
      if (w && !w.isDestroyed()) (app.isPackaged ? w.hide() : w.minimize())
    }
  } finally {
    asking = false
  }
}

/** app 'before-quit' 에서 호출. true 면 종료를 계속하고, false 면 막았다(물어보는 중). */
export function allowQuit(e: Electron.Event): boolean {
  if (confirmed || systemEnding) return true
  const names = busyNames()
  if (!names.length) return true
  e.preventDefault()
  if (!asking) void ask(names)
  return false
}
