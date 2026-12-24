import fs from 'node:fs'
import path from 'node:path'
import { EXPLORE_MAX_BYTES, EXPLORE_VERSION, isDay, publishProblems } from '../../app/ui/lib/explore/explore-content.mjs'
import { isMainScript } from '../../build/lib/root.mjs'

const COMMON = ['key', 'title', 'url', 'lang', 'start', 'end', 'image', 'platforms', 'sample']
const FIELDS = {
  news: [...COMMON, 'category', 'summary', 'points', 'source', 'source_lang', 'source_date'],
  products: [...COMMON, 'category', 'shop', 'price', 'currency', 'affiliate'],
  ads: [...COMMON, 'shop', 'sub', 'cta'],
}
const LABEL = { news: '消息', products: '商品', ads: '廣告' }
const KIND = { news: 'news', products: 'product', ads: 'ad' }
const REVIEW = ['checked_by', 'checked_on', 'note']
const HEAD = ['version', 'news_categories', 'product_categories', ...Object.keys(FIELDS)]
const listOf = (doc, section) => (Array.isArray(doc?.[section]) ? doc[section].filter(x => x && typeof x === 'object') : [])
const without = (x, names) => Object.fromEntries(Object.entries(x).filter(([k]) => !names.includes(k)))

export function draftProblems(draft) {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) return ['草稿要是一份物件']
  const out = Object.keys(draft).filter(k => !HEAD.includes(k)).map(k => `檔頭多了 ${k}`)
  const owner = new Map()
  for (const section of Object.keys(FIELDS)) {
    for (const [i, x] of listOf(draft, section).entries()) {
      const at = `${LABEL[section]}第 ${i + 1} 筆（${x.key ?? '沒寫 key'}）`
      for (const k of Object.keys(x)) if (!FIELDS[section].includes(k) && !REVIEW.includes(k)) out.push(`${at}：多了 ${k}，這個欄位不會給使用者看，寫在 note 裡`)
      if (typeof x.checked_by !== 'string' || !x.checked_by.trim()) out.push(`${at}：還沒有人看過，看完把名字寫進 checked_by`)
      if (!isDay(x.checked_on)) out.push(`${at}：checked_on 要寫看過的日期`)
      if (owner.has(x.key) && owner.get(x.key) !== section) out.push(`${at}：key 跟${LABEL[owner.get(x.key)]}的重複，次數會混在一起`)
      owner.set(x.key, section)
    }
  }
  return out
}

export function buildContent(draft, { live, now = new Date() }) {
  const doc = {
    version: EXPLORE_VERSION, rev: live.rev + 1, published_at: now.toISOString(),
    news_categories: draft?.news_categories, product_categories: draft?.product_categories,
    ...Object.fromEntries(Object.keys(FIELDS).map(section => [section, listOf(draft, section).map(x => without(x, REVIEW))])),
  }
  return { doc, problems: [...liveProblems(live), ...draftProblems(draft), ...publishProblems(doc), ...sizeProblems(doc)] }
}

export function dropFromLive(live, keys, { now = new Date() } = {}) {
  const have = new Set(Object.keys(FIELDS).flatMap(section => listOf(live, section).map(x => x.key)))
  const doc = {
    ...live, rev: live.rev + 1, published_at: now.toISOString(),
    ...Object.fromEntries(Object.keys(FIELDS).map(section => [section, listOf(live, section).filter(x => !keys.includes(x.key))])),
  }
  const missing = keys.filter(k => !have.has(k)).map(k => `線上沒有 ${k}`)
  return { doc, problems: [...liveProblems(live), ...(keys.length ? [] : ['沒寫要下架哪一筆']), ...missing] }
}

const liveProblems = live => (Number.isSafeInteger(live?.rev) && live.rev > 0 ? [] : ['線上那一份不對：沒有版本 rev'])
const sizeProblems = doc => (Buffer.byteLength(JSON.stringify(doc, null, 1)) > EXPLORE_MAX_BYTES ? [`整份超過 ${EXPLORE_MAX_BYTES / 1024} KB`] : [])

