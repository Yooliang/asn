// 純函式：組 argv、解析設定、判斷 bash 命令與本人簽章。不 import pi，方便 node --test。
// 與 plugins/claude-mod/hooks/lib.ts 邏輯一致（第一期複製，不抽共用核心；見 README）。

import path from 'node:path'

// 本人簽章（ASN#118）：擴充寄出的信一律是成員身分，argv／環境／命令都不得出現這些字樣。
const PERSON_RE = /as[_-]?person|x-asn-user|asn[_-]user|--person\b|person-sign|user[_-]?token/i

export function mentionsPersonSignature(text) {
  return PERSON_RE.test(String(text ?? ''))
}

export function resolveConfig(env = {}, fileConfig = {}, platform = process.platform, noted = '', exists = () => true) {
  const pick = (a, b) => (a && String(a).trim()) || (b && String(b).trim()) || ''
  let asnCliPath = pick(env.ASN_CLI_PATH, fileConfig.asnCliPath)
  if (!asnCliPath) {
    const usual = platform === 'win32' && env.LOCALAPPDATA ? path.win32.join(env.LOCALAPPDATA, 'ASN', 'asn-cli.exe') : ''
    asnCliPath = usual && (!noted || exists(usual)) ? usual : pick(noted)
  }
  return { asnCliPath }
}

export const MAX_FILES = 4
const SENT_LACKS_FILE = 5
const OLD_MARK = '不認得的參數 '
export const WHO_OLD_TEXT = '這台的 asn-cli 太舊，查人時還不能順便開房間，這次沒有查。先不帶 open_room 再查一次，寄信用 to；更新 ASN 之後就能用'
export const PAIR_OLD_TEXT = '這台的 asn-cli 太舊，還不能用一對一房間編號寄，這封沒有寄出。先改用 to 寄（reply_to 要給信件編號，不能給房間序號）；更新 ASN 之後就能用房間編號'
export const sendFiles = i => (Array.isArray(i?.files) ? i.files : []).map(f => String(f ?? '').trim()).filter(Boolean)

const NO_CLI = '尚未設定 asn-cli 路徑，也找不到 ASN 的 asn-cli。先把這台的 ASN 打開，還是不行就設環境變數 ASN_CLI_PATH'

export function buildStatusArgv(i, c) {
  if (typeof i.text !== 'string') return { error: 'text 必填（空字串＝清掉狀態）' }
  const cli = (c.asnCliPath ?? '').trim()
  if (!cli) return { error: NO_CLI }
  const text = i.text.replace(/\s+/g, ' ').trim()
  if (text.startsWith('--')) return { error: '狀態不能用 -- 開頭' }
  return { argv: [cli, 'status', text || '--clear'] }
}

export function buildNoteArgv(i, c) {
  if (i.text !== undefined && typeof i.text !== 'string') return { error: 'text 要是文字（空字串＝清掉，不給＝只看）' }
  const cli = (c.asnCliPath ?? '').trim()
  if (!cli) return { error: NO_CLI }
  if (i.text === undefined) return { argv: [cli, 'note', 'show'] }
  const text = i.text.trim()
  return { argv: text ? [cli, 'note', 'set', text] : [cli, 'note', 'clear'] }
}

export const WHO_DESCRIPTION = '查夥伴在不在線、在哪台電腦、夥伴編號（p_ 開頭，只用來認人，不能填進 to 或 room），和你跟他的一對一房間編號（dm- 開頭，開過才有）。寄信前先查：asn_send 的 room 照抄房間編號；那一列還沒有，就再查一次、open_room 填 true 開好。真的開不了，才把第一欄（節點/視窗名）填進 to。'
export const WHO_NAME_HINT = '名字、位址或電腦名稱的一段，或整個夥伴編號，不分大小寫，選填；不給就列出全部'
export const WHO_OPEN_HINT = '準備寄信給他、那一列還沒有房間編號時填 true，順便開好，編號接在那一列最後；只是查人不用填'
const OPEN_ROOM = '--open-room'

