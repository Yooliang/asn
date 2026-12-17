import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { srcModule } from '../helpers/rs-module.mjs'
import { host, makeHost, setHost } from '../../ui/lib/core/host.mjs'
import { authApi } from '../../ui/lib/core/tauri.mjs'
import { NoticePrefsPanel } from '../../ui/lib/settings/notice-panel.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { narrowPanelProps } from '../../ui/lib/roster/narrow-settings.mjs'
import { NOTICE_API, NOTICE_FIXED, NOTICE_GROUPS } from '../../ui/lib/settings/notice-prefs.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const backendTopics = () => {
  const dir = new URL('../../../supabase/migrations/', import.meta.url)
  const table = new Map()
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
    const sql = fs.readFileSync(new URL(file, dir), 'utf8')
    for (const block of sql.match(/insert into relay\.notice_priority[\s\S]*?;/g) ?? []) {
      for (const [, topic, adjustable] of block.matchAll(/\('([a-z_]+)',\s*\d+,\s*(true|false)\)/g)) table.set(topic, adjustable === 'true')
    }
  }
  return table
}

test('#4568 通知設定：可調的每一種都有一列，不可調的每一種都在「一定會通知」清單裡（以後台那張表為準）', () => {
  const table = backendTopics()
  const want = adjustable => [...table].filter(([, a]) => a === adjustable).map(([t]) => t).sort()
  assert.ok(table.size > 0)
  assert.deepEqual(NOTICE_GROUPS.flatMap(g => g.rows).map(r => r.topic).sort(), want(true))
  assert.deepEqual(NOTICE_FIXED.map(([t]) => t).sort(), want(false))
})

const settle = async m => { for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }

async function withPanel(handlers, fn, [component, props] = [NoticePrefsPanel, { layout: 'split' }]) {
  const calls = [], boot = host
  setHost(makeHost({ core: { invoke: async (cmd, args) => {
    calls.push([cmd, args])
    if (!handlers[cmd]) return null
    return handlers[cmd](args)
  } } }))
  const m = mountComponent(component, props, { provide: [[NOTICE_API, authApi]] })
  try { await settle(m); await fn(m, calls) } finally { m.unmount(); setHost(boot) }
}

const signedIn = () => ({ signed_in: true })
const items = over => () => NOTICE_GROUPS.flatMap(g => g.rows).map(r => ({ topic: r.topic, level: over?.[r.topic] ?? 'page' }))
const rowOf = (m, topic) => m.find(`[data-topic="${topic}"]`)
const segs = (m, topic) => [...rowOf(m, topic).querySelectorAll('.asn-seg')]
const checked = (m, topic) => segs(m, topic).filter(b => b.getAttribute('aria-checked') === 'true').map(b => b.getAttribute('data-value'))
const click = async (m, topic, level) => { segs(m, topic).find(b => b.getAttribute('data-value') === level).click(); await settle(m) }

test('#4568 通知設定：照後台的值亮起來；還沒開始寄的那一種三顆都按不動', async () => {
  await withPanel({ auth_status: signedIn, auth_notice_prefs_get: items({ app_crash: 'push', quota: 'off' }) }, async m => {
    assert.deepEqual(checked(m, 'app_crash'), ['push'])
    assert.deepEqual(checked(m, 'quota'), ['off'])
    assert.deepEqual(checked(m, 'misroute'), ['page'])
    assert.deepEqual(checked(m, 'inbox_watch'), [])
    assert.deepEqual(segs(m, 'inbox_watch').map(b => b.disabled), [true, true, true])
    assert.ok(rowOf(m, 'inbox_watch').textContent.includes('還沒開始寄'))
    assert.ok(m.container.textContent.includes(`要你動手與安全類共 ${NOTICE_FIXED.length} 種`))
    assert.ok(m.container.textContent.includes('不能調整'))
  })
})

