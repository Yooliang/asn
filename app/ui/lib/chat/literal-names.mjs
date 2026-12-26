const REST = String.raw`(?:\*\*|~~)?(?:\\(?:\*\*|~~)|(?!https?:\/\/|\[[^\]\n]{0,200}\]\(https?:|\*\*|~~)[^\s\x60|<>"，。；：、！？」』）]|(?: [\w().&+-]{1,40}){1,4}(?=\\[^*_]))*`
const starting = (head, notAfter) => ({ notAfter, re: new RegExp(head + REST, 'uy') })
const DRIVE = starting(String.raw`[A-Za-z]:\\(?!\\|\*(?![.*\\]))`, /[A-Za-z0-9_\\]$/)
const SHARE = starting(String.raw`\\\\[^\\\s*]+\\(?!\\)`, /[\p{L}\p{N}_\\:.)\]%~]$/u)
const ROOTED = starting(String.raw`(?:%\w{1,40}%|\$env:\w{1,40}|\$HOME|~|\.{1,2})\\(?!\\)`, /[\p{L}\p{N}_\\.~%$]$/u)
const DOT_FOLDER = { after: /[A-Za-z_]$/, re: /\\\.(?=[A-Za-z])/y }
const WORD = /[\p{L}\p{N}_]$/u
const DUNDER_IN_PATH = { after: /[./\\]$/, re: /__[a-z][a-z0-9]*(?:_[a-z0-9]+)*__(?![\p{L}\p{N}_])/uy }
const DUNDER = { notAfter: WORD, re: /__(?:[a-z][a-z0-9]*(?:_[a-z0-9]+)*__(?=[/\\(]|\.\w)|(?:init|main|name|file|dict|all|class|str|repr|call|new|del|doc|version|pycache|tests|mocks|snapshots|fixtures|dirname|filename|proto|typename)__)(?![\p{L}\p{N}_])/uy }

function kindsAt(s, i) {
  const c = s[i], next = s[i + 1]
  if (c === '_') return next === '_' ? [DUNDER_IN_PATH, DUNDER] : []
  if (c === '\\') return next === '\\' ? [SHARE] : [DOT_FOLDER]
  if (c === '~') return next === '\\' ? [ROOTED] : []
  if (c === '.') return next === '\\' || (next === '.' && s[i + 2] === '\\') ? [ROOTED] : []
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
