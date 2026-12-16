import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SCENARIOS, quotaProbeSource } from '../smoke/smoke-lib.mjs'

const UNREAD = {
  gjump: ['mode'],
  lineUi: ['mode'],
  msgRef: ['mode'],
  opBox: ['mode'],
  opProgress: ['mode'],
  barHeight: ['mode'],
  bgview: ['phone'],
  inlinePics: ['phone'],
  launchReason: ['phone'],
}

test('#4316 冒煙場景不帶探針不讀的旗標', () => {
  const bad = []
  let seen = 0
  for (const sc of SCENARIOS) {
    if (!sc.probe) continue
    for (const [key, flags] of Object.entries(UNREAD)) {
      const value = sc.probe[key]
      if (value === undefined) continue
      seen++
      if (value && typeof value === 'object') {
        for (const flag of flags) if (flag in value) bad.push(`${sc.name}：${key}.${flag}`)
      }
    }
    if ('short' in sc.probe) bad.push(`${sc.name}：short`)
  }
  assert.ok(seen >= 30, `應該掃到這些探針的場景，現在只有 ${seen} 個`)
  assert.deepEqual(bad, [], `這些場景帶了探針不讀的旗標：${bad.join('、')}`)
})

test('#4316 quota 探針不帶沒有場景走得到的 open 分支', () => {
  const src = quotaProbeSource({ quota: '.dv-my', open: '帳號', want: {} })
  assert.doesNotMatch(src, /m-row-btn/, 'quota 探針不該再有開設定列的那一段')
  assert.doesNotMatch(src, /\bopen\b/, 'quota 探針不該再讀 open 參數')
})
