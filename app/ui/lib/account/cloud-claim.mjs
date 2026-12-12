import { cloudErrorText } from './cloud-invite.mjs'

export const CODE_LEN = 8
const CODE_CHAR = /[A-HJ-NP-Z2-9]/

export const CLAIM_TEXT = Object.freeze({
  button: '配對',
  title: '配對雲端',
  lead: account => `輸入雲端代理在對話裡給你的 8 碼設備碼，可以整組直接貼上。配對好，這個雲端就歸「${account}」這個帳號。`,
  safety: '設備碼 10 分鐘內有效、只能用一次。只輸入你剛請自己的雲端代理申請時拿到的設備碼，別人傳給你的不要輸入。',
  boxes: '設備碼',
  box: i => `設備碼第 ${i + 1} 碼`,
  checking: '正在確認設備碼…',
  joining: '配對中…',
  host: '這組設備碼是一台主機申請的，不是雲端代理，不能配對到雲端欄。請改用雲端代理給你的設備碼。',
  noAccount: '不知道要配對到哪個帳號，請關掉後從帳號卡的「配對」再開一次。',
  cancel: '取消',
  close: '完成',
  done: (name, account) => `已把「${name || '雲端代理'}」配對到「${account}」。它會自己拿到金鑰，連上後帳號卡的雲端欄就會顯示已連線。名字之後可以在設備頁改。`,
})

export const CLOUD_NAME_PREFIX = Object.freeze({ claude: 'Claude 雲端', codex: 'Codex 雲端', grok: 'Grok 雲端' })
const NAME_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export function cloudNameOf(vendor, rand = n => globalThis.crypto.getRandomValues(new Uint8Array(n))) {
  const tail = [...rand(4)].map(b => NAME_CHARS[b % NAME_CHARS.length]).join('')
  return `${CLOUD_NAME_PREFIX[vendor] ?? '雲端'}-${tail}`
}

export const emptyBoxes = () => Array(CODE_LEN).fill('')

export const codeChars = text => [...String(text ?? '').toUpperCase()].filter(c => CODE_CHAR.test(c))

const CODE_IN_TEXT = /(?<![A-Z0-9])([A-HJ-NP-Z2-9]{4})[ \t]*[-‐‑–—－][ \t]*([A-HJ-NP-Z2-9]{4})(?![A-Z0-9])/

export function codeOfText(text) {
  const m = CODE_IN_TEXT.exec(String(text ?? '').toUpperCase())
  return m ? [...m[1], ...m[2]] : codeChars(text)
}

export function typedOf(old, value) {
  const v = String(value ?? ''), o = String(old ?? '')
  if (!o || v.length <= o.length) return v === o ? '' : v
  if (v.startsWith(o)) return v.slice(o.length)
  if (v.endsWith(o)) return v.slice(0, v.length - o.length)
  return v
}

export function putChars(boxes, at, text) {
  const chars = codeOfText(text)
  const next = boxes.slice(0, CODE_LEN)
  while (next.length < CODE_LEN) next.push('')
  if (!chars.length) return { boxes: next, focus: at, changed: false }
  let i = chars.length >= CODE_LEN ? 0 : Math.max(0, Math.min(at, CODE_LEN - 1))
  for (const c of chars) { if (i >= CODE_LEN) break; next[i++] = c }
  return { boxes: next, focus: Math.min(i, CODE_LEN - 1), changed: true }
}

export function backKey(boxes, at) {
  const next = boxes.slice()
  if (next[at]) { next[at] = ''; return { boxes: next, focus: at } }
  const prev = Math.max(0, at - 1)
  next[prev] = ''
  return { boxes: next, focus: prev }
}

export const claimCodeOf = boxes => (boxes.length === CODE_LEN && boxes.every(c => c && CODE_CHAR.test(c)) ? boxes.slice(0, 4).join('') + '-' + boxes.slice(4).join('') : '')

export function readPeek(r) {
  return { cloud: r?.kind === 'cloud', name: typeof r?.name === 'string' ? r.name : '' }
}

export function cleanBind(b) {
  const vendor = typeof b?.vendor === 'string' ? b.vendor.trim() : ''
  const account = typeof b?.account === 'string' ? b.account.trim().toLowerCase() : ''
  return vendor && account ? { vendor, account } : null
}

export function createCloudClaim({ api, reactive = globalThis.Vue?.reactive ?? (o => o), onDone = () => {}, nameOf = cloudNameOf }) {
  const s = reactive({ open: false, boxes: emptyBoxes(), focus: 0, stage: 'code', msg: '', bind: null, done: '' })
  let ask = 0
  const failed = new Map()
  const reset = () => { ask++; failed.clear(); Object.assign(s, { boxes: emptyBoxes(), focus: 0, stage: 'code', msg: '', done: '' }) }
  const show = bind => { reset(); s.bind = cleanBind(bind); s.msg = s.bind ? '' : CLAIM_TEXT.noAccount; s.open = true }
  const hide = () => { if (s.stage === 'joining') return; reset(); s.bind = null; s.open = false }
  const editable = () => s.stage === 'code' || s.stage === 'checking'

  async function pair() {
    const code = claimCodeOf(s.boxes)
    if (!code || !editable()) return
    if (!s.bind) { s.msg = CLAIM_TEXT.noAccount; return }
    const mine = ++ask
    s.stage = 'checking'; s.msg = ''
    try {
      const req = readPeek(await api.peek(code))
      if (mine !== ask) return
      if (!req.cloud) { s.msg = CLAIM_TEXT.host; failed.set(code, s.msg); s.stage = 'code'; return }
      s.stage = 'joining'
      const name = nameOf(s.bind.vendor)
      const r = await api.claim(code, name, s.bind)
      s.done = CLAIM_TEXT.done(r?.name || name, s.bind.account); s.stage = 'done'
      onDone(r)
    } catch (e) {
      if (mine !== ask) return
      s.msg = cloudErrorText(e); failed.set(code, s.msg); s.stage = 'code'
    }
  }

  function input(at, text) {
    if (!editable()) return
    const r = putChars(s.boxes, at, text)
    s.boxes = r.boxes; s.focus = r.focus
    if (!r.changed) return
    const code = claimCodeOf(s.boxes)
    if (failed.has(code)) { ask++; s.stage = 'code'; s.msg = failed.get(code); return }
    if (code) pair()
    else { ask++; s.stage = 'code'; if (s.bind) s.msg = '' }
  }

  function back(at) {
    if (!editable()) return
    const r = backKey(s.boxes, at)
    ask++
    s.boxes = r.boxes; s.focus = r.focus; s.stage = 'code'; if (s.bind) s.msg = ''
  }

  return { state: s, show, hide, input, back, pair }
}
