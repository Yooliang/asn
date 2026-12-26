const NOISE = /\[[^\]]*\]|\([^)]*\)|（[^）]*）|【[^】]*】|[♪♫♬]+/g
const W = '[\\p{L}\\p{N}_]'
const TALK = '[的了要是在有嗎呢吧沒不會怎麼什幾請幫把被跟說我你他她它這那哪誰都很就還也再先]|開會|開始|費用|多少|時間|今天|明天|昨天|現在|已經|可以|上午|中午|下午|早上|晚上|星期|禮拜|完成|報價|收到|電話'
const NAME = `(?:(?!${TALK})${W}){0,8}`
const HALLUCINATION_PART = new RegExp(
  '(字幕)?(由)?amara(org)?(社群|社區|社羣)?(提供)?(的)?(字幕)?' +
  `|(中文|中英|簡體|繁體)?字幕(製作|製作者|製作人|提供|翻譯|校對|志願者|志愿者|組|君|由|by)(人|者)?(by|由)?${NAME}` +
  `|(翻譯|校對|時間軸|後期|壓[制製]|潤色|聽譯)(製作|製作者|製作人|提供|志願者|組|君)(人|者)?(by|由)?${NAME}` +
  '|(請|歡迎|記得)?(大家)?(不吝)?(點贊|點讚|按讚|訂閱|轉發|打賞)(支持)?(我的|本|我們的)?(頻道|欄目|節目)?' +
  '|明鏡(與|和)點點欄目|點點欄目|優優獨播劇場|yoyotelevisionseriesexclusive' +
  '|(謝謝|感謝|多謝)(大家|各位|你|您)?(的)?(收看|觀看|觀賞|收聽|聆聽|觀看本期節目)' +
  '|(我們)?(下期|下集)(節目)?再見|本期(節目)?(就)?到這(裡|里)' +
  `|thanksforwatching|pleasesubscribe|subscribe|subtitlesby${W}{0,12}`,
  'gu',
)

const SAME = '区區制製译譯对對愿願组組时時间間轴軸后後压壓润潤听聽请請欢歡记記点點赞贊订訂阅閱转轉发發赏賞们們频頻栏欄节節与與优優独獨场場谢謝观觀这這体體简簡吗嗎没沒会會么麼几幾帮幫说說谁誰还還开開费費现現经經礼禮报報价價电電话話确確标標号號关關镜鏡剧劇见見'
const FOLD = new Map(Array.from({ length: SAME.length / 2 }, (_, i) => [SAME[i * 2], SAME[i * 2 + 1]]))

const isCjk = ch => { const c = ch.charCodeAt(0); return (c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf) || (c >= 0x3000 && c <= 0x303f) || (c >= 0xff00 && c <= 0xffef) }
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u

const core = s => [...s].filter(c => LETTER_OR_DIGIT.test(c)).map(c => FOLD.get(c) ?? c).join('').toLowerCase()
const whole = c => c.length > 0 && [...c].length <= 60 && c.replace(HALLUCINATION_PART, '') === ''

/**
 * 送給本機辨識（Rust 的 stt.rs prompt_for）的提示詞。Whisper 在靜音或極短的聲音上會把提示詞「念回來」，
 * 通話一開始的按鍵聲就曾因此寄出「請使用正確的標點符號。」。這份要和 stt.rs 的 prompt_for("zh") 一字不差（有測試對照）。
 */
export const STT_PROMPTS = ['以下是繁體中文的句子，請使用正確的標點符號。']
/** 提示詞的片段至少要這麼長（字數）才算念回來；太短的（例如「標點符號」）可能是真的話 */
export const PROMPT_FRAGMENT_MIN = 5
const PROMPT_CORES = STT_PROMPTS.map(core)

/** 動態加進提示詞的名字子句前綴；要和 stt.rs 的 NAME_HINT_PREFIX 一字不差（有測試對照）。完整子句：`相關人名：甲、乙、丙。` */
export const NAME_HINT_PREFIX = '相關人名：'
export const NAME_HINT_MAX_NAMES = 20       // 最多帶幾個名字
export const NAME_HINT_MAX_EACH = 16        // 單一名字最長（字數），超過的略過
export const NAME_HINT_MAX_TOTAL = 120      // 名字總長上限（字數）

/**
 * 整理要偏向的名字：先放通話對象，再放名單上的夥伴；去掉控制字元與括號引號、去頭尾空白、去重（不分大小寫）、
 * 空的與過長的略過；最多 NAME_HINT_MAX_NAMES 個、總長不超過 NAME_HINT_MAX_TOTAL。stt.rs 的 clean_names 規則相同。
 */
