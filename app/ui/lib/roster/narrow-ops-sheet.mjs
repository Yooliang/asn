import { LineIcon, itemIcon, isDangerItem } from '../chat/line-icons.mjs'
import { UsageIcon } from '../usage/usage-bar.mjs'

const TEMPLATE = `
<div class="m-ops" @click.self="$emit('close')">
  <section class="m-ops-panel" data-toast-anchor="sheet" role="dialog" aria-modal="true" :aria-label="view.title">
    <h2 class="m-ops-h">{{ view.title }}</h2>
    <button v-if="view.usage" type="button" class="m-ops-item usage-menu-item" @click="$emit('pick', { kind: 'usage', key: 'usage' })"><usage-icon class="mi-ic" name="coin"></usage-icon><span class="m-opt-t">{{ view.usage.label }}</span></button>
    <p class="m-ops-shared" v-for="n in view.notes" :key="n" role="note">{{ n }}</p>
    <button v-for="i in view.rows" :key="i.key" type="button" class="m-ops-item" :class="{ off: !i.ok }" :aria-disabled="i.ok ? 'false' : 'true'" :aria-describedby="i.ok ? null : 'ops-why-' + i.key" @click="pickRow(i)"><line-icon class="mi-ic" :class="{ danger: isDangerItem(i) }" :name="itemIcon(i)"></line-icon><span class="m-opt-t">{{ i.label }}</span><small class="m-opt-why" :id="'ops-why-' + i.key" v-if="!i.ok && i.why">{{ i.why }}</small></button>
    <button v-for="g in view.groups" :key="g.key" type="button" class="m-ops-item" @click="$emit('pick', { kind: 'group', key: g.key })"><line-icon class="mi-ic" :name="itemIcon(g)"></line-icon><span class="m-opt-t">{{ g.label }}</span></button>
    <button type="button" class="m-btn m-ops-cancel" @click="$emit('close')">取消</button>
  </section>
</div>`

export const NarrowOpsSheet = {
  name: 'NarrowOpsSheet',
  components: { LineIcon, UsageIcon },
  props: { view: { type: Object, required: true } },
  emits: ['pick', 'close'],
  setup(props, { emit }) {
    const pickRow = row => { if (row.ok) emit('pick', { kind: 'op', key: row.key }) }
    return { itemIcon, isDangerItem, pickRow }
  },
  template: TEMPLATE,
}

export const NARROW_OPS_TEMPLATE = TEMPLATE
