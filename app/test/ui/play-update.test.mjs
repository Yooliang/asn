import test from 'node:test'
import assert from 'node:assert/strict'
import { PLAY_CHECKING_TEXT, PLAY_UNKNOWN_TEXT, PLAY_WEB_URL, latestPlayVersion, openPlayStore, playUpdateSummary, playUpdateVersion, playUpdateView } from '../../ui/lib/update/play-update.mjs'
import { sortReleases } from '../../ui/lib/update/releases.mjs'
import { tabDot } from '../../ui/lib/mobile/mobile.mjs'

const rows = [
  { version: '0.2.18', date: '', lines: [], platforms: ['官網'] },
  { version: '0.2.14', date: '', lines: [], platforms: ['官網', 'Play'] },
  { version: '0.2.9', date: '', lines: [], platforms: ['官網', 'Play'] },
  { version: '0.2.10', date: '', lines: [], platforms: ['官網', 'Play'] },
  { version: '0.2.17', date: '', lines: [], platforms: ['家用機'] },
]
const ok = r => ({ phase: 'ok', entries: sortReleases(r) })

test('有新版：Play 上最新的是 0.2.14，自己 0.2.10', () => {
  assert.equal(playUpdateVersion(ok(rows), '0.2.10'), '0.2.14')
  assert.deepEqual(playUpdateView(ok(rows), '0.2.10'), { kind: 'new', version: '0.2.14' })
})
test('已是最新：自己等於或高於 Play 上最新', () => {
  assert.deepEqual(playUpdateView(ok(rows), '0.2.14'), { kind: 'latest' })
  assert.equal(playUpdateVersion(ok(rows), '0.2.15'), '')
})
test('Play 還沒上：最新版只有官網時不算新版（只看標 Play 的）', () => {
  assert.equal(latestPlayVersion(ok(rows).entries), '0.2.14')
  assert.equal(playUpdateVersion(ok(rows), '0.2.14'), '')
})
test('semver 數字比：0.2.10 大於 0.2.9', () => {
  const r = ok([{ version: '0.2.10', platforms: ['Play'] }, { version: '0.2.9', platforms: ['Play'] }])
  assert.equal(latestPlayVersion(r.entries), '0.2.10')
  assert.equal(playUpdateVersion(r, '0.2.9'), '0.2.10')
  assert.equal(playUpdateVersion(r, '0.2.10'), '')
})
test('讀不到、空、platforms 為 null／缺欄／全不含 Play：沒新版、不丟錯', () => {
  for (const rel of [undefined, null, { phase: 'error', entries: [], text: 'x' }, { phase: 'loading' }, ok([]), ok(null),
    ok([{ version: '0.2.18', platforms: null }, { version: '0.2.17' }, { version: '0.2.16', platforms: '官網' }, { version: '0.2.15', platforms: ['官網'] }])]) {
    assert.equal(playUpdateVersion(rel, '0.2.1'), '')
    assert.deepEqual(playUpdateView(rel, '0.2.1'), { kind: rel?.phase === 'loading' ? 'checking' : 'unknown' })
  }
  assert.equal(playUpdateVersion(ok(rows), '壞版本'), '')
})
test('釋出列帶 platforms、沒這欄不帶（電腦版顯示不受影響）', () => {
  assert.deepEqual(sortReleases([{ version: '0.1.1', lines: [], platforms: ['Play', 3] }])[0].platforms, ['Play'])
  assert.equal('platforms' in sortReleases([{ version: '0.1.1', lines: [] }])[0], false)
})
test('紅點：掛在「設定」分頁，不影響其他分頁', () => {
  assert.equal(tabDot('me', { update: true }), true)
  assert.equal(tabDot('me', {}), false)
  assert.equal(tabDot('list', { update: true }), false)
  assert.equal(tabDot('notice', { update: true }), false)
})
test('開 Play：直接開 https 網址；失敗回 false', async () => {
  const seen = []
  assert.equal(await openPlayStore(async u => { seen.push(u) }), true)
  assert.deepEqual(seen, ['https://play.google.com/store/apps/details?id=tw.yooliang.asn'])
  assert.equal(await openPlayStore(async () => { throw new Error('no') }), false)
})
test('設定列表「更新」列摘要：跟更新頁同一個判斷（有新版／已是最新／讀不到就照實說）', async () => {
  const { mobileSettingRows } = await import('../../ui/lib/mobile/mobile-settings.mjs')
  const { catSummary } = await import('../../ui/lib/settings/settings-cats.mjs')
  const row = st => mobileSettingRows(st).find(r => r.key === 'update').summary
  const s = playView => row({ playView })
  assert.equal(s(playUpdateView(ok(rows), '0.2.10')), '有新版本 0.2.14')
  assert.equal(s(playUpdateView(ok(rows), '0.2.14')), '已是最新版本')
  assert.equal(s({ kind: 'unknown' }), '暫時查不到有沒有新版')
  assert.equal(s(undefined), '暫時查不到有沒有新版')
  assert.equal(catSummary('update', { updateText: '有新版本 0.2.14' }, { mobile: true }), '有新版本 0.2.14', '三句由呼叫端傳進共用的 catSummary')
})

test('版本紀錄還在讀的時候說「正在看」，讀不到才說查不到；不再說這個版本不提供', () => {
  const at = phase => playUpdateSummary(playUpdateView({ phase, entries: [] }, '0.2.10'))
  assert.equal(at('loading'), PLAY_CHECKING_TEXT)
  assert.equal(at('error'), PLAY_UNKNOWN_TEXT)
  assert.equal(at('ok'), PLAY_UNKNOWN_TEXT)
  for (const p of ['idle', 'loading', 'error', 'ok']) assert.doesNotMatch(at(p), /不提供/)
})
