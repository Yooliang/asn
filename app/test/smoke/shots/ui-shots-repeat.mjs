export const REPEAT_PROBES = ['none', 'blur', 'noring', 'snap']
export const MAX_REPEAT = 200

export const parseProbeName = v => {
  if (!REPEAT_PROBES.includes(v)) throw new Error(`--probe 只能是 ${REPEAT_PROBES.join('、')}（收到 ${v}）`)
  return v
}

export const parseRepeatCount = v => {
  const n = Number(v)
  if (!Number.isInteger(n) || n < 1 || n > MAX_REPEAT) throw new Error(`--repeat 要是 1～${MAX_REPEAT} 的整數（收到 ${v}）`)
  return n
}

export const exactScenarios = (list, name) => {
  const hit = list.filter(s => [name].includes(s.name))
  if (!hit.length) throw new Error(`--exact ${name} 沒有對到任何情境（要寫完整名稱；被排除的不穩情境要加 --include-unstable）`)
  return hit
}

const PROBE_SOURCES = {
  none: '',
  blur: `(() => { document.activeElement?.blur?.(); return true })()`,
  noring: `(() => { const st = document.createElement('style'); st.textContent = '*:focus-visible{outline:none !important}'; document.head.appendChild(st); return true })()`,
  snap: `(() => { const p = [...document.querySelectorAll('.chatpane')].find(e => e.getClientRects().length > 0); const m = p && p.querySelector('.msgs'); if (m) m.scrollTop = Math.round(m.scrollTop); const d = document.scrollingElement; if (d) d.scrollTop = Math.round(d.scrollTop); return true })()`,
}

const MOUSE_PROBES = new Set(['blur'])

export const repeatProbeSource = name => PROBE_SOURCES[parseProbeName(name)]

