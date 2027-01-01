import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isPathLike, parseMap, pathsIn, splitRow, ticked } from '../helpers/outlet-map.mjs'
import { FILE_MAX_BYTES, FILE_TYPES, INLINE_RECENT_CHARS, INLINE_RECENT_MAX, PHOTO_MAX_BYTES, PHOTO_PICK_MAX, PICK_MULTI_MAX } from '../../ui/lib/photo/photo.mjs'
import { AUTO_BYTES_DESK, AUTO_BYTES_PHONE } from '../../ui/lib/photo/photo-inline.mjs'
import { DOC_MAX_BYTES, previewKind } from '../../ui/lib/photo/doc-preview.mjs'
import { VIEWABLE_TYPES } from '../../ui/lib/web/web-attach.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n')
const HEAD = ['能力', '現在怎麼做', '檔案與函式', '限制', '依據']
const MIGRATIONS = 'supabase/migrations'
const SETUP = '20261020000500_attachments.sql'
const RENAME = '20261023040000_asn_relay_rename.sql'
const LIMITS_MOVED = /_(attach_mb_limits|attach_keep_days)\.sql$/
const MB = 1024 * 1024

const doc = read('docs/design/FILES.md')
const lines = doc.split('\n')
const edge = read('supabase/functions/_shared/attachments.ts')
const rust = read('app/src-tauri/src/media/attach.rs')
const setup = read(`${MIGRATIONS}/${SETUP}`)
const sqlFiles = fs.readdirSync(path.join(root, MIGRATIONS)).filter(f => f.endsWith('.sql')).sort()

const rowsUnder = head => lines.flatMap((l, i) => {
  if (!l.startsWith('|') || splitRow(l).join('|') !== head.join('|')) return []
  const end = lines.findIndex((x, j) => j > i && !x.startsWith('|'))
  return lines.slice(i + 2, end < 0 ? undefined : end).map(splitRow)
})
const rows = rowsUnder(HEAD)
const row = title => rows.find(r => r[0] === title) ?? assert.fail(`現況表少了「${title}」那一列`)
const typesIn = text => [...text.matchAll(/"((?:image|application|text)\/[\w.+-]+)"/g)].map(m => m[1])
const sqlMatches = re => sqlFiles.flatMap(f => [...read(`${MIGRATIONS}/${f}`).matchAll(re)].map(m => m[1]))
const sqlFallback = fn => Number(sqlMatches(new RegExp(`create or replace function relay\\.${fn}\\(p_user uuid\\)[\\s\\S]*?,\\s*(\\d+)\\)\\s*\\$function\\$`, 'gi')).at(-1) ?? assert.fail(`後台程式與 migration 都找不到 ${fn} 的數字`))
const sorted = list => [...new Set(list)].sort()
const product = text => text.split('*').reduce((n, x) => n * Number(x), 1)
const edgeNumber = name => product(new RegExp(`export const ${name}[^=]*= ([\\d *]+);`).exec(edge)?.[1] ?? assert.fail(`後台附件規則找不到 ${name}`))
const quotaMb = (name, fn) => (new RegExp(`export const ${name}\\b`).test(edge) ? edgeNumber(name) / MB : sqlFallback(fn))
const rustNumber = (rel, name) => product((new RegExp(`const ${name}: [\\w:]+ = (?:Duration::from_secs\\()?([\\d_ *]+)`).exec(read(rel))?.[1] ?? assert.fail(`${rel} 找不到 ${name}`)).replaceAll('_', ''))

test('#6379 現況表五欄都有字，依據只有讀程式確認或推測', () => {
  assert.equal(rowsUnder(HEAD).length, rows.length)
  assert.ok(rows.length >= 25, `現況表只剩 ${rows.length} 列`)
  for (const r of rows) {
    assert.equal(r.length, HEAD.length, `「${r[0]}」欄數不對`)
    r.forEach((cell, i) => assert.ok(cell, `「${r[0]}」的「${HEAD[i]}」是空的`))
    assert.match(r[4], /^(讀程式確認|推測)/, `「${r[0]}」沒標依據`)
  }
})

