// [cc] Tells the model that this chat screen can draw (src/renderer/ClaudeCode/rich): without it models answer in
// plain text only. Appended to every Claude run; switch off with settings.json  chat.richHint = false.
import { settings } from '../storage/settings'

export const RICH_HINT =
  '이 채팅 화면은 ```mermaid 다이어그램(flowchart, sequenceDiagram, classDiagram, stateDiagram, erDiagram, gantt, timeline, mindmap, pie, xychart-beta 등), ' +
  '표, LaTeX 수식($…$, $$…$$)을 그림으로 보여준다. 흐름·구조·순서·수치 비교처럼 그림이 글보다 이해하기 쉬울 때 사용하고, ' +
  '작게 유지하며, 한 줄 요약을 함께 적는다. 간단한 답에는 쓰지 않는다. mermaid 라벨에 한글·공백·특수문자가 있으면 큰따옴표로 감싼다(예: x-axis ["1월", "2월"]).'

/** The hint, or '' when the user turned it off (an older settings.json without the key counts as on). */
export function richHint(): string {
  try {
    return settings().get('chat')?.richHint === false ? '' : RICH_HINT
  } catch {
    return RICH_HINT
  }
}