export function buildNameHints(target, roster = []) {
  const out = [], seen = new Set()
  let total = 0
  const nameOf = x => (typeof x === 'string' ? x : x?.nick)
  for (const x of [target, ...(Array.isArray(roster) ? roster : [])]) {
    const raw = nameOf(x)
    if (typeof raw !== 'string') continue
    const n = raw.replace(/[\p{Cc}"'「」『』()（）\[\]【】<>、，。]/gu, ' ').replace(/\s+/g, ' ').trim()
    const len = [...n].length
    if (!n || len > NAME_HINT_MAX_EACH || seen.has(n.toLowerCase())) continue
    if (out.length >= NAME_HINT_MAX_NAMES || total + len > NAME_HINT_MAX_TOTAL) continue
    seen.add(n.toLowerCase()); out.push(n); total += len
  }
  return out
}

/**
 * 辨識結果是不是提示詞本身、提示詞的一段，或提示詞重複好幾遍。
 * names＝這次動態加進提示詞的名字：名字子句的片段也算；但整段只由名字組成（單獨念一個夥伴名字）是正常說話，不算回音。
 */
export function isPromptEcho(raw, names = []) {
  if (!raw || !String(raw).trim()) return false
  const nameCores = (Array.isArray(names) ? names : []).map(core).filter(Boolean)
  const prompts = nameCores.length ? [...PROMPT_CORES, ...PROMPT_CORES.map(p => p + core(NAME_HINT_PREFIX) + nameCores.join(''))] : PROMPT_CORES
  const onlyNames = c => {
    if (!nameCores.length) return false
    let rest = c
    for (const n of [...nameCores].sort((a, b) => b.length - a.length)) rest = rest.split(n).join('')
    return rest === ''
  }
  const test = c => {
    if (!c) return false
    const a = [...c]
    if (a.length > 300) return false
    if (onlyNames(c)) return false
    // 整段能切成若干片段，每片都是提示詞的一段（至少 PROMPT_FRAGMENT_MIN 字）
    return prompts.some(p => {
      const ok = [true]
      for (let i = 1; i <= a.length; i++) {
        ok[i] = false
        for (let j = 0; j <= i - PROMPT_FRAGMENT_MIN && !ok[i]; j++) ok[i] = ok[j] && p.includes(a.slice(j, i).join(''))
      }
      return ok[a.length]
    })
  }
  const c = core(raw), clause = core(NAME_HINT_PREFIX), at = c.lastIndexOf(clause)
  const want = [...nameCores.join('')], heard = [...c.slice(at + clause.length)]
  const namesBack = want.length > 0 && at >= 0 && heard.length === want.length && heard.filter((ch, k) => ch === want[k]).length * 2 >= want.length
  return test(c) || (namesBack && (at === 0 || test(c.slice(0, at))))
}

export function isHallucination(raw, names = []) {
  if (!raw || !String(raw).trim()) return false
  return isPromptEcho(raw, names) || whole(core(raw))
}

/** 接在中文字後面的半形標點 , . ? ! : ; 換成全形（Whisper 的中文輸出常是半形） */
export function fullWidthPunctuation(s) {
  if (!s) return s
  const chars = [...s]
  const map = { ',': '，', '.': '。', '?': '？', '!': '！', ':': '：', ';': '；' }
  return chars.map((c, i) => (i > 0 && isCjk(chars[i - 1]) && map[c] ? map[c] : c)).join('')
}

/** 整理好的文字；沒有內容（含被當成幻覺丟掉）回空字串 */
export function normalize(raw, names = []) {
  if (!raw || !String(raw).trim()) return ''
  let s = String(raw).replace(NOISE, ' ').replace(/\s+/g, ' ').trim()
  if (isHallucination(raw, names)) return ''
  const chars = [...s]
  s = chars.filter((c, i) => !(c === ' ' && i > 0 && i < chars.length - 1 && isCjk(chars[i - 1]) && isCjk(chars[i + 1]))).join('')
  s = fullWidthPunctuation(s.trim())
  return LETTER_OR_DIGIT.test(s) ? s : ''
}

export const ENGLISH_BIAS_WORDS = ['issue', 'PR', 'commit', 'merge', 'Claude', 'ASN']

export const namesJsonOf = hints => {
  let names = []
  try { const v = hints(); if (Array.isArray(v)) names = v } catch { names = [] }
  const out = [], seen = new Set()
  for (const x of [...names, ...ENGLISH_BIAS_WORDS]) {
    if (typeof x !== 'string') continue
    const n = x.trim()
    if (!n || seen.has(n.toLowerCase())) continue
    if (out.length >= NAME_HINT_MAX_NAMES) break
    seen.add(n.toLowerCase()); out.push(n)
  }
  return JSON.stringify(out)
}
