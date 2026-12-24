import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { buildContent, dropFromLive, publishSql } from '../tools/explore_content.mjs'
import { readExplore } from '../../app/ui/lib/explore/explore-content.mjs'

const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const now = new Date('2026-12-25T02:00:00Z')
const base = { url: 'https://example.com/a?x=1&y=$1', lang: 'zh-Hant', start: '2026-12-25', checked_by: '甲審', checked_on: '2026-12-25' }
const draft = {
  version: 1, news_categories: [{ key: 'ai', label: 'AI 工具' }], product_categories: [{ key: 'sweet', label: '甜點' }], ads: [],
  news: [{ ...base, key: 'news-1', title: "It's $publish$ \\ \"引號\"", summary: '一句話', source: '官網', source_lang: 'en', source_date: '', category: 'ai' }],
  products: [{ ...base, key: 'cake-1', title: '蛋糕', shop: '甜點店', price: 100, currency: 'TWD', affiliate: true, category: 'sweet' }],
}

async function boot() {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay; create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;`)
  for (const f of ['20261225130000_explore_stats.sql', '20261225140000_explore_content.sql']) await db.exec(read(f))
  return db
}
const one = async (db, sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
const shown = async db => { const r = readExplore(JSON.stringify((await one(db, 'public.asn_relay_explore_content()')).doc), { now: now.getTime() }); return [...r.news, ...r.products].map(x => x.key) }
const count = (db, key) => one(db, 'public.asn_relay_explore_count($1::jsonb)', [JSON.stringify([{ key, shows: 1, clicks: 1 }])])
const live = { rev: 1 }

test('#6906 從草稿到上架走一次，再下架一次：App 看到的跟著變，次數只收線上有的', { skip }, async () => {
  const db = await boot()
  const v2 = buildContent(draft, { live, now })
  assert.deepEqual(v2.problems, [])
  await db.exec(publishSql(v2.doc))
  assert.deepEqual((await one(db, 'public.asn_relay_explore_content()')).doc, v2.doc, '引號、反斜線、錢字號都原樣存進去')
  assert.deepEqual(await shown(db), ['news-1', 'cake-1'])
  assert.deepEqual(await count(db, 'cake-1'), { ok: true, counted: 1 })
  await db.exec(publishSql(dropFromLive(v2.doc, ['cake-1'], { now }).doc))
  assert.deepEqual(await shown(db), ['news-1'])
  assert.deepEqual(await count(db, 'cake-1'), { ok: true, counted: 0 })
  assert.equal(await one(db, '(select count(*)::int from relay.explore_releases)'), 2)
})

test('#6906 別人先發佈了：整份不換、說明要重新下載；同一份不能發兩次', { skip }, async () => {
  const db = await boot()
  const v2 = buildContent(draft, { live, now }).doc
  await db.exec(publishSql(v2))
  await assert.rejects(db.exec(publishSql(v2)), /線上已經是第 2 版，這份是接在第 1 版後面的/)
  await db.exec('rollback')
  assert.deepEqual([await one(db, '(select max(rev)::int from relay.explore_releases)'), await shown(db)], [2, ['news-1', 'cake-1']])
})

test('#6906 計次用的清單換不成功，內容也不換', { skip }, async () => {
  const db = await boot()
  const doc = buildContent(draft, { live, now }).doc
  await assert.rejects(db.exec(publishSql({ ...doc, products: [{ ...doc.products[0], key: 'news-1' }] })), /計次用的清單沒有換成功：duplicate_key/)
  await db.exec('rollback')
  assert.equal(await one(db, '(select count(*)::int from relay.explore_releases)'), 0)
})

closeAtEnd()
