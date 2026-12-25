const STAY = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '}', 'time', 'fi', 'done', 'esac'])
const BREAK = new Set(['\n', ';', '&', '|', '(', ')'])
const TAKES_VALUE = { env: new Set(['-u', '-C', '-S']), sudo: new Set(['-u', '-g']), 'xvfb-run': new Set(['-s', '-n', '-e', '-f', '-p', '-w']), timeout: new Set(['-k', '-s']) }
const SKIP_WORDS = { timeout: 1 }
const AFTER_DASHES = new Set(['dbus-run-session', 'bash'])
const SHELLS = new Set(['sh', 'bash'])
const ASSIGN = /^[A-Za-z_]\w*(\[[^\]]*\])?\+?=/

export function shellCommands(source) {
  const src = String(source).replace(/\r\n/g, '\n').replace(/\\\n/g, ' ')
  const used = new Set()
  const defined = new Set()
  let i = 0

  const skipArithmetic = () => {
    let depth = 2
    while (i < src.length && depth > 0) {
      if (src[i] === '(') depth++
      else if (src[i] === ')') depth--
      i++
    }
  }

  const expansion = () => {
    if (src.startsWith('$((', i)) { i += 3; skipArithmetic(); return '0' }
    if (src.startsWith('$(', i)) { i += 2; commands(')'); return '$()' }
    if (src.startsWith('${', i)) {
      let depth = 1
      i += 2
      while (i < src.length && depth > 0) {
        if (src.startsWith('$(', i)) { expansion(); continue }
        if (src[i] === '{') depth++
        else if (src[i] === '}') depth--
        i++
      }
      return '${}'
    }
    i++
    return '$'
  }

  const word = () => {
    let text = ''
    while (i < src.length) {
      const c = src[i]
      if (c === "'") {
        const end = src.indexOf("'", i + 1)
        text += src.slice(i + 1, end < 0 ? src.length : end)
        i = end < 0 ? src.length : end + 1
      } else if (c === '"') {
        i++
        while (i < src.length && src[i] !== '"') {
          if (src[i] === '\\') { text += src[i + 1] ?? ''; i += 2 } else if (src[i] === '$') text += expansion()
          else text += src[i++]
        }
        i++
      } else if (c === '\\') { text += src[i + 1] ?? ''; i += 2 } else if (c === '$') text += expansion()
      else if (/\s/.test(c) || BREAK.has(c) || c === '<' || c === '>') {
        if (c === '(' && ASSIGN.test(text) && text.endsWith('=')) { i++; commands(')', false); continue }
        break
      } else { text += c; i++ }
    }
    return text
  }

  const blanks = () => { while (src[i] === ' ' || src[i] === '\t') i++ }

  function commands(close, start = true) {
    let atStart = start
    let head = ''
    let skip = 0
    let inline = false
    const cases = []
    const heredocs = []
    const reset = () => { atStart = start; head = ''; skip = 0; inline = false }
    while (i < src.length) {
      blanks()
      const c = src[i]
      if (c === undefined) return
      if (cases.at(-1) === 'pattern') {
        while (/\s/.test(src[i] ?? '')) i++
        if (/^esac\b/.test(src.slice(i, i + 5))) { i += 4; cases.pop(); atStart = false; continue }
        while (i < src.length && src[i] !== ')') { if (src[i] === '"' || src[i] === "'") word(); else i++ }
        i++
        cases[cases.length - 1] = 'body'
        reset()
        continue
      }
      if (c === '#') { while (i < src.length && src[i] !== '\n') i++; continue }
      if (c === '\n') {
        i++
        for (const end of heredocs.splice(0)) {
          while (i < src.length) {
            const stop = src.indexOf('\n', i) < 0 ? src.length : src.indexOf('\n', i)
            const line = src.slice(i, stop).trim()
            i = stop + 1
            if (line === end) break
          }
        }
        reset()
        continue
      }
      if (src.startsWith(';;', i)) { i += 2; if (cases.length) cases[cases.length - 1] = 'pattern'; continue }
      if (src.startsWith('((', i) && atStart) { i += 2; skipArithmetic(); atStart = false; continue }
      if (c === ')' && close === ')') { i++; return }
      if (c === '(' || c === ')' || c === ';' || c === '&' || c === '|') {
        if (src.startsWith('&>', i)) { i += src[i + 2] === '>' ? 3 : 2; blanks(); word(); continue }
        i++
        if (c === '(') commands(')')
        reset()
        continue
      }
      if (c === '<' || c === '>') {
        if (src[i + 1] === '(') { i += 2; commands(')'); continue }
        const op = /^(<<<|<<-?|>>|[<>]&|>\||[<>])/.exec(src.slice(i, i + 3))[0]
        i += op.length
        blanks()
        const target = word()
        if (op === '<<' || op === '<<-') heredocs.push(target)
        continue
      }
      const quoted = c === '"' || c === "'"
      const text = word()
      if (src[i] === '(' && src[i + 1] === ')') { defined.add(text); i += 2; reset(); continue }
      if (/^\d+$/.test(text) && (src[i] === '<' || src[i] === '>')) continue
      if (atStart) {
        if (!quoted && STAY.has(text)) continue
        if (ASSIGN.test(text)) continue
        if (text === '[[') {
          while (i < src.length && !/^\s\]\]/.test(src.slice(i, i + 3))) { if (src[i] === '"' || src[i] === "'" || src[i] === '$') word(); else i++ }
          i += 3
          atStart = false
          continue
        }
        if (text === 'for' || text === 'select') {
          blanks()
          if (src.startsWith('((', i)) { i += 2; skipArithmetic() } else word()
          atStart = false
          continue
        }
        if (text === 'case') {
          blanks(); word()
          while (/\s/.test(src[i] ?? '')) i++
          word()
          cases.push('pattern')
          continue
        }
        atStart = false
        head = text
        inline = false
        if (text && !text.startsWith('$')) used.add(text)
        skip = SKIP_WORDS[head] ?? 0
        if (head in TAKES_VALUE) atStart = wrapped()
        continue
      }
      if (inline) {
        const inner = shellCommands(text)
        for (const n of inner.used) used.add(n)
        inline = false
      } else if (SHELLS.has(head) && /^-[a-z]*c$/.test(text)) inline = true
      else if (text === '--' && AFTER_DASHES.has(head)) atStart = start
    }

    function wrapped() {
      for (;;) {
        blanks()
        const mark = i
        if (src[i] === undefined || /[\n;&|()<>]/.test(src[i])) return false
        const text = word()
        if (text.startsWith('-')) { if (TAKES_VALUE[head].has(text)) { blanks(); word() } continue }
        if (ASSIGN.test(text)) continue
        if (skip > 0) { skip--; continue }
        i = mark
        return true
      }
    }
  }

  commands('')
  return { used: [...used].filter(n => !defined.has(n)).sort(), defined: [...defined].sort() }
}
