import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SETTING_OPS } from '../../ui/lib/settings/settings-panel.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8')

test('#8301 設定裡的「近期狀態回報」：有開關與小字說明，改了送到後端；舊後端沒回報時當開著', () => {
  assert.ok(SETTING_OPS.includes('bridge-status-nudge'))
  const panel = read('../../ui/lib/settings/settings-panel.mjs')
  assert.match(panel, /label="近期狀態回報">\s*<asn-toggle[^\n]*act\('bridge-status-nudge', v\)[^\n]*\s*<template #under><small>/)
  assert.match(read('../../ui/pages/list/list.js'), /case 'bridge-status-nudge': await setBridgeStatusNudge\(value === true\)/)
  assert.match(read('../../ui/pages/list/use-tabs-prefs.mjs'), /bridgeApi\.setStatusNudge\(on\)/)
  assert.match(read('../../ui/lib/core/tauri.mjs'), /setStatusNudge: on => invoke\('bridge_set_status_nudge'/)
  assert.match(read('../../ui/pages/list/startup-prefs.mjs'), /statusNudge: s\.status_nudge !== false/)
  assert.match(read('../../src-tauri/src/lib.rs'), /bridge_set_status_nudge/)
})
