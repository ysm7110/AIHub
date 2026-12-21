// 릴리스 자동 올리기의 순수 부분: 설명 만들기, 바뀐 점 검사, 버전 비교, 올라간 파일 대조, 확인값.
// (시험: node scripts/release-publish.test.mjs)
import { createHash } from 'node:crypto'
import { isAppVersion } from './releaseCheckCore.mjs'

export const tagOf = (version) => `v${version}`

/** 'v1.2.3' 또는 '1.2.3' → [1,2,3]. 모양이 다르면 null. (앱과 같은 판정) */
export function parseVer(s) {
  const m = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(String(s ?? ''))
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

export function cmpVer(a, b) {
  const x = parseVer(a)
  const y = parseVer(b)
  if (!x || !y) throw new Error(`버전 모양이 아니에요: ${a} / ${b}`)
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1
  return 0
}

// 보이지 않는 제어 글자(방향 바꾸기·폭 없는 글자 포함)
const CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/

/**
 * 바뀐 점 파일 검사. 반환: { lines, problems }
 * - "- " 로 시작하는 줄 1~5개, 줄마다 120자 이하
 * - <...> 빈칸, 꾸미는 표시(#, **, `, [ ]), 주소, 제어 글자는 쓰지 않는다(앱 창에 글자 그대로 보임)
 * 문제 안내에는 줄 내용을 넣지 않는다(토큰 같은 것이 섞였을 수 있다). 줄 번호와 종류만.
 */
export function checkChanges(text, { max = 5, label = '바뀐 점' } = {}) {
  const problems = []
  const lines = []
  let count = 0
  const all = String(text ?? '')
    .replace(/^﻿/, '')
    .split('\n')
  all.forEach((line, i) => {
    // 줄 끝의 \r 은 Windows 줄바꿈이라 뺀다. 그 밖의 제어 글자는 다듬기(trim) 전에 본다
    const raw = line.replace(/\r$/, '')
    const l = raw.trim()
    if (l === '' && !CONTROL_RE.test(raw)) return
    count++
    const at = `${i + 1}번째 줄`
    if (CONTROL_RE.test(raw)) problems.push(`${at}: 보이지 않는 제어 글자가 있어요`)
    else if (!l.startsWith('- ')) problems.push(`${at}: "- " 로 시작하지 않아요`)
    else {
      const body = l.slice(2).trim()
      if (!body) problems.push(`${at}: 내용이 비어 있어요`)
      else if (/[<>]/.test(body)) problems.push(`${at}: 채우지 않은 <...> 자리가 있어요`)
      else if (/[`*#[\]]/.test(body)) problems.push(`${at}: 꾸미는 표시(\`, *, #, [ ])는 앱 창에 글자 그대로 보여요`)
      else if (/https?:\/\/|www\./i.test(body)) problems.push(`${at}: 주소는 넣지 않아요`)
      else if (body.length > 120) problems.push(`${at}: 너무 길어요(${body.length}자, 120자까지)`)
      else lines.push(body)
    }
  })
  if (count === 0) problems.push(`${label}이 비어 있어요`)
  if (lines.length > max) problems.push(`${label}은 ${max}줄까지예요(지금 ${lines.length}줄)`)
  return { lines, problems }
}

/**
 * 사용법 파일 검사(있을 때만). 바뀐 점과 같은 규칙, 6줄까지.
 * 설명에서 "바뀐 점" 바로 아래에 붙어 앱의 [앱 업데이트] 창(앞 40줄·1500자)에도 보인다.
 */
export const USAGE_MAX_LINES = 6
export const checkUsage = (text) => checkChanges(text, { max: USAGE_MAX_LINES, label: '사용법' })

/**
 * 틀(docs/release-notes-template.md)의 첫 --- 와 둘째 --- 사이가 릴리스 설명이다.
 * 바뀐 점 · SHA256 · 직전 버전 자리를 채운다. 채우지 못한 <...> 가 남으면 오류.
 */
export function buildNotes(template, { changes, usage = [], sha256, version, prevVersion }) {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error('SHA256 모양이 아니에요')
  if (!isAppVersion(version)) throw new Error(`버전 모양이 아니에요: ${version}`)
  const parts = String(template).replace(/\r\n/g, '\n').split(/^---$/m)
  if (parts.length < 3) throw new Error('설명 틀에서 --- 두 줄 사이를 찾지 못했어요')
  let body = parts[1].trim()
  const changeBlock = changes.map((c) => `- ${c}`).join('\n')
  // 사용법이 있으면 바뀐 점 바로 아래에 "## 사용법" 칸으로 붙인다
  const usageBlock = usage.length ? `\n## 사용법\n${usage.map((u) => `- ${u}`).join('\n')}\n` : ''
  // "## 바뀐 점" 아래의 빈칸 줄들을 바꾼다($ 같은 글자가 치환 문법으로 읽히지 않게 함수로 넘긴다)
  body = body.replace(/(## 바뀐 점\n)(?:- <[^\n]*>\n?)+/, (_, head) => `${head}${changeBlock}\n${usageBlock}`)
  body = body.split('AI-Hub-Setup-<버전>.exe').join(`AI-Hub-Setup-${version}.exe`)
  body = body.split('<release:check 가 알려 준 값>').join(sha256)
  if (prevVersion) body = body.split('<직전 버전>').join(tagOf(prevVersion))
  else body = body.split('**직전 정상 버전(<직전 버전>)**').join('**직전 정상 버전**')
  // <받은 파일> 은 안내용 빈칸이라 그대로 둔다
  const left = body.replace(/<받은 파일>/g, '').match(/<[^<>\n]{1,40}>/g)
  if (left) throw new Error(`설명에 채우지 못한 자리가 남았어요: ${left.join(', ')}`)
  if (!body.includes(changeBlock)) throw new Error('설명 틀의 "## 바뀐 점" 자리를 찾지 못했어요')
  return body + '\n'
}

/** GitHub 이 알려 준 올라간 파일이 내 파일과 같은가. digest 는 "sha256:<hex>" 모양. */
export function assetMatches(asset, { name, size, sha256 }) {
  const problems = []
  if (!asset) return ['올라간 파일을 찾지 못했어요']
  if (asset.name !== name) problems.push(`파일 이름이 달라요: ${asset.name}`)
  if (asset.size !== size) problems.push(`파일 크기가 달라요: ${asset.size} ≠ ${size}`)
  if (asset.state !== 'uploaded') problems.push(`파일이 아직 다 올라가지 않았어요(${asset.state ?? '상태 없음'})`)
  const d = String(asset.digest ?? '')
  if (!d) problems.push('GitHub 이 파일 지문(digest)을 알려 주지 않았어요')
  else if (d.toLowerCase() !== `sha256:${sha256}`) problems.push('파일 지문(SHA256)이 달라요')
  return problems
}

/** 릴리스 하나가 올린 것과 같은가: 태그·설명·파일 정확히 1개. (초안 대조와 공개 뒤 확인에 같이 쓴다) */
export function releaseMatches(r, { tag, notes, name, size, sha256 }, { draft }) {
  if (!r || typeof r !== 'object') return ['릴리스를 읽지 못했어요']
  const problems = []
  if (r.tag_name !== tag) problems.push(`태그가 달라요: ${r.tag_name}`)
  if (Boolean(r.draft) !== draft) problems.push(draft ? '초안이 아니에요' : '아직 초안이에요')
  if (r.prerelease) problems.push('시험판으로 되어 있어요')
  if (String(r.body ?? '').replace(/\r\n/g, '\n').trim() !== String(notes).trim()) problems.push('설명이 올린 것과 달라요')
  const assets = r.assets ?? []
  if (assets.length !== 1) problems.push(`파일이 ${assets.length}개예요(1개여야 해요)`)
  else problems.push(...assetMatches(assets[0], { name, size, sha256 }))
  return problems
}

/** 공개된 릴리스 목록(초안·시험판 제외)에서 가장 높은 버전. 없으면 null. v 가 없는 태그도 앱처럼 버전으로 본다. */
export function highestPublished(releases) {
  let best = null
  for (const r of releases ?? []) {
    if (r.draft || r.prerelease || !parseVer(r.tag_name)) continue
    if (!best || cmpVer(r.tag_name, best) > 0) best = r.tag_name
  }
  return best
}

/** 미리보기 때 사용자에게 보여 준 내용(저장소·태그·파일 지문·설명)의 확인값. 실제로 올릴 때 같아야 한다. */
export function confirmCode({ repo, tag, sha256, notes }) {
  return createHash('sha256').update([repo, tag, sha256, notes].join('\n')).digest('hex').slice(0, 12)
}
