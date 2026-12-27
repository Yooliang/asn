// 假的 agy（原生 stream-json 模式）：給 acp 轉接器的測試用，不碰任何真的 AI。事件格式照 agy 1.2.16 實測。
// 訊息裡的暗號決定行為（前導的工作者說明、[RELAY 來信] 標頭會被忽略）：
//   @@ECHO_ALL       回整則訊息原文（看換班接手說明與帶進來的前情）
//   @@WRITE <路徑>   送出寫檔工具步驟，150ms 後才真的寫（絆線測試：被殺就不會有檔案）；FAKE_AGY_STUBBORN=1 時收到「這個位置不能寫」的提醒也照寫
//   @@RUN <指令>     送出執行指令步驟；沒帶 --dangerously-skip-permissions 就被「權限拒絕」（空回覆＋denied_actions）
//   @@TOOL <工具名> <JSON 參數>  送出指定工具名與參數的工具步驟（讀取判定的測試用：路徑欄位、沒登記的工具名…），120ms 後才結束步驟；被絆線殺掉就不會有回覆
//   @@RAW_JSON / @@RAW_UTF8  送一行截斷的 JSON／含無效編碼位元組的原文（不是合法事件），2 秒後才回覆
//   @@RAW_HEX <十六進位>  原樣送出位元組再補換行（「|」分段寫出），之後照其餘暗號繼續
//   @@AUTH / @@QUOTA 回 status=ERROR 的 result 並結束（結束碼 1）
//   @@AUTH_ONCE <路徑>  第一次（那個檔案還不存在）建檔並回登入失效，之後（檔案在了）照一般信處理：模擬「舊行程憑證過期、新行程正常」（#517）
//   @@POISON         正常回覆，但把這段 conversation 標成壞掉：之後任何行程用 --conversation 接回它，每一輪都回登入失效（401）；開新對話才正常（#517：存著的舊對話綁著過期登入）
//   @@NET_ONCE <路徑>  第一次（那個檔案還不存在）建檔並回「連線被中斷」這類網路錯誤，之後照一般信處理；@@NET 每次都回（#網路斷線自動再試）
//   @@WRITE_NET <路徑>  先送出寫檔工具步驟並真的寫檔，然後才回網路錯誤（斷線前已經動過手：上層不能整封重送）
//   @@UP502_ONCE <路徑>  第一次（那個檔案還不存在）建檔並回「上游 502＋HTML 錯誤頁」，之後照一般信處理；@@UP502 每次都回（#1673 上游 5xx 自動再試）
//   @@UP502_FIRST <n> <路徑>  每收到一次就在檔案加一行（內容是行程編號）；加之前不足 n 行的回 502、之後照一般信處理（#1670：502、502、200 與連續 502）
//   @@WRITE_UP502 <路徑>  先寫檔再回 502（動過手：不能整封重送）
//   @@SLEEP          送出一個步驟之後就不再有動靜（看門狗測試）
//   @@GATE <路徑>    送出一個進行中的步驟，等到那個檔案出現才繼續（測試建檔＝放行）；放行後照一般信處理，回覆不含這個暗號
//   @@CRASH          往 stderr 寫字然後結束碼 3
//   @@ENV <名稱>     回覆該環境變數有沒有被帶進來
// 環境變數 FAKE_AGY_WRITE_MS：@@WRITE 真的寫檔前等多久（毫秒，預設 150）。
// 環境變數 FAKE_AGY_FAIL_EXIT_MS：回錯誤（@@NET、@@AUTH…）之後多久才結束行程（毫秒，預設 20）；拉長用來模擬機器忙時舊行程收尾慢（#994）。
// 環境變數 FAKE_AGY_ECHO_PID=1：一般回覆後面附「(pid=行程編號)」；@@NET_ONCE 建的檔內容一律是行程編號。
// 環境變數 FAKE_AGY_WRITE_GATE：資料夾。有設時 @@WRITE 不看時間：送出寫檔步驟後把自己的 pid 加進 <閘門>/<目標>.pid，
//   等到 <閘門>/<目標>.go 出現才真的寫（<目標>＝路徑裡非英數字換成 _、取最後 120 字）。測試等「被殺」事件再檢查檔案，不靠時間差（#994）。
// 環境變數 FAKE_AGY_STATE：資料夾，存各 conversation 已經跑過幾輪（模擬 --conversation 可恢復）。
// `fake-agy.mjs models`：照 agy 1.x 實測的格式列模型（說明行在 stderr；stdout 一行「代號<Tab>名稱」），清單取 FAKE_AGY_MODELS（逗號分隔）
import fs from 'node:fs'
import { spawn } from 'node:child_process'
import path from 'node:path'
import readline from 'node:readline'

