import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pendingFriend, settlePending } from '../../ui/lib/partner/partner.mjs'
import { PID, fid } from '../smoke/smoke-codes.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { mountComponent } from '../helpers/render.mjs'

const row = (node, name) => pendingFriend({ node, name, profileId: 'claude', t0: 1 })
const partner = (node, name) => ({ id: fid(node, name), node, partnerId: PID(node, name), agent: name, nick: name })

test('#7115 夥伴出現在名單上的當下，「開啟中」那一列就收掉；還沒出現的留著', async () => {
  let pending, friends
  const m = mountComponent({
    template: '<ul><li v-for="p in pending" :key="p.id">{{ p.agent }}</li></ul>',
    setup: () => {
      const { ref, watch } = globalThis.Vue
      pending = ref([row('H', '小武'), row('H', '小文')]); friends = ref([])
      watch(friends, () => settlePending(pending, friends.value))
      return { pending }
    },
  })
  try {
    const rows = () => m.findAll('li').map(el => el.textContent)
    friends.value = [partner('W', '小武')]
    await m.nextTick(); await m.nextTick()
    assert.deepEqual(rows(), ['小武', '小文'])
    const before = pending.value
    friends.value = [...friends.value]
    await m.nextTick()
    assert.equal(pending.value, before)
    friends.value = [...friends.value, partner('H', '小武')]
    await m.nextTick(); await m.nextTick()
    assert.deepEqual(rows(), ['小文'])
  } finally { m.unmount() }
})

test('#7115 名單頁一收到新名單就收，不等下一輪查進度', () => {
  assert.match(jsSource('ui/pages/list/buddy-menu.mjs'), /watch\(friends, \(\) => settlePending\(launchPending, friends\.value\)\)/)
})
