import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalize } from '../../ui/lib/voice/stt-text.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n')
const doc = read('docs/design/CLOUD-STT.md')
const KOTLIN = 'app/src-tauri/gen/android/app/src/main/java/tw/yooliang/asn'

const ticks = s => [...s.matchAll(/`([^`]+)`/g)].map(m => m[1])
const rowsUnder = heading => {
  const lines = doc.split('\n')
  const at = lines.indexOf(heading)
  assert.ok(at >= 0, `文件少了標題「${heading}」`)
  const start = lines.findIndex((l, i) => i > at && l.startsWith('|'))
  const rows = []
  for (let i = start; lines[i]?.startsWith('|'); i++) rows.push(lines[i].replace(/^\|/, '').replace(/\|\s*$/, '').split('|').map(c => c.trim()))
  return rows.slice(2)
}
const walk = (dir, ok, out = []) => {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (/\/(?:vendor|node_modules)$/.test(rel)) continue
    if (e.isDirectory()) walk(rel, ok, out)
    else if (ok(rel)) out.push(rel)
  }
  return out
}

const points = rowsUnder('### 接點清單').map(([side, file, names]) => ({ side, file: ticks(file)[0], names: ticks(names) }))

test('#6397 接點清單：每一列的檔都在，寫的名字在那個檔裡找得到', () => {
  assert.ok(points.length >= 15, `只讀到 ${points.length} 列，表格格式可能壞了`)
  for (const { file, names } of points) {
    assert.ok(fs.existsSync(path.join(root, file)), `${file} 不在了，文件要改`)
    const src = read(file)
    assert.ok(names.length > 0, `${file} 那一列沒有寫名字`)
    for (const n of names) assert.match(src, new RegExp(`(?<![\\w$])${n}(?![\\w$])`), `${file} 裡找不到 ${n}，文件要改`)
  }
})

test('#6397 接點清單：會開始聽、錄音或送辨識的檔都要列進來', () => {
  const listed = new Set(points.map(p => p.file))
  const found = [
    ...walk('app/ui', f => /\.(mjs|js)$/.test(f)).filter(f => /\bcreateMic\b|\bsttTranscribe\b|callListen|\.listen\(names|getUserMedia|new VoiceInput\(/.test(read(f))),
    ...walk(KOTLIN, f => f.endsWith('.kt')).filter(f => /SpeechRecognizer|AudioRecord|callVoice\.listen/.test(read(f))),
    ...walk('app/src-tauri/src', f => f.endsWith('.rs') && !/tests?\.rs$|\/tests\//.test(f)).filter(f => /fn stt_transcribe\b/.test(read(f))),
  ]
  assert.ok(found.length >= 8, `只掃到 ${found.length} 個檔，掃描的寫法可能壞了`)
  assert.deepEqual(found.filter(f => !listed.has(f)), [], '這些檔會聽、錄或送辨識，docs/design/CLOUD-STT.md 的接點清單沒有列')
})

test('#6397 會影響接法的現況：文件寫有的真的有、寫沒有的真的沒有', () => {
  const rows = rowsUnder('### 會影響接法的現況')
  assert.ok(rows.length >= 6, `只讀到 ${rows.length} 列`)
  for (const [file, has, text] of rows) {
    assert.ok(has === '有' || has === '沒有', `「有或沒有」那一欄寫了「${has}」`)
    assert.equal(read(ticks(file)[0]).includes(ticks(text)[0]), has === '有', `${file} 的「${text}」跟文件寫的「${has}」不一樣了`)
  }
  const rules = [...read('app/src-tauri/tauri.conf.json').matchAll(/connect-src ([^;"]+)/g)].map(m => m[1].trim().split(/\s+/))
  assert.ok(rules.length > 0, 'tauri.conf.json 沒有 connect-src')
  assert.deepEqual(rules.flat().filter(src => !["'self'", 'ipc:', 'http://ipc.localhost'].includes(src)), [], '網頁現在連得到外面的網址了，文件要改')
})

test('#6397 手機那一份指令名單沒有語音辨識指令；文件的說法要跟著程式', () => {
  const lib = read('app/src-tauri/src/lib.rs')
  const at = lib.search(/#\[cfg\(not\(desktop\)\)\]\s*let builder = builder\s*\.invoke_handler\(/)
  assert.ok(at > 0, 'lib.rs 找不到手機那一份指令名單')
  const phone = lib.slice(at, lib.indexOf(']);', at))
  assert.ok(phone.includes('store_save'), '手機那一份名單切錯了')
  for (const cmd of ['stt_status', 'stt_install', 'stt_transcribe', 'stt_cancel']) {
    assert.ok(lib.slice(0, at).includes(`stt::${cmd}`), `電腦那一份沒有 ${cmd}`)
    assert.ok(!phone.includes(cmd), `手機那一份已經有 ${cmd}，文件第一節要改`)
  }
})

test('#6397 speech-split.mjs 只管念出，聽寫與整理文字的檔都沒有用到它', () => {
  const users = walk('app/ui', f => /\.(mjs|js)$/.test(f)).filter(f => /from '[^']*speech-split\.mjs'/.test(read(f))).sort()
  assert.ok(users.includes('app/ui/lib/voice/tts-player.mjs'), '念出功能不再用 speech-split.mjs，文件要改')
  assert.deepEqual(['app/ui/lib/mobile/mobile-dictation.mjs', 'app/ui/lib/voice/voice-input.mjs', 'app/ui/lib/voice/stt-text.mjs'].filter(f => users.includes(f)), [])
})

test('#6397 三種放法各有「聲音經過哪裡」與「要動的檔」；全文寫到的檔都在', () => {
  for (const name of ['原生', '畫面', '後台轉送']) {
    const start = doc.indexOf(`### 放在${name}`)
    assert.ok(start > 0, `少了「放在${name}」`)
    const part = doc.slice(start, doc.indexOf('\n### ', start + 5))
    assert.ok(part.includes('**聲音經過哪裡：**') && part.includes('**要動的檔：**'), `「放在${name}」少了聲音經過哪裡或要動的檔`)
    assert.ok(ticks(part).some(t => t.includes('/')), `「放在${name}」沒有寫檔名`)
  }
  const files = [...new Set(ticks(doc.replace(/^```[\s\S]*?^```$/gm, '')).filter(t => /^(app|docs|supabase|site_official)\/\S+\.\w+$/.test(t)))]
  assert.ok(files.length >= 30, `只讀到 ${files.length} 個檔名`)
  assert.deepEqual(files.filter(f => !fs.existsSync(path.join(root, f))), [], '文件寫到的檔不在了')
})

test('#6397 退路的判斷點：語音輸入與通話開始聽都經過 callBridge 的 listen', () => {
  assert.ok(doc.includes('**判斷點只放一處：`app/ui/shells/android-bridge.mjs` 裡 `callBridge` 的 `listen`。**'))
  for (const f of ['app/ui/lib/mobile/mobile-dictation.mjs', 'app/ui/lib/mobile/mobile-call.mjs']) assert.equal(read(f).match(/native\.listen\(/g)?.length, 1, `${f} 開始聽的地方不只一處或換了寫法，第四節要重看`)
  for (const f of walk('app/ui', x => /\.(mjs|js)$/.test(x))) if (f !== 'app/ui/shells/android-bridge.mjs') assert.doesNotMatch(read(f), /callListen/, `${f} 繞過 callBridge 直接叫外殼聽`)
})

test('#6397 文字整理的例子用現在的 normalize 重跑一次', () => {
  const rows = rowsUnder('## 五、回來的文字怎麼接上標點與斷句').filter(r => ticks(r[0]).length)
  assert.equal(rows.length, 4)
  for (const [raw, out] of rows) assert.equal(normalize(ticks(raw)[0]), ticks(out)[0] ?? '', raw)
})