test('#4568 通知設定：按一顆就寫回後台，亮的位置照後台回的', async () => {
  await withPanel({ auth_status: signedIn, auth_notice_prefs_get: items(), auth_notice_prefs_set: items({ misroute: 'push' }) }, async (m, calls) => {
    await click(m, 'misroute', 'push')
    assert.deepEqual(calls.filter(c => c[0] === 'auth_notice_prefs_set'), [['auth_notice_prefs_set', { topic: 'misroute', level: 'push' }]])
    assert.deepEqual(checked(m, 'misroute'), ['push'])
    await click(m, 'misroute', 'push')
    assert.equal(calls.filter(c => c[0] === 'auth_notice_prefs_set').length, 1)
  })
})

test('#4568 通知設定：存不進去就停在原值，錯誤寫在那一列底下', async () => {
  await withPanel({ auth_status: signedIn, auth_notice_prefs_get: items(), auth_notice_prefs_set: () => { throw new Error('連不上後台，請檢查網路') } }, async m => {
    await click(m, 'bridge', 'off')
    assert.deepEqual(checked(m, 'bridge'), ['page'])
    assert.ok(rowOf(m, 'bridge').textContent.includes('連不上後台'))
    assert.ok(!rowOf(m, 'quota').textContent.includes('連不上後台'))
  })
})

test('#4568 通知設定：讀不到就說明並給「重試」，不畫出假的預設值', async () => {
  let broken = true
  const get = () => { if (broken) throw new Error('後台暫時有問題，請稍後再試'); return items()() }
  await withPanel({ auth_status: signedIn, auth_notice_prefs_get: get }, async m => {
    assert.ok(m.container.textContent.includes('後台暫時有問題'))
    assert.equal(m.findAll('.asn-seg').length, 0)
    broken = false
    m.find('.asn-status-retry').click()
    await settle(m)
    assert.ok(m.findAll('.asn-seg').length > 0)
  })
})

test('#4568 通知設定：沒登入只說要去哪裡登入，不打後台', async () => {
  await withPanel({ auth_status: () => ({ signed_in: false }) }, async (m, calls) => {
    assert.ok(m.container.textContent.includes('登入帳號後才能調整通知'))
    assert.equal(calls.filter(c => c[0].startsWith('auth_notice_prefs')).length, 0)
  })
})

test('#4568 通知設定：手機那一頁接同一個元件', async () => {
  const props = narrowPanelProps({ kind: 'setting', cat: 'notices' }, { phone: true })
  await withPanel({ auth_status: signedIn, auth_notice_prefs_get: items() }, async m => {
    assert.ok(m.find('.is-stack'), '手機要用直排版面')
    assert.equal(segs(m, 'app_crash').length, 3)
  }, [SettingsPanel, { st: {}, meAv: '', ...props }])
})

test('#4568 通知設定：每一個掛了設定面板的頁面都把帳號指令交給元件', () => {
  const root = new URL('../../ui/pages/', import.meta.url)
  const mounting = fs.readdirSync(root).filter(name => {
    const dir = new URL(`${name}/`, root)
    return fs.readdirSync(dir).some(f => f.endsWith('.html') && /<(settings-panel|notice-prefs-panel)[\s>]/.test(fs.readFileSync(new URL(f, dir), 'utf8')))
  }).sort()
  assert.deepEqual(mounting, ['list', 'panel'])
  for (const name of mounting) assert.ok(read(`../../ui/pages/${name}/${name}.js`).includes('app.provide(NOTICE_API, authApi)'), name)
})

test('#4568 通知設定：電腦版與手機版兩份指令清單都登記讀與寫', () => {
  const rs = srcModule('lib.rs')
  assert.equal((rs.match(/account::auth_notice_prefs_get, account::auth_notice_prefs_set/g) ?? []).length, 2)
})

test('#4568 通知設定：查登入狀態失敗又沒有錯誤字，照樣說讀不到並給重試，不會一直轉圈', async () => {
  await withPanel({ auth_status: () => { throw '' } }, async m => {
    assert.match(m.container.textContent, /通知設定暫時讀不到，請稍後再試/)
    assert.ok(m.find('.asn-status-retry'))
  })
})
