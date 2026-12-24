import { CLAUDE_ALIASES } from './remote-models.mjs'

const CLAUDE_VERSIONS = Object.freeze({
  fable: ['5.2', '5.1', '5'],
  opus: ['5.6', '5.5', '5'],
  sonnet: ['5.6', '5.5', '5'],
  haiku: ['5.5'],
})

export const EFFORTS = Object.freeze([
  { id: 'low', label: '低' }, { id: 'medium', label: '中' }, { id: 'high', label: '高' }, { id: 'xhigh', label: '很高' }, { id: 'max', label: '最高' },
])

export const PI_EFFORTS = Object.freeze([{ id: 'off', label: '關' }, { id: 'minimal', label: '最低' }, ...EFFORTS])
const SCALE = ['none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']
const capital = id => id[0].toUpperCase() + id.slice(1)
export const effortLabel = id => PI_EFFORTS.find(e => e.id === id)?.label ?? (id === 'none' ? PI_EFFORTS[0].label : id ? capital(id) : '')

export const PICK_TEXT = Object.freeze({
  title: '切換模型', model: '模型', version: '版本', effort: '思考強度', now: '目前', latest: '最新',
  effortNote: '越高想得越久，也越耗用量。',
  effortGone: label => `這個模型沒有「${label}」這一檔。`,
  same: '跟目前一樣，不用切換', sameHint: '選別的模型、版本或思考強度再按切換。',
  noModel: '讀不到目前用的模型', noEffort: '讀不到思考強度',
})

const CLAUDE_VERSION_NOTE = '選「最新」，之後出新版會自動跟上；選舊版就固定在那一版。'
const CLAUDE_KEEP = Object.freeze({
  effect: '不會關掉視窗，直接在原本的視窗裡切換，對話會接續。',
  busy: '正在切換…（不會關掉視窗，直接在原本的視窗裡切換）',
})
export const REOPEN_EFFECT = '會關掉原本的視窗，再開一個新的。這個視窗裡正在打的字會不見，對話會接續。'
export const REOPEN_BUSY = '正在切換…（舊視窗關掉、新視窗開好大約要十幾秒）'
const CLAUDE_REOPEN = Object.freeze({
  effect: REOPEN_EFFECT,
  own: '這是你自己開的視窗，原本的終端機分頁會留下，可以自己關掉。',
  busy: REOPEN_BUSY,
})

const CLAUDE_FULL = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?$/

export const CLAUDE_MODELS = Object.freeze(CLAUDE_ALIASES.map(id => ({
  id, label: id[0].toUpperCase() + id.slice(1),
  versions: CLAUDE_VERSIONS[id].map((v, i) => ({ label: v, send: i === 0 ? id : `claude-${id}-${v.replace('.', '-')}` })),
})))

export function claudeNow(raw) {
  const full = String(raw ?? '').trim()
  const bare = full.toLowerCase().replace(/\[[^\]]*\]$/, '')
  const alias = CLAUDE_MODELS.find(m => m.id === bare)
  if (alias) return { model: alias.id, version: alias.versions[0].label, name: '' }
  const [, family, major, minor] = CLAUDE_FULL.exec(bare) ?? []
  const known = CLAUDE_MODELS.find(m => m.id === family)
  const version = known ? (minor ? `${major}.${minor}` : major) : ''
  if (known?.versions.some(v => v.label === version)) return { model: known.id, version, name: '' }
  return { model: known?.id ?? '', version: '', name: full }
}

export function claudeChoices(q) {
  const how = q?.viaPlugin ? CLAUDE_KEEP : CLAUDE_REOPEN
  return {
    models: CLAUDE_MODELS, efforts: EFFORTS, versionNote: CLAUDE_VERSION_NOTE,
    now: { ...claudeNow(q?.model), effort: EFFORTS.some(e => e.id === q?.effort) ? q.effort : '' },
    effect: [how.effect, !q?.viaPlugin && q?.ownWindow ? how.own : ''].join(''), busy: how.busy,
  }
}

