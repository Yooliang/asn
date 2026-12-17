// 終端畫面的字寬對齊（#903）：xterm 預設用 Unicode 6 的字寬表，emoji（例如 ✅ 🙂）算 1 格，
// 但 WezTerm 回報的游標欄（cursor_x）是把它們算 2 格；一行裡有幾個 emoji，游標就往左偏幾格。
// 這裡自己註冊一份字寬表（全形、中日韓、emoji 佔 2 格，組合字、零寬字元佔 0 格），不加任何套件。

/** 東亞全形、寬字元的區段（含頭尾） */
const WIDE_RANGES = [
  [0x1100, 0x115f], [0x2e80, 0x303e], [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xa000, 0xa4cf],
  [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe10, 0xfe19], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6],
  [0x20000, 0x3fffd],
]
const ZERO = /^[\p{Mn}\p{Me}\p{Cf}]$/u
// emoji 只看 Emoji_Presentation（預設就畫成彩色圖的那些）：🖥 🌡 🗨 這類預設是文字樣式的符號照 1 格（二審意見，不整段 1F300–1F64F 都算 2）
const EMOJI_WIDE = /^\p{Emoji_Presentation}$/u

/** 一個碼位佔幾格：0、1 或 2 */
export function cellWidth(cp) {
  if (cp === 0 || cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0
  if (cp < 0x300) return 1
  const ch = String.fromCodePoint(cp)
  if (ZERO.test(ch)) return 0
  if (EMOJI_WIDE.test(ch)) return 2
  for (const [a, b] of WIDE_RANGES) if (cp >= a && cp <= b) return 2
  return 1
}

const widthOf = props => (props >> 1) & 3
export const stringWidth = s => {
  let total = 0
  let preceding = 0
  for (const c of String(s)) {
    const props = wezTermWidthProvider.charProperties(c.codePointAt(0), preceding)
    total += widthOf(props) - (props & 1 ? widthOf(preceding) : 0)
    preceding = props
  }
  return total
}

const KIND_ZWJ = 1
const KIND_RI_ODD = 2
const KIND_EMOJI = 3
const isSkinTone = cp => cp >= 0x1f3fb && cp <= 0x1f3ff
const isRegional = cp => cp >= 0x1f1e6 && cp <= 0x1f1ff
const isEmojiGraphic = cp => (cp >= 0x2190 && cp <= 0x2bff) || (cp >= 0x1f000 && cp <= 0x1faff)
export const wezTermWidthProvider = {
  version: 'asn-wide',
  wcwidth: cp => cellWidth(cp),
  charProperties(cp, preceding) {
    let width = cellWidth(cp)
    const prevWidth = widthOf(preceding)
    const prevKind = preceding >> 3
    let join = width === 0 && preceding !== 0
    if (prevWidth && ((prevKind === KIND_ZWJ && isEmojiGraphic(cp)) || isSkinTone(cp) || (isRegional(cp) && prevKind === KIND_RI_ODD))) join = true
    if (join) {
      if (!prevWidth) join = false
      else width = (isSkinTone(cp) || cp === 0xfe0f) && prevKind === KIND_EMOJI ? Math.max(prevWidth, 2) : prevWidth
    }
    let kind = 0
    if (cp === 0x200d && prevKind === KIND_EMOJI) kind = KIND_ZWJ
    else if (isRegional(cp) && !(join && prevKind === KIND_RI_ODD)) kind = KIND_RI_ODD
    else if (isSkinTone(cp) || (join && cellWidth(cp) === 0)) kind = prevKind === KIND_EMOJI ? KIND_EMOJI : 0
    else if (isEmojiGraphic(cp)) kind = KIND_EMOJI
    return (kind << 3) | ((width & 3) << 1) | (join ? 1 : 0)
  },
}

/** 把字寬表裝到 xterm 上並啟用。xterm 沒有這個介面（舊版或測試用的假終端）就不動，回 false */
export function installWideChars(term) {
  const u = term?.unicode
  if (!u || typeof u.register !== 'function') return false
  try {
    u.register(wezTermWidthProvider)
    u.activeVersion = wezTermWidthProvider.version
    return true
  } catch (e) {
    console.info('[ASN] 終端字寬表裝不上', String(e?.message ?? e))
    return false
  }
}