test('#6379 現況表寫的檔案都在，函式名在同一格的檔案裡找得到', () => {
  const broken = rows.flatMap(r => {
    const files = pathsIn(r[2])
    if (!files.length) return [`「${r[0]}」沒寫檔案`]
    const gone = files.filter(f => !fs.existsSync(path.join(root, f)))
    if (gone.length) return gone.map(f => `「${r[0]}」的檔案不在：${f}`)
    return r[2].split('；').flatMap(part => {
      const text = pathsIn(part).map(read).join('\n')
      return ticked(part).filter(n => !isPathLike(n) && !new RegExp(`(?<![\\w])${n}(?![\\w])`).test(text)).map(n => `「${r[0]}」的 ${n} 找不到：${part}`)
    })
  })
  assert.deepEqual(broken, [])
})

test('#6379 型別白名單：畫面、Rust、後台、資料庫、附件設計與現況表同一組', () => {
  const exts = Object.keys(FILE_TYPES)
  const mimes = sorted(Object.values(FILE_TYPES))
  const edgeBlock = edge.slice(edge.indexOf('export const FILE_TYPES'), edge.indexOf('export const ATTACH_KINDS'))
  const rustBlock = rust.slice(rust.indexOf('pub const FILE_TYPES'), rust.indexOf('pub fn file_mime'))
  assert.deepEqual(sorted(typesIn(edgeBlock)), mimes, '後台附件規則')
  assert.deepEqual(sorted(typesIn(rustBlock)), mimes, 'Rust')
  const allowed = [/allowed_mime_types\)\s*values \([^;]*?array\[([^\]]+)\]/, /attachments_mime_check check \(mime = any \(array\[([^\]]+)\]/]
  for (const re of allowed) {
    const found = [...(re.exec(setup)?.[1] ?? '').matchAll(/'([^']+)'/g)].map(m => m[1])
    assert.deepEqual(sorted(found), sorted(['image/webp', ...mimes]), '資料庫的桶或附件表')
  }
  const later = sqlFiles.filter(f => f > SETUP && /allowed_mime_types|attachments_(kind_)?mime_check|attachments_bytes_check/.test(read(`${MIGRATIONS}/${f}`)))
  assert.deepEqual(later, [], '有新的 migration 改了型別或大小，現況表要跟著改')
  const listed = exts.join('、')
  assert.ok(row('收哪些一般檔案')[3].includes(`只收 ${listed}；`), '現況表的副檔名')
  assert.ok(read('docs/ATTACHMENTS.md').includes(`白名單（副檔名＝型別）：${listed}。單檔 ≤ ${FILE_MAX_BYTES / MB} MB`), '附件設計的副檔名與大小')
})

test('#6379 大小、容量、個數、期限和程式一樣', () => {
  assert.match(edge, new RegExp(`image: \\{ mimes: \\["image/webp"\\], maxBytes: ${PHOTO_MAX_BYTES / MB} \\* 1024 \\* 1024 \\}`))
  assert.match(edge, new RegExp(`file: \\{ mimes: Object\\.values\\(FILE_TYPES\\), maxBytes: ${FILE_MAX_BYTES / MB} \\* 1024 \\* 1024 \\}`))
  assert.ok(row('收哪些照片')[3].includes(`${PHOTO_MAX_BYTES / MB} MB 內`))
  assert.ok(row('收哪些一般檔案')[3].includes(`單檔 ${FILE_MAX_BYTES / MB} MB 內`))
  assert.ok(row('容量上限')[3].includes(`每台 ${quotaMb('QUOTA_BYTES', 'attach_mb_total')} MB、${edgeNumber('QUOTA_COUNT')} 個；AI 那一份 ${quotaMb('AI_QUOTA_BYTES', 'attach_mb_ai')} MB、${edgeNumber('AI_QUOTA_COUNT')} 個`))
  assert.ok(row('一則訊息帶幾個')[3].includes(`一則最多 ${edgeNumber('MAX_PER_MESSAGE')} 個`))
  assert.ok(doc.includes(`網址 ${edgeNumber('DOWNLOAD_TTL_SECONDS') / 60} 分鐘失效`))
  assert.ok(row('看 md')[3].includes(`${DOC_MAX_BYTES / 1024} KB 內`))
  const keep = sqlFiles.some(f => /_attach_keep_days\.sql$/.test(f)) ? sqlFallback('attach_keep_days') : null
  const days = keep ?? /expires_at timestamptz not null default \(now\(\) \+ interval '(\d+) days'\)/.exec(setup)?.[1]
  assert.ok(row('存多久')[1].includes(`起算 ${days} 天到期`))
})