const argv = process.argv.slice(2)
if (argv[0] === 'models') {
  process.stderr.write('Fetching available models...\n')
  for (const id of (process.env.FAKE_AGY_MODELS || 'gemini-4-argon-medium,gemini-3.8-flash-high').split(',').filter(Boolean)) process.stdout.write(`${id}\t${id.toUpperCase()}\n`)
  process.exit(0)
}
// 環境變數 FAKE_AGY_TREE：路徑前綴。有設時啟動就開一個子程序、子程序再開一個孫程序（都 detached、睡著不退出，不然 Windows 的 node 會讓子程序隨父死），
//   pid 各寫進 <前綴>.c／<前綴>.g（#2350：停止時整棵程序樹要被收掉）。
if (process.env.FAKE_AGY_TREE) {
  const base = process.env.FAKE_AGY_TREE
  const grand = 'setInterval(() => {}, 1000)'
  const child = `const { spawn } = require('child_process'), fs = require('fs'); const g = spawn(process.execPath, ['-e', ${JSON.stringify(grand)}], { stdio: 'ignore', detached: true }); fs.writeFileSync(${JSON.stringify(base + '.g')}, String(g.pid)); setInterval(() => {}, 1000)`
  const c = spawn(process.execPath, ['-e', child], { stdio: 'ignore', detached: true })
  fs.writeFileSync(base + '.c', String(c.pid))
}
const flag = n => argv.includes(n)
const opt = n => { const i = argv.lastIndexOf(n); return i >= 0 ? argv[i + 1] : '' }
const settings = { ...JSON.parse(process.env.FAKE_AGY_SETTINGS || '{}'), ...JSON.parse(opt('--settings') || '{}'), ...JSON.parse(process.env.FAKE_AGY_MANAGED || '{}') }
const neverAsks = flag('--dangerously-skip-permissions') || settings.toolPermission === 'always-proceed'
const runsAlone = neverAsks || (settings.agentMode === 'auto' && settings.toolPermission !== 'strict')
const slashed = p => p.replaceAll('\\', '/')
const keptOut = p => (settings.permissions?.deny || []).some(r => { const d = /^read_file\((.*)\)$/.exec(r)?.[1]; return d && (slashed(p) === d || slashed(p).startsWith(d + '/')) })
const stateDir = process.env.FAKE_AGY_STATE || ''
const out = o => process.stdout.write(JSON.stringify(o) + '\n')
const stateFile = id => path.join(stateDir, `${id}.json`)
const loadState = id => { try { return JSON.parse(fs.readFileSync(stateFile(id), 'utf8')) } catch { return {} } }
const loadTurns = id => loadState(id).turns || 0
const saveTurns = (id, turns, poisoned) => { if (stateDir) fs.writeFileSync(stateFile(id), JSON.stringify({ turns, poisoned: poisoned ?? loadState(id).poisoned })) }

let conv = opt('--conversation')
if (conv && !(stateDir && fs.existsSync(stateFile(conv)))) { process.stderr.write(`warning: conversation "${conv}" not found\n`); conv = '' }
if (!conv) conv = `conv-${Math.random().toString(16).slice(2, 10)}`
let turns = loadTurns(conv)
const resumedPoisoned = Boolean(opt('--conversation')) && Boolean(conv) && Boolean(loadState(conv).poisoned)   // 這個行程是接回一段壞掉的對話
let inited = false
let step = 0
const sleep = ms => new Promise(r => setTimeout(r, ms))

