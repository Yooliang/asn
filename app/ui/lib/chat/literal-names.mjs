const REST = String.raw`(?:\*\*|~~)?(?:\\(?:\*\*|~~)|(?!https?:\/\/|\[[^\]\n]{0,200}\]\(https?:|\*\*|~~)[^\s\x60|<>"，。；：、！？」』）]|(?: [\p{L}\p{N}_().&+-]{1,40}){1,4}(?=\\(?:[^*_]|\*[.*\\]|_[\w.-]*(?:\\|\.\w))))*`
const CJK = String.raw`\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}`
const notAfterWord = (extra, cjkOk) => new RegExp((cjkOk ? `(?![${CJK}])` : '') + String.raw`[\p{L}\p{N}_` + extra + ']$', 'u')
const starting = (head, notAfter) => ({ notAfter, re: new RegExp(head + REST, 'uy') })
const DRIVE = starting(String.raw`[A-Za-z]:\\(?!\\|\*(?![.*\\]))`, /[A-Za-z0-9_\\]$/)
const SHARE = starting(String.raw`\\\\[^\\\s*]+\\(?!\\)`, notAfterWord(String.raw`\\:.)\]%~`, true))
const ROOTED = starting(String.raw`(?:%\w{1,40}%|\$env:\w{1,40}|\$HOME|~)\\(?!\\)`, notAfterWord(String.raw`\\.~%$`, true))
const DOTTED = starting(String.raw`\.{1,2}\\(?!\\)`, notAfterWord(String.raw`\\.~%$`, false))
const DOT_FOLDER = { after: /[A-Za-z_]$/, re: /\\\.(?=[A-Za-z])/y }
const WORD = /[\p{L}\p{N}_]$/u
const DUNDER_IN_PATH = { after: /[./\\]$/, re: /__[a-z][a-z0-9]*(?:_[a-z0-9]+)*__(?![\p{L}\p{N}_])/uy }
const DUNDER = { notAfter: WORD, re: /__(?:[a-z][a-z0-9]*(?:_[a-z0-9]+)*__(?=[/\\(]|\.\w)|(?:init|main|name|file|dict|all|class|str|repr|call|new|del|doc|version|pycache|tests|mocks|snapshots|fixtures|dirname|filename|proto|typename)__)(?![\p{L}\p{N}_])/uy }

function kindsAt(s, i) {
  const c = s[i], next = s[i + 1]
  if (c === '_') return next === '_' ? [DUNDER_IN_PATH, DUNDER] : []
  if (c === '\\') return next === '\\' ? [SHARE] : [DOT_FOLDER]
  if (c === '~') return next === '\\' ? [ROOTED] : []
  if (c === '.') return next === '\\' || (next === '.' && s[i + 2] === '\\') ? [DOTTED] : []
  if (c === '%' || c === '$') return [ROOTED]
  return next === ':' && s[i + 2] === '\\' ? [DRIVE] : []
}

export function literalAt(s, i) {
  const kinds = kindsAt(s, i)
  if (!kinds.length) return ''
  const before = s.slice(Math.max(0, i - 2), i)
  for (const { re, after, notAfter } of kinds) {
    if ((after && !after.test(before)) || notAfter?.test(before)) continue
    re.lastIndex = i
    const m = re.exec(s)
    if (m) return m[0]
  }
  return ''
}