test('#6379 現況表寫的其他數字：原圖、一次選幾個、每分鐘幾次、自動下載、快取、存檔位置、清理間隔', () => {
  const sweep = read('supabase/functions/_shared/attachments_sweep_tick.ts')
  const sweepNumber = name => product(new RegExp(`export const ${name} = ([\\d *]+);`).exec(sweep)?.[1] ?? assert.fail(`清理找不到 ${name}`))
  const perMinute = sqlMatches(/v_recent >= (\d+) then\s*return jsonb_build_object\('error', 'rate_limited'\)/g)
  const upload = 'app/src-tauri/src/cli/upload.rs'
  const cache = 'app/src-tauri/src/media/attach_cache.rs'
  const saved = 'app/src-tauri/src/media/saved_loc.rs'
  const DAY = 86400
  const facts = [
    ['收哪些照片', 3, `原圖 ${PHOTO_PICK_MAX / MB} MB 內`],
    ['一則訊息帶幾個', 1, `一次最多選 ${PICK_MULTI_MAX} 個`],
    ['一則訊息帶幾個', 1, `一封最多帶 ${rustNumber(upload, 'MAX_FILES')} 個`],
    ['上傳的三步', 3, `每分鐘最多要 ${perMinute.at(-1)} 次`],
    ['看照片', 3, `超過 ${AUTO_BYTES_DESK / MB} MB（手機 ${AUTO_BYTES_PHONE / MB} MB）不自動下載`],
    ['另存與開啟（電腦）', 3, `${rustNumber(saved, 'MAX_ENTRIES')} 筆、${rustNumber(saved, 'KEEP_SECS') / DAY} 天`],
    ['本機快取（電腦、手機）', 3, `${rustNumber(cache, 'CAP_BYTES') / MB} MB，`],
    ['本機快取（電腦、手機）', 3, `最長 ${rustNumber(cache, 'KEEP') / DAY} 天`],
    ['到期後什麼時候真的刪檔', 1, `${sweepNumber('SWEEP_EVERY_MS') / 3600000} 小時一輪、每輪最多 ${sweepNumber('SWEEP_BATCH') * sweepNumber('SWEEP_ROUNDS')} 個`],
    ['到期後什麼時候真的刪檔', 1, `順手清最多 ${/await sweepExpired\(deps, (\d+)\)/.exec(edge)[1]} 個`],
  ]
  assert.deepEqual(facts.filter(([title, col, text]) => !row(title)[col].includes(text)).map(([title, , text]) => `「${title}」要寫：${text}`), [])
  assert.match(read('supabase/functions/relay/index.ts'), /^\s*sweepTick\(\);$/m, '回報名單不再順手清理')
})

