// 發版與官網部署守門共用的「結構判斷」基礎（#2782）：先用 workflow-yaml.mjs 真正解析，守門再看解析後的結構，不再逐行比對文字。
// 這裡放五份守門都要的取值函式與共用規則（觸發、頂層權限、uses 釘版本、checkout、run 區塊、縮排），每條規則回「違規訊息陣列」，空陣列＝通過。
// 解析失敗（不支援的語法）一律當違規回報檔名與行號，不略過、不猜。
import { parseWorkflowYaml, WorkflowYamlError } from './workflow-yaml.mjs'

export const isMap = v => v !== null && typeof v === 'object' && !Array.isArray(v)
export const asList = v => (v === null || v === undefined ? [] : Array.isArray(v) ? v : [v])
export const sorted = o => Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}: ${v}`).join(', ')

/** 解析 workflow 原文；成功回 { wf }，解析不了（不支援的語法）回 { error: 訊息 } */
export function loadWorkflow(raw, label = 'workflow') {
  try {
    const { doc, flowKeys } = parseWorkflowYaml(raw, label)
    if (!isMap(doc)) return { error: `${label}：最上層不是 mapping，沒辦法判斷` }
    return { wf: { doc, flowKeys, label, jobs: isMap(doc.jobs) ? doc.jobs : {}, on: doc.on, perms: doc.permissions } }
  } catch (e) {
    if (e instanceof WorkflowYamlError) return { error: e.message }
    throw e
  }
}

/** 守門測試的壞例子用：壞例子本身要是合法的 YAML，否則只是被「解析失敗」擋下，沒有測到想測的那條規則；是就回那一則訊息，不是回 undefined */
export const parseFailure = problems => problems.find(m => m.startsWith('YAML 解析失敗'))

export const stepsOf = job => asList(job?.steps).filter(isMap)
export const needsOf = job => asList(job?.needs).map(String)
export const jobsOf = raw => loadWorkflow(raw).wf.jobs
export const uploadPaths = step => (typeof step.with?.path === 'string' ? step.with.path.split('\n').map(x => x.trim()).filter(Boolean) : [])
export const permsOf = job => (isMap(job?.permissions) ? { ...job.permissions } : null)
export const envNameOf = job => (typeof job?.environment === 'string' ? job.environment : null)
export const allSteps = wf => Object.values(wf.jobs).flatMap(stepsOf)

/** 把一段解析後的結構攤成「key: 值」一行一行的文字（註解不在裡面；多行的值原樣接在後面），給「這段裡有沒有某個詞」這類規則用 */
export function kvLines(node, out = []) {
  if (Array.isArray(node)) { for (const x of node) kvLines(x, out) } else if (isMap(node)) {
    for (const [k, v] of Object.entries(node)) {
      if (isMap(v) || Array.isArray(v)) { out.push(`${k}:`); kvLines(v, out) } else out.push(`${k}: ${v ?? ''}`)
    }
  } else if (node !== null && node !== undefined) out.push(String(node))
  return out
}
export const textOf = node => kvLines(node).join('\n')
/** 結構裡（含巢狀）有沒有叫這個名字的 key */
export const hasKeyDeep = (node, key) => (isMap(node) ? Object.entries(node).some(([k, v]) => k === key || hasKeyDeep(v, key)) : Array.isArray(node) ? node.some(x => hasKeyDeep(x, key)) : false)
/** 一段結構裡用到的 secrets 名稱（不含 GITHUB_TOKEN），排序去重 */
export const secretsOf = node => [...new Set([...textOf(node).matchAll(/secrets\.(?!GITHUB_TOKEN\b)([A-Za-z0-9_]+)/g)].map(m => m[1]))].sort()

/** 全部步驟的 run 內容：[{ job, step, body }]，body 是字串（單行或區塊） */
export function runBlocks(wf) {
  return Object.entries(wf.jobs).flatMap(([job, j]) => stepsOf(j).filter(s => typeof s.run === 'string').map(step => ({ job, step, body: step.run })))
}
export const usesOf = wf => [...Object.values(wf.jobs).flatMap(j => (typeof j?.uses === 'string' ? [j.uses] : [])), ...allSteps(wf).flatMap(s => (typeof s.uses === 'string' ? [s.uses] : []))]

export const flowProblems = wf => [...new Set(wf.flowKeys.filter(k => ['on', 'permissions', 'needs'].includes(k)))].map(k => `flow-style 的 ${k}:（解析器不支援，請改成區塊寫法）`)

export const FORBIDDEN_TRIGGERS = ['branches', 'pull_request', 'pull_request_target', 'workflow_dispatch', 'schedule', 'workflow_run', 'workflow_call', 'repository_dispatch', 'release']
/** 只吃一種標籤的發版 workflow：on 只有 push、push 底下只有 tags、tags 只有這一條、沒有任何別的觸發來源 */
export function tagTriggerProblems(wf, tag) {
  if (!isMap(wf.on)) return ['找不到區塊寫法的 on:']
  const bad = []
  const keys = Object.keys(wf.on)
  if (keys.join() !== 'push') bad.push(`on: 只能有 push，現在是 [${keys.join(', ')}]`)
  const push = isMap(wf.on.push) ? wf.on.push : {}
  if (Object.keys(push).join() !== 'tags') bad.push(`on.push 底下只能有 tags:，現在是 [${Object.keys(push).map(k => `${k}:`).join(', ')}]`)
  const tags = asList(push.tags)
  if (tags.join() !== tag) bad.push(`標籤規則只能是 '${tag}'，現在是 [${tags.join(', ')}]`)
  for (const k of FORBIDDEN_TRIGGERS) if (hasKeyDeep(wf.on, k)) bad.push(`on: 不准有 ${k}`)
  return bad
}

/** 頂層 permissions 只能是 contents: read */
export function topPermsProblems(wf) {
  if (!isMap(wf.perms)) return ['頂層缺 permissions: 區塊']
  const now = Object.entries(wf.perms).map(([k, v]) => `${k}: ${v}`)
  return now.join('|') === 'contents: read' ? [] : [`頂層 permissions 只能是 contents: read，現在是 ${now.join(' / ')}`]
}

/** 每個 uses 都要釘到 40 位 commit；local＝true 時 ./ 開頭的本地 action 只准放 .github/actions/ */
export function usesProblems(wf, { local = false, min = 0 } = {}) {
  const uses = usesOf(wf)
  const bad = uses.length < min ? [`uses 命中數太少：${uses.length}`] : []
  for (const ref of uses) {
    if (local && ref.startsWith('./')) { if (!ref.startsWith('./.github/actions/')) bad.push(`本地 action 只能放 .github/actions/：${ref}`); continue }
    if (!/^[\w.-]+\/[\w.\/-]+@[0-9a-f]{40}$/.test(ref)) bad.push(`action 沒鎖到 40 位 commit：${ref}`)
  }
  return bad
}

/** 每個 checkout 都要 with.persist-credentials: false，至少 min 個 */
export function checkoutProblems(wf, min) {
  const co = allSteps(wf).filter(s => /^actions\/checkout@/.test(s.uses ?? ''))
  const bad = co.length < min ? ['checkout 命中數太少'] : []
  for (const s of co) if (!(isMap(s.with) && s.with['persist-credentials'] === 'false')) bad.push('checkout 沒有 persist-credentials: false')
  return bad
}

/** 多行的 run 要以 set -euo pipefail 開頭（區塊寫法的 run 值一定以換行結尾） */
export function pipefailProblems(wf) {
  const bad = []
  for (const { body } of runBlocks(wf)) {
    if (!/\n/.test(body)) continue
    const first = body.trimStart().split('\n')[0].trim()
    if (first !== 'set -euo pipefail') bad.push(`多行 run: 要以 set -euo pipefail 開頭：${first.slice(0, 40)}`)
  }
  return bad
}

/** run 區塊規則（#1892）：不內插 ${{ }}、不 || true、不 set +e、不 continue-on-error；allow 是整行精確相等才放行的例外（附理由與至少命中次數） */
export function runProblems(wf, { min, allow = [] }) {
  const bad = []
  const bodies = runBlocks(wf).map(r => r.body.split('\n'))
  if (bodies.length < min) bad.push(`run 區塊命中數太少：${bodies.length}`)
  const hits = new Map(allow.map(a => [a.line, 0]))
  for (const body of bodies) {
    const kept = []
    for (const l of body) {
      const t = l.trim()
      if (hits.has(t)) { hits.set(t, hits.get(t) + 1); continue }
      kept.push(l)
    }
    const text = kept.join('\n')
    const at = text.indexOf('${{')
    if (at >= 0) bad.push(`run 內不准 \${{ }}（改經 env:）：${text.slice(Math.max(0, at - 20), at + 40).replace(/\n/g, ' ')}`)
    if (/\|\|\s*true\b/.test(text)) bad.push('不准 || true（含 || 後換行再接 true）')
    if (/\bset\s+(?:-\w+\s+)*\+[a-z]*e[a-z]*\b/.test(text) || /\bset\s+\+o\s+errexit\b/.test(text)) bad.push('不准 set +e／set +eu／set +o errexit')
  }
  for (const a of allow) if (hits.get(a.line) < a.min) bad.push(`白名單「${a.line.slice(0, 40)}」命中 ${hits.get(a.line)} 次，少於 ${a.min}（${a.why}）`)
  if (/continue-on-error/.test(textOf(wf.doc))) bad.push('不准 continue-on-error')
  return bad
}

/** 縮排：全用 2 的倍數、沒有 tab（純排版規則，逐行看；行尾註解先剝掉再算） */
export function indentProblems(raw) {
  const bad = []
  for (const l of String(raw).replace(/\r\n/g, '\n').split('\n').map(x => x.replace(/(^|\s)#.*$/, ''))) {
    if (/\t/.test(l)) bad.push('有 tab')
    else if (l.trim() && (l.length - l.trimStart().length) % 2) bad.push(`縮排不是 2 的倍數：${l.trim().slice(0, 40)}`)
  }
  return bad
}

export const orderProblems = (who, text, order) => order.flatMap((k, i) => {
  const at = text.indexOf(k)
  if (at < 0) return [`${who} 缺 ${k}`]
  return i > 0 && text.indexOf(order[i - 1]) >= 0 && at < text.indexOf(order[i - 1]) ? [`${who} 的順序不對：${k} 要在 ${order[i - 1]} 之後`] : []
})
