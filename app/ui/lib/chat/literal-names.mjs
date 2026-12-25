const DRIVE = String.raw`(?<![A-Za-z0-9_\\])[A-Za-z]:\\(?!\\|\*(?!\.))`
const SHARE = String.raw`(?<![\p{L}\p{N}_\\:.)\]%~])\\\\[^\\\s*]+\\(?!\\)`
const ROOTED = String.raw`(?<![\p{L}\p{N}_\\.~%$])(?:%\w{1,40}%|\$env:\w{1,40}|\$HOME|~|\.{1,2})\\(?!\\)`
const REST = String.raw`(?:(?!https?:\/\/|\[[^\]\n]{0,200}\]\(https?:)(?!(?<!\\)(?:\*\*|~~))[^\s\x60|<>"，。；：、！？」』）]|(?: [\w().&+-]{1,40}){1,4}(?=\\[^*_]))*`
const PATH = new RegExp(`(?:${DRIVE}|${SHARE}|${ROOTED})${REST}`, 'uy')
const DOT_FOLDER = /(?<=[A-Za-z_])\\\.(?=[A-Za-z])/y
const DUNDER = /(?<![\p{L}\p{N}_])__(?:(?<=[./\\]__)[a-z][a-z0-9]*(?:_[a-z0-9]+)*__|[a-z][a-z0-9]*(?:_[a-z0-9]+)*__(?=[/\\(]|\.\w)|(?:init|main|name|file|dict|all|class|str|repr|call|new|del|doc|version|pycache|tests|mocks|snapshots|fixtures|dirname|filename|proto|typename)__)(?![\p{L}\p{N}_])/uy

function kindAt(s, i) {
  const c = s[i], next = s[i + 1]
  if (c === '_') return next === '_' ? DUNDER : null
  if (c === '\\') return next === '\\' ? PATH : DOT_FOLDER
  if (c === '~') return next === '\\' ? PATH : null
  if (c === '.') return next === '\\' || (next === '.' && s[i + 2] === '\\') ? PATH : null
  return c === '%' || c === '$' || (next === ':' && s[i + 2] === '\\') ? PATH : null
}

export function literalAt(s, i) {
  const re = kindAt(s, i)
  if (!re) return ''
  re.lastIndex = i
  return re.exec(s)?.[0] ?? ''
}
