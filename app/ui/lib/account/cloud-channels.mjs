import { cloudErrorText } from './cloud-invite.mjs'

export const SKILL_URL = 'https://relay.myasn.app/skill/asn-cloud-agent.md'
export const CHANNEL_NAME_MAX = 40
const JOIN_VENDORS = Object.freeze(['claude', 'codex', 'gemini', 'grok', 'muse'])

export const CHANNEL_TEXT = Object.freeze({
  button: '加入夥伴',
  title: '加入夥伴',
  lead: label => `「${label}」回報的頻道。帶入一個頻道，它就會以你取的名字成為 ASN 上的一位夥伴，可以收信、寄信。`,
  loading: '正在讀取頻道清單…',
  empty: '這個雲端代理還沒回報頻道清單。請在它的對話裡請它照技能說明回報頻道，再按「重新整理」。',
  refresh: '重新整理',
  self: '代理所在',
  bring: '帶入',
  waiting: name => `等待加入：${name}`,
  joined: name => `已加入：${name}`,
  rebring: '重新產生',
  nameLabel: '夥伴名字',
  nameHint: '這個名字會出現在 ASN 的夥伴名單上，之後可以在設備頁改。',
  nameBad: `請輸入夥伴的名字（1 到 ${CHANNEL_NAME_MAX} 個字）`,
  confirm: '加入',
  inviting: '產生加入碼中…',
  codeLead: (name, channel) => `把下面這段貼到「${channel}」這個頻道的對話裡，它就會以「${name}」加入 ASN。`,
  safety: '加入碼 10 分鐘內有效、只能用一次。只貼到你自己的那個頻道，不要傳給別人。過期了回到清單重新產生就好。',
  copy: '複製',
  copied: '已複製',
  copyFail: '複製沒有成功，請手動選取後複製',
  back: '回到清單',
  cancel: '取消',
  close: '完成',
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

export function joinText(code, name, vendor = '') {
  return [
    `請閱讀並照著做：${SKILL_URL}`,
    `在這個頻道用加入碼加入 ASN，名字是「${name}」：`,
    `node claim.mjs --join ${code} --name ${shellQuote(name)}${JOIN_VENDORS.includes(vendor) ? ` --vendor ${vendor}` : ''}`,
    '加入碼只能用一次，不要寫進檔案或貼到別處。加入好之後回報我。',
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
  const s = reactive({ open: false, node: '', label: '', vendor: '', stage: 'loading', rows: [], msg: '', pick: null, name: '', invite: null, copied: false })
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
    s.vendor = typeof slot?.vendor === 'string' ? slot.vendor : ''
    s.open = true
    load()
  }

  function hide() {
    if (s.stage === 'inviting') return
    ask++
    clear()
    s.open = false; s.node = ''; s.label = ''; s.vendor = ''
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
      s.invite = { name: shown, channel: s.pick.name, text: joinText(code, shown, s.vendor) }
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
