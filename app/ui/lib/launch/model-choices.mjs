import { t } from '../i18n/t.mjs'
import { CLAUDE_ALIASES } from './remote-models.mjs'

const CLAUDE_VERSIONS = Object.freeze({
  fable: ['5.2', '5.1', '5'],
  opus: ['5.6', '5.5', '5'],
  sonnet: ['5.6', '5.5', '5'],
  haiku: ['5.5'],
})

export const EFFORTS = Object.freeze([
  { id: 'low', get label() { return t('model.effort_low') } },
  { id: 'medium', get label() { return t('model.effort_medium') } },
  { id: 'high', get label() { return t('model.effort_high') } },
  { id: 'xhigh', get label() { return t('model.effort_xhigh') } },
  { id: 'max', get label() { return t('model.effort_max') } },
])

export const PI_EFFORTS = Object.freeze([
  { id: 'off', get label() { return t('model.effort_off') } },
  { id: 'minimal', get label() { return t('model.effort_minimal') } },
  ...EFFORTS,
])
const SCALE = ['none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']
const capital = id => id[0].toUpperCase() + id.slice(1)
export const effortLabel = id => PI_EFFORTS.find(e => e.id === id)?.label ?? (id === 'none' ? PI_EFFORTS[0].label : id === 'default' ? t('model.effort_default') : id ? capital(id) : '')

export const PICK_TEXT = Object.freeze({
  get title() { return t('model.title') },
  get model() { return t('model.model') },
  get version() { return t('model.version') },
  get effort() { return t('model.effort') },
  get now() { return t('model.now') },
  get latest() { return t('model.latest') },
  get effortNote() { return t('model.effort_note') },
  get same() { return t('model.same') },
  get sameHint() { return t('model.same_hint') },
  get noModel() { return t('model.no_model') },
  get noEffort() { return t('model.no_effort') },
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

function switchEffect(q) {
  if (q?.viaPlugin) return { effect: t('model.keep_effect'), busy: t('model.keep_busy') }
  return { effect: q?.ownWindow ? t('model.reopen_own_effect') : t('model.reopen_effect'), busy: t('model.reopen_busy') }
}

export function claudeChoices(q) {
  return {
    models: CLAUDE_MODELS, efforts: EFFORTS, versionNote: t('model.version_note'),
    now: { ...claudeNow(q?.model), effort: EFFORTS.some(e => e.id === q?.effort) ? q.effort : '' },
    ...switchEffect(q),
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
  if (!effort) return name
  return name ? t('model.with_effort', { model: name, effort }) : t('model.effort_is', { effort })
}

export function nowText(c) {
  const { model, version, name, effort } = c.now
  const known = model || name
  if (!known) return effort ? t('model.no_model_with', { none: PICK_TEXT.noModel, effort: pickText(c, c.now) }) : PICK_TEXT.noModel
  return effort || !effortsOf(c, model, version).length ? pickText(c, c.now) : t('model.with_note', { model: pickText(c, c.now), note: PICK_TEXT.noEffort })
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
    { key: 'effort', label: T.effort, note: lost ? t('model.effort_gone', { level: lost }) : c.effortNote ?? T.effortNote, items: efforts.map(e => ({ id: e.id, label: e.label, on: e.id === sel.effort, tag: '' })) },
  ].filter(s => s.items.length)
}
