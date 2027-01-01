import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'

test('剛出現就按，外層有攔截的按鈕每次都按得到', async () => {
  const Menu = { emits: ['pick'], template: `<div><button class="open" @click="on = !on">開</button><div v-if="on" @click.capture="seen++"><button class="pick" @click="$emit('pick')">挑</button></div></div>`, data: () => ({ on: false, seen: 0 }) }
  const m = mountComponent(Menu)
  try {
    for (let i = 1; i <= 100; i++) {
      await m.trigger(m.find('.open'), 'click')
      await m.trigger(m.find('.pick'), 'click')
      assert.equal(m.emitted('pick').length, i)
      await m.trigger(m.find('.open'), 'click')
    }
  } finally { m.unmount() }
})
