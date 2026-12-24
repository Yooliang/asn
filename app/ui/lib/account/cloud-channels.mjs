import { t } from '../i18n/t.mjs'
import { cloudErrorText } from './cloud-invite.mjs'

export const SKILL_URL = 'https://relay.myasn.app/skill/asn-cloud-agent.md'
export const CHANNEL_NAME_MAX = 40

export const CHANNEL_TEXT = Object.freeze({
  get button() { return t('channels.button') },
  get title() { return t('channels.button') },
  lead: label => t('channels.lead', { label }),
  get loading() { return t('channels.loading') },
  get empty() { return t('channels.empty') },
  get refresh() { return t('common.refresh') },
  get self() { return t('channels.self') },
  get bring() { return t('channels.bring') },
  waiting: name => t('channels.waiting', { name }),
  joined: name => t('channels.joined', { name }),
  get rebring() { return t('channels.rebring') },
  get nameLabel() { return t('channels.name_label') },
  get nameHint() { return t('channels.name_hint') },
  get nameBad() { return t('channels.name_bad', { max: CHANNEL_NAME_MAX }) },
  get confirm() { return t('common.add') },
  get inviting() { return t('channels.inviting') },
  codeLead: (name, channel) => t('channels.code_lead', { channel, name }),
  get safety() { return t('channels.safety') },
  get copy() { return t('common.copy') },
  get copied() { return t('common.copied') },
  get copyFail() { return t('common.copy_failed') },
  get back() { return t('channels.back') },
  get cancel() { return t('common.cancel') },
  get close() { return t('common.done') },
})

export function channelPartnerName(channelName) {
  const s = String(channelName ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim()
  return Array.from(s).slice(0, CHANNEL_NAME_MAX).join('').trim()
}

export function cleanPartnerName(raw) {
  const s = String(raw ?? '').trim()
  const n = Array.from(s).length
  if (!n || n > CHANNEL_NAME_MAX || /[\u0000-\u001f\u007f-\u009f]/.test(s)) return ''
  return s
}

const shellQuote = s => `'${String(s).replace(/'/g, `'\\''`)}'`

export function joinText(code, name) {
  return [
    t('channels.join_read', { url: SKILL_URL }),
    t('channels.join_name', { name }),
    `node claim.mjs --join ${code} --name ${shellQuote(name)}`,
    t('channels.join_safety'),
  ].join('\n')
}

export function cloudChannelRows(r) {
  const list = Array.isArray(r?.channels) ? r.channels : []
  return list.filter(c => c && typeof c.key === 'string' && typeof c.name === 'string').map(c => {
    const j = c.self ? null : c.joined
    const joined = j && typeof j.node === 'string' ? { node: j.node, name: typeof j.name === 'string' ? j.name : '', state: j.state === 'waiting' ? 'waiting' : 'joined' } : null
    const state = c.self ? 'self' : joined ? joined.state : 'open'
    return { key: c.key, name: c.name, state, joined, note: state === 'self' ? CHANNEL_TEXT.self : state === 'waiting' ? CHANNEL_TEXT.waiting(joined.name) : state === 'joined' ? CHANNEL_TEXT.joined(joined.name) : '' }
  })
}

export function createCloudChannels({ api, reactive = globalThis.Vue?.reactive ?? (o => o), clipboard = t => globalThis.navigator.clipboard.writeText(t) }) {
  const s = reactive({ open: false, node: '', label: '', stage: 'loading', rows: [], msg: '', pick: null, name: '', invite: null, copied: false })
  let ask = 0
  const clear = () => Object.assign(s, { stage: 'loading', rows: [], msg: '', pick: null, name: '', invite: null, copied: false })

  async function load() {
    if (!s.node) return
    const mine = ++ask
    Object.assign(s, { stage: 'loading', msg: '', pick: null, invite: null, copied: false })
    try {
      const rows = cloudChannelRows(await api.channels(s.node))
      if (mine !== ask) return
      s.rows = rows; s.stage = 'list'
    } catch (e) {
      if (mine !== ask) return
      s.rows = []; s.msg = cloudErrorText(e); s.stage = 'list'
    }
  }

  function show(slot) {
    ask++
    clear()
    s.node = typeof slot?.node === 'string' ? slot.node : ''
    s.label = typeof slot?.label === 'string' ? slot.label : ''
    s.open = true
    load()
  }

  function hide() {
    if (s.stage === 'inviting') return
    ask++
    clear()
    s.open = false; s.node = ''; s.label = ''
  }

  function choose(key) {
    const row = s.rows.find(r => r.key === key)
    if (!row || row.state === 'self' || row.state === 'joined' || s.stage !== 'list') return
    s.pick = { key: row.key, name: row.name }
    s.name = channelPartnerName(row.name)
    s.msg = ''; s.stage = 'naming'
  }

  async function join() {
    if (s.stage !== 'naming' || !s.pick) return
    const name = cleanPartnerName(s.name)
    if (!name) { s.msg = CHANNEL_TEXT.nameBad; return }
    const mine = ++ask
    s.stage = 'inviting'; s.msg = ''
    try {
      const r = await api.invite(s.node, s.pick.key, name)
      if (mine !== ask) return
      const code = typeof r?.join_code === 'string' ? r.join_code : ''
      if (!code) throw new Error('後台回的資料格式不對')
      const shown = typeof r?.name === 'string' && r.name ? r.name : name
      s.invite = { name: shown, channel: s.pick.name, text: joinText(code, shown) }
      s.stage = 'code'
    } catch (e) {
      if (mine !== ask) return
      s.msg = cloudErrorText(e); s.stage = 'naming'
    }
  }

  async function copy() {
    if (!s.invite) return
    try { await clipboard(s.invite.text); s.copied = true } catch { s.msg = CHANNEL_TEXT.copyFail }
  }

  function back() {
    if (s.stage === 'inviting') return
    load()
  }

  return { state: s, show, hide, load, choose, join, copy, back }
}
