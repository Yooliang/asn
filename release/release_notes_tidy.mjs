import { LIMITS } from './site_record_check.mjs'

const SQUEEZE_ORDER = ['改善', '修正', '新增']
const INTERNAL = [
  /`[^`]*`/,
  /\.(?:mjs|js|ts|rs|json|html|css|yml|toml)\b/i,
  /\b[a-z][a-z0-9]*_[a-z0-9_]+\b/,
  /\b[a-z]+[A-Z][A-Za-z0-9]*\b/,
  /守門|基準|還原驗證|冒煙|訊息表|宿主|子代理|worktree|ratchet|migration|golden|註釋|重構|唯一出口|共用函式|共用元件|拆掉|搬進|搬到|bindBanner|notify/i,
  /契約|矩陣|純函式|純邏輯|地基|測試向量|常駐層|實測用具|探測工具|量測|字串表|（機器）|接線|\b(?:Rust|JS|HTML5|whoami)\b/,
  /\d\s*[／/]\s*\d+\s*[：:]/,
]

export const dropTicketPrefix = text => String(text)
  .replace(/^[#＃]\d+\s*[：:]?\s*/, '')
  .replace(/第[一二三四五六七八九十\d]+片(?=[：:])/, '')
  .replace(/^[：:]\s*/, '')
  .trim()

export const hasInternalTerm = text => INTERNAL.some(re => re.test(String(text)))

const kindOf = line => line.slice(0, 2)

export function splitInternal(notes) {
  const keep = []
  const internal = []
  for (const n of notes) (hasInternalTerm(n.line) ? internal : keep).push(n)
  return { keep, internal }
}

export function capNotes(notes, max = LIMITS.itemsMax) {
  if (notes.length <= max) return notes
  let out = notes.slice()
  for (const kind of SQUEEZE_ORDER) {
    const need = out.length - max + 1
    if (need <= 1) break
    const same = out.filter(n => kindOf(n.line) === kind)
    if (same.length < 2) continue
    const merged = same.slice(-Math.min(need, same.length))
    const drop = new Set(merged)
    const last = out.lastIndexOf(merged[merged.length - 1])
    const line = `${kind}：其他 ${merged.length} 項調整`
    const numbers = merged.flatMap(n => n.numbers)
    out = out.filter(n => !drop.has(n))
    out.splice(Math.min(last - merged.length + 1, out.length), 0, { line, numbers })
  }
  return out
}
