// #443／#444：pi「切換模型」改用這台 pi 列得出來的模型給下拉選單；可以跨廠商；拿不到清單（別台、手機）退回輸入框
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { PI_MODEL_REMOTE_NOTE, piModelChoices, piModelWire } from '../ui/lib/partner-ops.mjs'
import { cleanPiModels } from '../ui/lib/pi-models.mjs'; import { jsSource } from './helpers/js-module.mjs'

const MODELS = [
  { provider: 'minimax', model: 'MiniMax-M2.7' }, { provider: 'minimax', model: 'MiniMax-M3.1-Flash' },
  { provider: 'openai-codex', model: 'gpt-6' }, { provider: 'anthropic', model: 'claude-sonnet-5' },
  { provider: 'weird', model: 'a:b@c' },   // 後台的模型欄位收不下（: @）：不列
]

test('列出所有已登入的提供者（可以跨廠商），依提供者分組；送不出去的不列', () => {
  const c = piModelChoices(MODELS, 'minimax/MiniMax-M3.1-Flash')
  assert.deepEqual(c.groups.map(g => g.provider), ['minimax', 'openai-codex', 'anthropic'])
  assert.deepEqual(c.groups[0].options, [{ value: 'minimax/MiniMax-M2.7', label: 'MiniMax-M2.7' }, { value: 'minimax/MiniMax-M3.1-Flash', label: 'MiniMax-M3.1-Flash' }])
  for (const o of c.groups.flatMap(g => g.options)) assert.ok(piModelWire(o.value), o.value)
  assert.equal(c.selected, 'minimax/MiniMax-M3.1-Flash', '預選它現在的模型')
  assert.equal(piModelChoices(MODELS, 'deepseek/x').selected, 'minimax/MiniMax-M2.7', '現在的不在清單：預選第一個')
  assert.deepEqual(piModelChoices([], '').groups, [])
})

test('接線：電腦版只有本機的 pi 視窗才查清單；選單外的不送；查不到退回輸入框並說明；手機照舊輸入框加說明', () => {
  const ui = fs.readFileSync(new URL('../ui/lib/partner-ops-ui.mjs', import.meta.url), 'utf8')
  assert.match(ui, /piModels: \{ type: Function, default: null \}/)
  assert.match(ui, /<optgroup v-for="g in pi\.groups"/)
  assert.match(ui, /PI_MODEL_PICK_ERR/)
  assert.match(ui, /v-else-if="op === 'model'">模型/, '查不到清單：輸入框')
  assert.match(fs.readFileSync(new URL('../ui/list.html', import.meta.url), 'utf8'), /:pi-models="opDlg\.friend\.node === selfNode \? transport\.piModels : remotePiModelsFor\(opDlg\.friend\.node\)"/)
  assert.match(fs.readFileSync(new URL('../ui/m.html', import.meta.url), 'utf8'), /<p class="m-note" v-if="opsPiNote">\{\{ opsPiNote \}\}<\/p>/)
  assert.match(PI_MODEL_REMOTE_NOTE, /允許我的其他設備替這台開新視窗/, '說明寫明：要打開哪個設定才會回報')
})

test('第 2 步：手機與別台電腦用那台啟動設定摘要的 pi_models 給下拉選單；沒有就退回輸入框', () => {
  const m = jsSource('ui/m.js')
  assert.match(m, /piModelChoices\(cleanPiModels\(lchData\.machines\?\.\[f\.node\]\?\.launcher\?\.pi_models\), f\.model\)/)
  assert.match(m, /PI_MODEL_PICK_ERR/, '選單外的不送')
  const html = fs.readFileSync(new URL('../ui/m.html', import.meta.url), 'utf8')
  assert.match(html, /<select class="set-sel m-ops-input" v-if="opsPiChoices\.groups\.length"/)
  assert.match(html, /<input class="set-input m-ops-input" v-else-if="!opsAcpReading" v-model="ops\.model"/)   // 讀取清單中（pending）不顯示輸入框，讀不到才退回輸入框（#2355 P4 一審）
  const l = fs.readFileSync(new URL('../ui/list.js', import.meta.url), 'utf8')
  assert.match(l, /const pm = remoteLaunchers\.value\[node\]\?\.pi_models/)
  // 送不出去的（資料庫收 : @ + [ ]，但後台的模型欄位不收）不列
  assert.deepEqual(piModelChoices(cleanPiModels([{ provider: 'p', model: 'a@b' }, { provider: 'p', model: 'ok-1' }])).groups[0].options.map(o => o.value), ['p/ok-1'])
})
