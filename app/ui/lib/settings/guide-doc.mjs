import { numbered } from './guides.mjs'
import { AsnNote } from '../core/ui-kit.mjs'

export const GuideDoc = {
  components: { AsnNote },
  props: { guide: { type: Object, required: true } },
  setup: props => ({ rows: globalThis.Vue.computed(() => numbered(props.guide.blocks)) }),
  template: `<article class="guide-article"><h2>{{ guide.title }}</h2>
    <template v-for="(b, i) in rows" :key="i">
      <h3 v-if="b.k === 'h'">{{ b.t }}</h3>
      <p v-else-if="b.k === 'p'">{{ b.t }}</p>
      <p v-else-if="b.k === 'li'" class="g-step"><b>{{ b.n }}</b><span>{{ b.t }}</span></p>
      <p v-else-if="b.k === 'pt'" class="g-step g-point"><i aria-hidden="true"></i><span>{{ b.t }}</span></p>
      <pre v-else-if="b.k === 'code'" class="g-code"><code>{{ b.t }}</code></pre>
      <asn-note v-else>{{ b.t }}</asn-note>
    </template></article>`,
}