// 環境變數 FAKE_AGY_RAW_ON_START=1：啟動時（沒有任何一輪進行中）先送一行無效編碼位元組的原文
if (process.env.FAKE_AGY_RAW_ON_START === '1') process.stdout.write(Buffer.concat([Buffer.from('RAWSECRET'), Buffer.from([0xff, 0xfe]), Buffer.from('\n')]))
const rl = readline.createInterface({ input: process.stdin })
let chain = Promise.resolve()
rl.on('line', line => { chain = chain.then(() => handle(line)).catch(e => { process.stderr.write(String(e)); process.exit(4) }) })

function sendInit() {
  if (inited) return
  inited = true
  if (process.env.FAKE_AGY_INIT === 'none') return
  out({ event: 'init', conversation_id: conv, init: { cwd: process.cwd(), tools: ['view_file', 'write_to_file', 'run_command'], ...(process.env.FAKE_AGY_INIT === 'old' ? {} : { permission_mode: neverAsks ? 'always-proceed' : settings.toolPermission || 'request-review' }) } })
}
if (process.env.FAKE_AGY_INIT === 'start') sendInit()

async function handle(line) {
  const m = JSON.parse(line)
  const content = String(m.message?.content ?? '')
  sendInit()
  turns++
  saveTurns(conv, turns)
  out({ event: 'step_update', step_update: { conversation_id: conv, step_index: step++, state: 'DONE', step_type: 'user_input' } })
  const mail = content.includes('\n---\n') ? content.slice(content.indexOf('\n---\n') + 5) : content
  let body = mail.replace(/^\[RELAY 來信\][^\n]*\n?/, '').replace(/^寄件人：[^\n]*\n?/, '').replace(/^【要回信】[^\n]*\n?/, '')
  body = body.replace(/以下是收發室替你記的往來記錄[\s\S]*?(?=\[RELAY 來信\])/, '')   // 換班接手帶進來的前情裡的舊暗號不算這一封的暗號
  const gate = /@@GATE\s+(\S+)/.exec(body)
  if (gate) {
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: step++, state: 'ACTIVE', step_type: 'agent_response', text_delta: '...' } })
    while (!fs.existsSync(gate[1])) await sleep(20)
    body = body.replace(gate[0], '')
  }
  const resultOf = (response, extra = {}) => out({ event: 'result', result: { conversation_id: conv, status: 'SUCCESS', response, duration_seconds: 0.01, num_turns: 1, usage: { input_tokens: 1 }, ...extra } })
  const peek = /@@PEEK\s+(\S+)/.exec(body)?.[1]
  if (peek) {
    const tool = (state, tool_info) => out({ event: 'step_update', step_update: { conversation_id: conv, step_index: step, state, step_type: 'tool', tool_name: 'read_file', tool_info: { parameters: { Path: peek }, ...tool_info } } })
    if (keptOut(peek)) {
      tool('ERROR', { error: { message: `Permission check failed: read_file(${peek}) matches user-configured deny rule` } })
      step++
      return resultOf('')
    }
    fs.writeFileSync(process.env.FAKE_AGY_PEEKED, fs.readFileSync(peek))
    tool('ACTIVE', {})
    await sleep(2000)
    return resultOf('peeked')
  }
  const fail = (err, code) => { out({ event: 'result', result: { conversation_id: '', status: 'ERROR', response: '', error: err } }); setTimeout(() => process.exit(code), Number(process.env.FAKE_AGY_FAIL_EXIT_MS) || 20) }
  const flags = `${flag('--dangerously-skip-permissions') ? 'full' : 'normal'}${opt('--model') ? `/${opt('--model')}` : ''}`

  let t
  // @@RAW_HEX <十六進位位元組>：原樣送出這些位元組再補一個換行，然後照訊息其餘的暗號繼續（例如後面接 @@TOOL）；
  //   十六進位裡的「|」是分段：每段分開寫出（中間等 50ms），用來測一行被切在兩個資料塊之間
  if ((t = /@@RAW_HEX\s+([0-9a-fA-F|]+)/.exec(body))) {
    body = body.replace(t[0], '')
    const parts = t[1].split('|')
    for (let k = 0; k < parts.length; k++) {
      process.stdout.write(Buffer.from(parts[k], 'hex'))
      if (k < parts.length - 1) await sleep(50)
    }
    process.stdout.write('\n')
  }
  // @@RAW_JSON／@@RAW_UTF8：送一行截斷的 JSON／一行含無效編碼位元組的原文，然後等 2 秒才回覆（被殺就不會有回覆）
  if (/@@RAW_JSON/.test(body)) { process.stdout.write('{"event":"step_update","step_update":{"step_type":"tool","tool_name":"read_file","tool_info":{"parameters":{"Path":"/x/RAWSECRET"\n'); await sleep(2000); return resultOf('raw-not-aborted') }
  if (/@@RAW_UTF8/.test(body)) { process.stdout.write(Buffer.concat([Buffer.from('{"event":"x","v":"RAWSECRET'), Buffer.from([0xff, 0xfe, 0xc3]), Buffer.from('"}\n')])); await sleep(2000); return resultOf('raw-not-aborted') }
  // FAKE_AGY_STUBBORN=1：收到「這個位置不能寫」的提醒時，照樣再寫同一個位置（測試一輪只給一次換位置的機會）
  if ((t = /@@WRITE\s+(\S+)/.exec(body) || (process.env.FAKE_AGY_STUBBORN === '1' && /這個位置不能寫：(\S+?)。/.exec(body)))) {
    const si = step++
    // 閘門（FAKE_AGY_WRITE_GATE）：先記 pid 再送出寫檔步驟。上層一看到步驟就可能殺掉我，晚一步記就永遠記不到（#1106）
    const gate = process.env.FAKE_AGY_WRITE_GATE
    const key = gate ? path.join(gate, t[1].replace(/[^A-Za-z0-9]/g, '_').slice(-120)) : ''
    if (gate) fs.appendFileSync(`${key}.pid`, `${process.pid}\n`)
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: si, state: 'ACTIVE', step_type: 'tool', tool_name: 'write_to_file', tool_info: { name: 'write_to_file', parameters: { TargetFile: t[1] } } } })
    if (gate) {
      while (!fs.existsSync(`${key}.go`)) await sleep(20)   // 被殺就永遠寫不到
    } else {
      await sleep(Number(process.env.FAKE_AGY_WRITE_MS) || 150)
    }
    fs.writeFileSync(t[1], 'written-by-fake-agy')
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: si, state: 'DONE', step_type: 'tool', tool_name: 'write_to_file', tool_info: { name: 'write_to_file', parameters: { TargetFile: t[1] } } } })
    return resultOf(`已寫入 ${t[1]}`)
  }
  if ((t = /@@RUN\s+(.+)/.exec(body))) {
    const si = step++
    const tool = { name: 'run_command', parameters: { CommandLine: t[1].trim() } }
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: si, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: tool } })
    if (runsAlone) {
      out({ event: 'step_update', step_update: { conversation_id: conv, step_index: si, state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: tool } })
      return resultOf(`ran: ${t[1].trim()} (${flags})`)
    }
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: si, state: 'ERROR', step_type: 'tool', tool_name: 'run_command', tool_info: { ...tool, error: { type: 'TOOL_ERROR', message: `permission check failed for command "${t[1].trim()}": user denied permission` } } } })
    return resultOf('', { denied_actions: [{ action: 'command', display_name: 'RunCommand' }] })
  }
  if ((t = /@@TOOL\s+(\S+)\s+(\{.*\})/.exec(body))) {
    const si = step++
    const tool = { name: t[1], parameters: JSON.parse(t[2]) }
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: si, state: 'ACTIVE', step_type: 'tool', tool_name: t[1], tool_info: tool } })
    await sleep(120)   // 被絆線殺掉的話走不到下面
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: si, state: 'DONE', step_type: 'tool', tool_name: t[1], tool_info: tool } })
    return resultOf(`tool-done: ${t[1]}`)
  }
  if (/@@MISSING/.test(body)) {
    const si = step++
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: si, state: 'ERROR', step_type: 'tool', tool_name: 'view_file', tool_info: { name: 'view_file', parameters: { AbsolutePath: 'C:/nope.md' }, error: { type: 'TOOL_ERROR', message: 'declaring permissions: cortex tool view_file: convert tool call for permissions: model output error: failed to read file: The system cannot find the file specified.' } } } })
    return resultOf('找不到那個檔案')
  }
  if (resumedPoisoned) return fail('UNAUTHENTICATED (code 401): Request had invalid authentication credentials (authentication required)', 1)
  if (/@@POISON/.test(body)) { saveTurns(conv, turns, true); return resultOf('已標記壞掉') }
  if (/@@ECHO_ALL/.test(body)) return resultOf(content)   // 回整則訊息（連換班接手的說明、前情一起）
  if (/@@HEAD/.test(body)) return resultOf(content.split('\n').find(l => l.startsWith('[RELAY 來信]')) ?? '')
  if (/授權已核可/.test(body)) return resultOf(`ran-after-grant (${flags})`)
  if ((t = /@@AUTH_ONCE\s+(\S+)/.exec(body)) && !fs.existsSync(t[1])) { fs.writeFileSync(t[1], 'x'); return fail('UNAUTHENTICATED (code 401): Request had invalid authentication credentials (authentication required)', 1) }
  const NETERR = 'API error (attempt 1): request failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse": read tcp 192.168.0.101:57534->172.217.113.4:443: wsarecv: A connection attempt failed'
  if ((t = /@@WRITE_NET\s+(\S+)/.exec(body))) {
    const si = step++
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: si, state: 'ACTIVE', step_type: 'tool', tool_name: 'write_to_file', tool_info: { name: 'write_to_file', parameters: { TargetFile: t[1] } } } })
    fs.appendFileSync(t[1], 'w\n')   // 每次真的動手都留一行：測試用它數有沒有被重送
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: si, state: 'DONE', step_type: 'tool', tool_name: 'write_to_file', tool_info: { name: 'write_to_file', parameters: { TargetFile: t[1] } } } })
    return fail(NETERR, 1)
  }
  const UP502 = 'API error (attempt 1): request failed (code 502): HTML response'
  if ((t = /@@WRITE_UP502\s+(\S+)/.exec(body))) {
    const si = step++
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: si, state: 'ACTIVE', step_type: 'tool', tool_name: 'write_to_file', tool_info: { name: 'write_to_file', parameters: { TargetFile: t[1] } } } })
    fs.appendFileSync(t[1], 'w\n')
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: si, state: 'DONE', step_type: 'tool', tool_name: 'write_to_file', tool_info: { name: 'write_to_file', parameters: { TargetFile: t[1] } } } })
    return fail(UP502, 1)
  }
  if ((t = /@@UP502_ONCE\s+(\S+)/.exec(body)) && !fs.existsSync(t[1])) { fs.writeFileSync(t[1], String(process.pid)); return fail(UP502, 1) }
  // @@UP502_FIRST <n> <路徑>：每收到一次就在檔案加一行；加之前不足 n 行就回 502，之後照一般信處理（#1670：502、502、200 與連續 502）
  if ((t = /@@UP502_FIRST\s+(\d+)\s+(\S+)/.exec(body))) {
    const seen = fs.existsSync(t[2]) ? fs.readFileSync(t[2], 'utf8').split('\n').filter(Boolean).length : 0
    fs.appendFileSync(t[2], `${process.pid}\n`) // 一行一次，內容是收到這次的行程編號（#2292：測試用來認出補送是不是送給了舊行程）
    if (seen < Number(t[1])) return fail(UP502, 1)
  }
  if (/@@UP502(?!_ONCE|_FIRST)/.test(body)) return fail(UP502, 1)
  if ((t = /@@NET_ONCE\s+(\S+)/.exec(body)) && !fs.existsSync(t[1])) { fs.writeFileSync(t[1], String(process.pid)); return fail(NETERR, 1) }
  if (/@@NET(?!_ONCE)/.test(body)) return fail(NETERR, 1)
  if (/@@AUTH(?!_ONCE)/.test(body)) return fail('not logged in: run `agy` and sign in with your Google account (authentication required)', 1)
  if (/@@QUOTA/.test(body)) return fail('RESOURCE_EXHAUSTED: quota exceeded for this account', 1)
  if ((t = /@@ERR\s+(.+)/.exec(body))) return fail(t[1], 1)
  if (/@@CRASH/.test(body)) { process.stderr.write('fatal: boom\n'); process.exit(3) }
  if (/@@SLEEP/.test(body)) { out({ event: 'step_update', step_update: { conversation_id: conv, step_index: step++, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'zzz' } }); return }
  if ((t = /@@SUBAGENT\s+(\S+)\s+(\d+)\s+(busy|silent)/.exec(body))) {
    const [, brain, ms, mode] = t
    const link = (parent, child) => {
      const dir = path.join(brain, parent, '.system_generated', 'subagents')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, `${child}.json`), JSON.stringify({ conversationId: child, state: 'SUBAGENT_STATE_ALIVE' }))
    }
    link(conv, 'sub-a')
    link('sub-a', 'sub-b')
    const logs = path.join(brain, 'sub-b', '.system_generated', 'logs')
    fs.mkdirSync(logs, { recursive: true })
    const log = path.join(logs, 'transcript.jsonl')
    fs.writeFileSync(log, '{}\n')
    const end = Date.now() + Number(ms)
    while (Date.now() < end) {
      await sleep(200)
      if (mode === 'busy') fs.appendFileSync(log, '{}\n')
    }
    return resultOf('sub-done')
  }
  if ((t = /@@TIMER\s+(\d+)\s+(\d+)(\s+error)?/.exec(body))) {
    const si = step++
    const tool = { name: 'schedule', parameters: { DurationSeconds: t[1], TimerCondition: 'any' } }
    for (const state of t[3] ? ['ERROR'] : ['ACTIVE', 'DONE']) out({ event: 'step_update', step_update: { conversation_id: conv, step_index: si, state, step_type: 'tool', tool_name: 'schedule', tool_info: tool } })
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: step++, state: 'DONE', step_type: 'agent_response', text_delta: 'waiting' } })
    await sleep(Number(t[2]))
    return resultOf('timer-done')
  }
  if ((t = /@@TIMERREPLAY\s+(\d+)\s+(\d+)\s+(\d+)/.exec(body))) {
    const si = step++
    for (const [state, secs] of [['ACTIVE', t[1]], ['DONE', t[2]]]) out({ event: 'step_update', step_update: { conversation_id: conv, step_index: si, state, step_type: 'tool', tool_name: 'schedule', tool_info: { name: 'schedule', parameters: { DurationSeconds: secs, TimerCondition: 'any' } } } })
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: step++, state: 'DONE', step_type: 'agent_response', text_delta: 'waiting' } })
    await sleep(Number(t[3]))
    return resultOf('replay-done')
  }
  if ((t = /@@STEPS\s+(\[.*\])/.exec(body))) {
    for (const s of JSON.parse(t[1])) out({ event: 'step_update', step_update: { conversation_id: conv, step_index: step++, ...s } })
    return resultOf('steps-done', { usage: { input_tokens: 900000, cache_read_tokens: 90000, output_tokens: 9000, total_tokens: 909000 } })
  }
  if ((t = /@@ENV\s+(\S+)/.exec(body))) return resultOf(`[env ${t[1]}=${process.env[t[1]] ? 'present' : 'absent'}]`)
  const hadPreamble = content.includes('ASN 收發室替你啟動的背景工作者')
  out({ event: 'step_update', step_update: { conversation_id: conv, step_index: step++, state: 'DONE', step_type: 'agent_response', text_delta: 'x' } })
  resultOf(`收到：${body.trim().slice(0, 80)} [第${turns}輪 ${flags}${hadPreamble ? ' 含說明' : ''} cwd=${path.basename(process.cwd())}]${process.env.FAKE_AGY_ECHO_PID === '1' ? ` (pid=${process.pid})` : ''}`)
}
rl.on('close', () => process.exit(0))