export function changes(live, doc) {
  return Object.keys(FIELDS).map(section => {
    const before = new Map(listOf(live, section).map(x => [x.key, JSON.stringify(x)])), after = new Map(listOf(doc, section).map(x => [x.key, JSON.stringify(x)]))
    const added = [...after.keys()].filter(k => !before.has(k)), removed = [...before.keys()].filter(k => !after.has(k))
    const changed = [...after.keys()].filter(k => before.has(k) && before.get(k) !== after.get(k))
    return { section, added, changed, removed }
  })
}

export const changeText = all => all.map(({ section, added, changed, removed }) =>
  `${LABEL[section]}：新增 ${added.length}、修改 ${changed.length}、下架 ${removed.length}${[...added.map(k => `\n  + ${k}`), ...changed.map(k => `\n  改 ${k}`), ...removed.map(k => `\n  - ${k}`)].join('')}`).join('\n')

const b64 = v => Buffer.from(JSON.stringify(v), 'utf8').toString('base64')
const fromB64 = v => `convert_from(decode('${b64(v)}', 'base64'), 'UTF8')::jsonb`

export function publishSql(doc) {
  const items = Object.keys(FIELDS).flatMap(section => listOf(doc, section).map(x => ({ key: x.key, kind: KIND[section] })))
  return `begin;
do $publish$
declare
  v_live bigint;
  v_set jsonb;
begin
  select coalesce(max(rev), 1) into v_live from relay.explore_releases;
  if v_live <> ${doc.rev - 1} then
    raise exception '線上已經是第 % 版，這份是接在第 ${doc.rev - 1} 版後面的。重新下載線上那一份，再轉一次', v_live;
  end if;
  insert into relay.explore_releases (rev, doc) values (${doc.rev}, ${fromB64(doc)});
  v_set := public.asn_relay_explore_items_set(${fromB64(items)});
  if v_set ? 'error' then
    raise exception '計次用的清單沒有換成功：%', v_set ->> 'error';
  end if;
end;
$publish$;
commit;
`
}

const readJson = file => {
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch (e) { throw new Error(`讀不到 ${file}：${e.code ?? e.message}`) }
  try { return JSON.parse(text) } catch (e) { throw new Error(`${file} 不是完整的 JSON：${e.message}`) }
}

const USAGE = `用法：
  node supabase/tools/explore_content.mjs check 草稿.json
  node supabase/tools/explore_content.mjs build 草稿.json --live 線上那一份.json --out 資料夾
  node supabase/tools/explore_content.mjs drop 線上那一份.json --key 編號,編號 --out 資料夾`

export function run(argv, { log = console.log } = {}) {
  const [verb, file, ...rest] = argv
  const opt = flag => { const i = rest.indexOf(`--${flag}`); return i < 0 ? '' : rest[i + 1] ?? '' }
  if (!file || !['check', 'build', 'drop'].includes(verb) || (verb !== 'check' && !opt('out')) || (verb === 'build' && !opt('live'))) { log(USAGE); return 2 }
  const source = readJson(file)
  const live = verb === 'check' ? { rev: 1 } : verb === 'build' ? readJson(opt('live')) : source
  const { doc, problems } = verb === 'drop' ? dropFromLive(source, opt('key').split(',').map(s => s.trim()).filter(Boolean)) : buildContent(source, { live })
  if (problems.length) { log(`不能發佈，有 ${problems.length} 個地方要改：\n${problems.map(p => `- ${p}`).join('\n')}`); return 1 }
  if (verb === 'check') { log('檢查通過。'); return 0 }
  fs.mkdirSync(opt('out'), { recursive: true })
  fs.writeFileSync(path.join(opt('out'), 'content.json'), JSON.stringify(doc, null, 2) + '\n')
  fs.writeFileSync(path.join(opt('out'), 'publish.sql'), publishSql(doc))
  const images = [...new Set(Object.keys(FIELDS).flatMap(section => listOf(doc, section).map(x => x.image).filter(Boolean)))]
  log(`第 ${doc.rev} 版轉好了，還沒發佈。\n${changeText(changes(live, doc))}${images.length ? `\n這些圖要先放上去：\n${images.map(p => `  ${p}`).join('\n')}` : ''}`)
  return 0
}

if (isMainScript(import.meta.url)) {
  try { process.exitCode = run(process.argv.slice(2)) } catch (e) { console.error(e.message); process.exitCode = 1 }
}
