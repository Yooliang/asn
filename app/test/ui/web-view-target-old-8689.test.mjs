import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as c from '../../ui/lib/web/web-view-crypto.mjs'
import { createWebRemoteViews, startErrorText } from '../../ui/lib/web/web-view-session.mjs'
import { CATALOG } from '../../ui/lib/i18n/catalog.mjs'
import { t } from '../../ui/lib/i18n/t.mjs'

const refusedBy = err => createWebRemoteViews({
  api: async () => { throw err },
  signKey: async () => (await c.newDeviceKey()).privateKey,
  meNode: () => 'web-1',
  openChannel: () => ({ close() {} }),
  emit: () => {},
  log: () => {},
  sleep: async () => {},
})

const TARGET_OLD = '那台電腦還沒更新到能讓網頁看畫面的版本，請先在那台打開最新版的 ASN，再試一次'

test('#8689 那台版本不夠讓網頁看：說要先更新那台，不說稍後再試', async () => {
  const err = Object.assign(new Error('term_view_start HTTP 409 unsupported'), { status: 409, backendCode: 'unsupported' })
  const views = refusedBy(err)
  await assert.rejects(views.start('t-node', '小乙', '工作機'), { message: TARGET_OLD })
  assert.equal(views.open(), 0)
  assert.equal(startErrorText('unsupported'), TARGET_OLD)
})

test('#8689 不怪到這個瀏覽器頭上，也不是通用的發起失敗', () => {
  const text = startErrorText('unsupported')
  assert.notEqual(text, t('view_start.unsupported'))
  assert.notEqual(text, t('view_start.failed'))
  assert.doesNotMatch(text, /瀏覽器|稍後再試/)
})

test('#8689 這句中英文都有', () => {
  assert.equal(CATALOG['view_start.target_old']['zh-Hant'], TARGET_OLD)
  assert.match(CATALOG['view_start.target_old'].en, /latest ASN/)
})