export function buildWhoArgv(i, c) {
  if (i.name !== undefined && typeof i.name !== 'string') return { error: 'name 要給文字，不給就列出全部' }
  if (i.open_room !== undefined && typeof i.open_room !== 'boolean') return { error: 'open_room 要填 true 或 false' }
  const cli = (c.asnCliPath ?? '').trim()
  if (!cli) return { error: NO_CLI }
  const name = (i.name ?? '').replace(/\s+/g, ' ').trim()
  if (name.startsWith('-')) return { error: 'name 不能用 - 開頭' }
  return { argv: [cli, 'who', ...(name ? [name] : []), ...(i.open_room ? [OPEN_ROOM] : [])] }
}

const PAIR_ROOM = /^dm-[0-9a-f]{20}$/

export function buildSendArgv(i, c) {
  const to = (i.to ?? '').trim()
  const room = (i.room ?? '').trim()
  const files = sendFiles(i)
  const body = String(i.body ?? '').trim() ? String(i.body) : ''
  if (!body && !files.length) return { error: 'body 必填（只傳檔案時可以不給，改給 files）' }
  if (files.length > MAX_FILES) return { error: `一次最多傳 ${MAX_FILES} 個檔案（給了 ${files.length} 個）` }
  if (!!to === !!room) return { error: 'to 與 room 要二選一' }
  const one = !!to || PAIR_ROOM.test(room)
  if (one && typeof i.expects_reply !== 'boolean') return { error: 'expects_reply 必填（true＝等回信、false＝只是告知）' }
  const cli = (c.asnCliPath ?? '').trim()
  if (!cli) return { error: NO_CLI }

  const argv = [cli, 'send']
  if (to) argv.push('--to', to)
  else argv.push(one ? '--pair' : '--room', room)
  if (body) argv.push('--body', body)
  if (one) argv.push(i.expects_reply ? '--reply' : '--no-reply')
  if (i.reply_to && String(i.reply_to).trim()) argv.push('--reply-to', String(i.reply_to).trim())
  const nonBody = argv.filter((_, idx) => argv[idx - 1] !== '--body')
  if (mentionsPersonSignature(nonBody.join('\n'))) {
    return { error: '拒絕：寄信參數不得含本人簽章相關字樣（x-asn-user 之類），只能以成員身分寄信' }
  }
  for (const f of files) argv.push('--file', f)
  return { argv }
}

const SEND_CMD_RE = /send\.mjs|asn-cli(\.exe)?["']?\s+send\b|(^|[\s;&|"'])asn\s+send\b/i

/** 回傳拒絕理由；放行回 undefined。提醒用的守門，不是安全邊界。 */
export function guardBash(command) {
  command = String(command ?? '')
  if (!SEND_CMD_RE.test(command)) return undefined
  if (mentionsPersonSignature(command)) return '寄信命令不得帶本人簽章相關參數或環境變數，請改用 asn_send 工具'
  const hasTo = /(^|\s)--to(\s|=)/.test(command)
  const hasFlag = /(?<![\w-])--(no-)?reply(?![\w-])/.test(command)
  if (hasTo && !hasFlag) return '請加 --reply 或 --no-reply，或改用 asn_send 工具'
  return undefined
}

export function guardAsnSendInput(input) {
  const { body: _body, files: _files, ...rest } = input ?? {}
  if (mentionsPersonSignature(JSON.stringify(rest))) return '拒絕：asn_send 參數不得含本人簽章相關字樣，只能以成員身分寄信'
  return undefined
}

export function runSend(argv, exec, { timeoutMs = argv.includes('--file') ? 300000 : 120000, signal } = {}) {
  return new Promise((resolve) => {
    const [file, ...args] = argv
    exec(file, args, { timeout: timeoutMs, windowsHide: true, signal, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      const out = String(stdout ?? '').trim()
      const errText = String(stderr ?? '').trim()
      if (err?.code === SENT_LACKS_FILE) resolve({ ok: true, text: [out, errText].filter(Boolean).join('\n') })
      else if (err && (errText + out).includes(`${OLD_MARK}--pair`)) resolve({ ok: false, text: `asn_send 失敗：${PAIR_OLD_TEXT}` })
      else if (err && (errText + out).includes(OLD_MARK + OPEN_ROOM)) resolve({ ok: false, text: `asn_who 失敗：${WHO_OLD_TEXT}` })
      else if (err) {
        const code = err.code ?? 'error'
        resolve({ ok: false, text: `asn_send 失敗（${code}）：${errText || out || err.message}` })
      } else resolve({ ok: true, text: out || 'sent' })
    })
  })
}