test('#6379 附件設計跟程式對得上：誰換得到網址、什麼時候移除那筆資料、畫面記幾張', () => {
  const design = read('docs/ATTACHMENTS.md')
  const part = title => design.split(/^## /m).find(t => t.startsWith(`${title}\n`)) ?? assert.fail(`附件設計沒有「${title}」一節`)
  const access = sqlMatches(/function public\.asn_relay_attach_access\(p_node text, p_id uuid\)([\s\S]*?)\$function\$;/gi).at(-1)
  const rules = [
    [/a\.owner_node = p_node/, '上傳的那一台'],
    [/m\.to_node = p_node/, '收件設備'],
    [/m\.fanout_id is not null/, '同時送到好幾台'],
    [/pn\.owner_user = m\.person_user/, '在本人名下'],
    [/split_part\(rm\.member, '~', 1\) = p_node/, '有一位夥伴在這台設備上'],
    [/relay\.pair_attach_ok\(p_node, a\.room_id\)/, '對話兩端有一端現在在這台設備上'],
    [/relay\.member_tenant\(rm\.member, r\.tenant_id\) is not distinct from v_t/, '有一位真人的帳號就是這台設備的帳號'],
  ]
  for (const [code, words] of rules) {
    assert.match(access, code, `授權少了一條規則，文件要跟著改：${words}`)
    assert.ok(part('授權').includes(words), `附件設計「授權」少寫：${words}`)
  }
  const purge = sqlMatches(/delete from relay\.attachments where removed_at is not null and created_at < now\(\) - interval '(\d+) days'/g).at(-1)
  assert.ok(part('保存與清理').includes(`\`removed_at\` 已有值、而且建立滿 ${purge} 天的列刪除`))
  const shown = `最多 ${INLINE_RECENT_MAX} 張、合計約 ${INLINE_RECENT_CHARS * 3 / 4 / MB} MB`
  assert.ok(part('用戶端').includes(shown), `附件設計要寫：${shown}`)
  assert.ok(doc.includes(shown), `現況文件要寫：${shown}`)
})

test('#6379 能在 ASN 裡看的型別只有現況表寫的那兩種', () => {
  const viewable = typesIn(rust.slice(rust.indexOf('pub fn view_data_url')).split('=>')[0])
  assert.deepEqual(sorted(viewable), sorted(VIEWABLE_TYPES))
  const docs = Object.entries(FILE_TYPES).filter(([, mime]) => previewKind({ kind: 'file', mime })).map(([ext]) => ext)
  assert.deepEqual(docs, ['md'])
  assert.deepEqual(sorted(VIEWABLE_TYPES), ['image/webp', FILE_TYPES.md])
  const cannot = Object.keys(FILE_TYPES).filter(e => !docs.includes(e)).join('、')
  assert.ok(row('哪些型別能在 ASN 裡看')[3].includes(`${cannot} 都不能在 ASN 裡看`))
})

test('#6379 寫到的附件資料庫函式都指到最新一次定義的 migration，一支不漏', () => {
  const newName = name => name.replace(/^irori_relay_/, 'asn_relay_')
  const latest = new Map()
  for (const f of sqlFiles.filter(f => f !== RENAME && !LIMITS_MOVED.test(f))) {
    for (const [, name] of read(`${MIGRATIONS}/${f}`).matchAll(/create or replace function public\.((?:asn|irori)_relay_attach_\w+)\s*\(/gi)) latest.set(newName(name), `${name} ${MIGRATIONS}/${f}`)
  }
  const cited = new Set()
  for (const part of rows.flatMap(r => r[2].split('；'))) {
    const files = pathsIn(part).filter(f => f.startsWith(MIGRATIONS))
    for (const name of ticked(part).filter(n => latest.has(newName(n)))) files.forEach(f => cited.add(`${name} ${f}`))
  }
  const stale = [...cited].filter(c => latest.get(newName(c.split(' ')[0])) !== c)
  assert.deepEqual(stale, [], '指到舊的定義')
  const attach = [...latest.values()]
  assert.ok(attach.length >= 10, `只找到 ${attach.length} 支附件函式`)
  assert.deepEqual(attach.filter(at => !cited.has(at)), [], '現況表沒寫到的附件函式')
})

test('#6379 後台附件動作與附件表欄位和現況表一樣：多了清單、版本或刪除，現況就要改', () => {
  const actions = [.../export const ACTIONS = new Set\(\[([^\]]+)\]/.exec(edge)[1].matchAll(/"(\w+)"/g)].map(m => m[1])
  assert.deepEqual(ticked(row('檔案清單')[1]), actions)
  const table = /create table relay\.attachments \(([\s\S]*?)\n\);/.exec(setup)[1]
  const columns = table.split('\n').map(l => /^ {2}(\w+) /.exec(l)?.[1]).filter(c => c && c !== 'constraint')
  const added = sqlFiles.flatMap(f => [...read(`${MIGRATIONS}/${f}`).matchAll(/alter table relay\.attachments\s+add column (?:if not exists )?(\w+)/gi)].map(m => m[1]))
  const listed = lines.find(l => l.startsWith('附件表目前的欄位：'))
  assert.deepEqual(ticked(listed), [...columns, ...added])
})

test('#6379 對照唯一出口的每一列都找得到那一列，也對得到現況表的列', () => {
  const outlets = parseMap(read('docs/唯一出口.md')).rows.map(r => r.cells[0])
  const links = rowsUnder(['唯一出口的列', '對到這裡'])
  assert.equal(links.length, 6)
  for (const [outlet, here] of links) {
    assert.equal(outlets.filter(o => o.startsWith(outlet)).length, 1, `唯一出口沒有「${outlet}」這一列`)
    for (const name of here.replace(/^1\.\d /, '').split('、')) row(name)
  }
})