export const applyRepeatProbe = async (S, name, evalValue) => {
  const src = repeatProbeSource(name)
  if (!src) return false
  await evalValue(S, src, true)
  if (MOUSE_PROBES.has(name)) await S('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 })
  return true
}

export const repeatStateSource = () => `(() => {
  const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'
  const pane = [...document.querySelectorAll('.chatpane')].find(vis)
  const m = pane ? pane.querySelector('.msgs') : null
  const f = (pane || document).querySelector('.msg.flash')
  const top = m ? m.getBoundingClientRect().top : 0
  const first = m ? [...m.querySelectorAll('.msg')].find(e => e.getBoundingClientRect().bottom > top) : null
  let sc = first ? first.parentElement : null
  while (sc && sc !== document.documentElement && !(sc.scrollHeight > sc.clientHeight && /auto|scroll/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement
  const fr = first ? first.getBoundingClientRect() : null
  const b = f ? f.getBoundingClientRect() : null
  const a = document.activeElement
  const cls = a && typeof a.className === 'string' && a.className.trim() ? '.' + a.className.trim().split(/\\s+/).join('.') : ''
  return {
    scrollTop: m ? m.scrollTop : null,
    scroller: sc && sc !== document.documentElement ? sc.tagName.toLowerCase() + (typeof sc.className === 'string' && sc.className.trim() ? '.' + sc.className.trim().split(/\\s+/).join('.') : '') : null,
    scrollerTop: sc && sc !== document.documentElement ? sc.scrollTop : null,
    pageScroll: document.scrollingElement ? document.scrollingElement.scrollTop : null,
    firstText: first ? (first.textContent || '').trim().slice(0, 20) : null,
    firstRect: fr ? [fr.x, fr.y, fr.width, fr.height] : null,
    flashRect: b ? [b.x, b.y, b.width, b.height] : null,
    flashCount: (pane || document).querySelectorAll('.msg.flash').length,
    animations: document.getAnimations().length,
    active: a ? a.tagName.toLowerCase() + cls : null,
  }
})()`

export const diffStats = (a, b) => {
  if (a.width !== b.width || a.height !== b.height) return { count: -1, sizeMismatch: `${a.width}x${a.height} 對 ${b.width}x${b.height}`, maxDelta: 255, minX: null, maxX: null, minY: null, maxY: null }
  let count = 0, maxDelta = 0, minX = Infinity, maxX = -1, minY = Infinity, maxY = -1
  const n = a.width * a.height
  for (let p = 0; p < n; p++) {
    let d = 0
    for (let c = 0; c < 4; c++) d = Math.max(d, Math.abs(a.data[p * 4 + c] - b.data[p * 4 + c]))
    if (d === 0) continue
    count++
    if (d > maxDelta) maxDelta = d
    const x = p % a.width, y = (p - x) / a.width
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  return count ? { count, sizeMismatch: '', maxDelta, minX, maxX, minY, maxY } : { count: 0, sizeMismatch: '', maxDelta: 0, minX: null, maxX: null, minY: null, maxY: null }
}

export const diffMask = (a, b) => {
  const out = new Uint8Array(a.width * a.height * 4)
  for (let p = 0; p < a.width * a.height; p++) {
    const o = p * 4
    const bad = a.data[o] !== b.data[o] || a.data[o + 1] !== b.data[o + 1] || a.data[o + 2] !== b.data[o + 2] || a.data[o + 3] !== b.data[o + 3]
    if (bad) { out[o] = 255; out[o + 1] = 0; out[o + 2] = 64; out[o + 3] = 255 }
    else { const g = (a.data[o] * 30 + a.data[o + 1] * 59 + a.data[o + 2] * 11) / 100; out[o] = out[o + 1] = out[o + 2] = 255 - (255 - g) * 0.3; out[o + 3] = 255 }
  }
  return { width: a.width, height: a.height, data: out }
}

export const exceedsTolerance = (s, tol) => Boolean(s.sizeMismatch) || s.count > tol.maxDiffPixels || s.maxDelta > tol.maxDelta

const NO_TOLERANCE = { maxDiffPixels: 0, maxDelta: 0 }

export const summarizeRounds = (entries, tol = NO_TOLERANCE) => {
  const measured = entries.filter(e => e.stats)
  const bad = measured.filter(e => e.stats.count !== 0)
  const overRounds = bad.filter(e => exceedsTolerance(e.stats, tol)).length
  const boxed = bad.filter(e => e.stats.minX !== null)
  const box = boxed.length ? { minX: Math.min(...boxed.map(e => e.stats.minX)), maxX: Math.max(...boxed.map(e => e.stats.maxX)), minY: Math.min(...boxed.map(e => e.stats.minY)), maxY: Math.max(...boxed.map(e => e.stats.maxY)) } : null
  return { total: entries.length, measured: measured.length, missing: entries.length - measured.length, diffRounds: bad.length, overRounds, withinRounds: bad.length - overRounds, rate: measured.length ? bad.length / measured.length : 0, box, bad }
}

const describeStats = s => s.sizeMismatch ? `尺寸不同 ${s.sizeMismatch}` : `${s.count} 個像素，x ${s.minX}～${s.maxX}、y ${s.minY}～${s.maxY}，最大色差 ${s.maxDelta}`

export const repeatSummaryLine = (name, sm) => `量測結果｜情境 ${name}｜本次輪數 ${sm.measured}｜差異輪數 ${sm.diffRounds}`

export const repeatToleranceLine = (name, sm, tol) => `容差判定｜情境 ${name}｜容差 差異像素 ≤ ${tol.maxDiffPixels} 且單點色差 ≤ ${tol.maxDelta}｜超過容差輪數 ${sm.overRounds}｜容差內有差異輪數 ${sm.withinRounds}`

export const formatRepeatReport = ({ name, probe, repeat, sections, problems = [], tolerance = NO_TOLERANCE }) => {
  const pair = summarizeRounds(sections[0]?.entries ?? [], tolerance)
  const lines = [`# 單情境連跑 ${name}（${repeat} 輪，探針 ${probe}，差異輪數以零容差計）`, '', repeatSummaryLine(name, pair), repeatToleranceLine(name, pair, tolerance), '']
  for (const { title, entries } of sections) {
    const sm = summarizeRounds(entries, tolerance)
    lines.push(`## ${title}：有差異輪數 ${sm.diffRounds}／${sm.measured}（事件率 ${(sm.rate * 100).toFixed(1)}%），超過容差 ${sm.overRounds}、容差內 ${sm.withinRounds}${sm.missing ? `，${sm.missing} 輪沒有截圖` : ''}`, '')
    if (sm.box) lines.push(`差異座標總範圍：x ${sm.box.minX}～${sm.box.maxX}、y ${sm.box.minY}～${sm.box.maxY}`, '')
    if (sm.bad.length) lines.push('| 輪 | 差異 |', '|---|---|', ...sm.bad.map(e => `| ${e.label} | ${describeStats(e.stats)} |`), '')
    else lines.push('全部一致', '')
  }
  if (problems.length) lines.push('## 出錯', '', ...problems.map(p => `- ${p}`), '')
  return lines.join('\n')
}

export const SETTLED_SHOT_GAP_MS = 250
export const SETTLED_SHOT_MAX = 6

export const captureSettled = async (capture, { sleep, gapMs = SETTLED_SHOT_GAP_MS, max = SETTLED_SHOT_MAX }) => {
  let last = await capture()
  for (let n = 2; n <= max; n++) {
    await sleep(gapMs)
    const cur = await capture()
    if (cur.equals(last)) return { png: cur, shots: n, settled: true }
    last = cur
  }
  return { png: last, shots: max, settled: false }
}

export const settledShotNote = ({ shots, settled }) => settled ? (shots > 2 ? `截圖連拍到第 ${shots} 張才不再變` : '') : `截圖連拍 ${shots} 張都還在變`