const modelOf = (c, id) => c.models.find(m => m.id === id)
export const versionsOf = (c, id) => modelOf(c, id)?.versions ?? []
export const effortsOf = (c, id, version = '') => versionsOf(c, id).find(v => v.label === version)?.efforts ?? modelOf(c, id)?.efforts ?? c.efforts ?? []

export const startPick = c => ({ model: c.now.model, version: c.now.version, effort: c.now.effort })

function levelFor(levels, effort) {
  const rank = id => SCALE.indexOf(id)
  if (levels.some(e => e.id === effort)) return effort
  if (rank(effort) >= 0) return (levels.filter(e => rank(e.id) >= 0 && rank(e.id) <= rank(effort)).at(-1) ?? levels[0])?.id ?? ''
  return levels.some(e => e.send) ? (levels.find(e => e.id === 'medium') ?? levels[0]).id : ''
}

const atLevel = (c, sel, model, version) => ({ model, version, effort: levelFor(effortsOf(c, model, version), sel.effort || c.now.effort) })
export const pickModel = (c, sel, id) => atLevel(c, sel, id, id === c.now.model ? c.now.version : versionsOf(c, id)[0]?.label ?? '')
export const pickVersion = (c, sel, version) => atLevel(c, sel, sel.model, version)

export function pickText(c, sel) {
  const still = sel.model === c.now.model && sel.version === c.now.version
  const name = still && c.now.name ? c.now.name : [modelOf(c, sel.model)?.label ?? sel.model, sel.version].filter(Boolean).join(' ')
  const effort = effortsOf(c, sel.model, sel.version).find(e => e.id === sel.effort)?.label
  return [name, effort ? `${PICK_TEXT.effort}：${effort}` : ''].filter(Boolean).join('，')
}

export function nowText(c) {
  const { model, version, name, effort } = c.now
  const known = model || name
  if (!known) return effort ? `${PICK_TEXT.noModel}，${pickText(c, c.now)}` : PICK_TEXT.noModel
  return effort || !effortsOf(c, model, version).length ? pickText(c, c.now) : `${pickText(c, c.now)}（${PICK_TEXT.noEffort}）`
}

export function pickChange(c, sel) {
  const moved = sel.model !== c.now.model || sel.version !== c.now.version
  const level = effortsOf(c, sel.model, sel.version).find(e => e.id === sel.effort)
  if (level?.send) return moved || sel.effort !== c.now.effort ? { model: level.send } : {}
  const send = versionsOf(c, sel.model).find(v => v.label === sel.version)?.send ?? sel.model
  return {
    ...(moved ? { model: send } : {}),
    ...(sel.effort && (moved || sel.effort !== c.now.effort) ? { effort: sel.effort } : {}),
  }
}

export function pickSections(c, sel) {
  const T = PICK_TEXT
  const versions = versionsOf(c, sel.model)
  const efforts = effortsOf(c, sel.model, sel.version)
  const lost = c.now.effort && !efforts.some(e => e.id === c.now.effort) ? effortLabel(c.now.effort) : ''
  const onNow = sel.model !== '' && sel.model === c.now.model
  return [
    { key: 'model', label: c.names?.model ?? T.model, note: c.modelNote ?? '', items: c.models.map(m => ({ id: m.id, label: m.label, on: m.id === sel.model, tag: m.id === c.now.model ? T.now : '' })) },
    { key: 'version', label: c.names?.version ?? T.version, note: c.versionNote ?? '', items: versions.map((v, i) => ({ id: v.label, label: v.label, on: v.label === sel.version, tag: onNow && v.label === c.now.version ? T.now : !c.names && i === 0 && versions.length > 1 ? T.latest : '' })) },
    { key: 'effort', label: T.effort, note: [lost ? T.effortGone(lost) : '', T.effortNote, c.effortNote ?? ''].join(''), items: efforts.map(e => ({ id: e.id, label: e.label, on: e.id === sel.effort, tag: '' })) },
  ].filter(s => s.items.length)
}
