import { AsnButton, AsnHelp, AsnNote } from '../lib/core/ui-kit.mjs'

export const AsnSettingCard = {
  name: 'AsnSettingCard',
  props: { title: { type: String, default: '' } },
  template: `<section class="asn-card"><h3 class="asn-card-title" v-if="title">{{ title }}</h3><slot></slot></section>`,
}

export const AsnSettingSection = {
  name: 'AsnSettingSection',
  props: { title: { type: String, default: '' }, aside: { type: String, default: '' } },
  template: `<section class="asn-sec"><h3 :class="['asn-sec-title', { 'has-aside': aside }]" v-if="title">{{ title }}<small class="asn-sec-aside" v-if="aside">{{ aside }}</small></h3><slot></slot></section>`,
}

export const AsnSettingRow = {
  name: 'AsnSettingRow',
  components: { AsnHelp },
  props: { label: { type: String, default: '' }, hint: { type: String, default: '' }, help: { type: String, default: '' } },
  template: `<div class="asn-row"><div class="asn-row-label"><span>{{ label }}</span><small class="asn-row-hint" v-if="hint">{{ hint }}</small></div><asn-help v-if="help" :text="help" :label="label + '說明'"></asn-help><div class="asn-row-ctl"><slot></slot></div><slot name="under"></slot></div>`,
}

export const AsnToggle = {
  name: 'AsnToggle',
  props: { modelValue: { type: Boolean, default: false }, label: { type: String, default: '' }, disabled: { type: Boolean, default: false } },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit }) {
    const onClick = () => { if (props.disabled) return; const v = !props.modelValue; emit('update:modelValue', v); emit('change', v) }
    return { onClick }
  },
  template: `<button type="button" role="switch" :class="['asn-toggle', { 'is-on': modelValue, 'is-disabled': disabled }]" :aria-checked="modelValue ? 'true' : 'false'" :aria-label="label || null" :disabled="disabled" @click="onClick"><span class="asn-toggle-track" aria-hidden="true"><span class="asn-toggle-knob"></span></span><span v-if="label">{{ label }}</span><slot></slot></button>`,
}

export function selectOptions(options) {
  return (Array.isArray(options) ? options : []).filter(o => o && o.value !== undefined && o.value !== null && typeof o.label === 'string')
    .map(o => ({ value: String(o.value), label: o.label }))
}
export const AsnSelect = {
  name: 'AsnSelect',
  props: { modelValue: { type: [String, Number], default: '' }, options: { type: Array, default: () => [] }, disabled: { type: Boolean, default: false }, label: { type: String, default: '' } },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit }) {
    const { computed, nextTick } = globalThis.Vue
    const list = computed(() => selectOptions(props.options))
    const onChange = e => {
      const el = e.target, v = el.value
      emit('update:modelValue', v); emit('change', v)
      nextTick(() => {
        const want = String(props.modelValue)
        if (el.value !== want && list.value.some(o => o.value === want)) el.value = want
      })
    }
    return { list, onChange }
  },
  template: `<select class="asn-select" :disabled="disabled" :aria-label="label || null" @change="onChange"><option v-for="o in list" :key="o.value" :value="o.value" :selected="o.value === String(modelValue)">{{ o.label }}</option></select>`,
}

// ---------- 輸入框 ----------
// 手機要保留 enterkeyhint 與 inputmode；按 Enter 會失焦（失焦時瀏覽器才送 change，等於「確認才送出」）
export const AsnText = {
  name: 'AsnText',
  props: {
    modelValue: { type: String, default: '' },
    type: { type: String, default: 'text' },
    placeholder: { type: String, default: '' },
    inputmode: { type: String, default: '' },
    enterkeyhint: { type: String, default: 'done' },
    maxlength: { type: Number, default: 0 },
    disabled: { type: Boolean, default: false },
    label: { type: String, default: '' },
  },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit }) {
    const onInput = e => emit('update:modelValue', e.target.value)
    const onChange = e => emit('change', e.target.value)
    const onEnter = e => { if (e.isComposing) return; e.target.blur() }
    return { onInput, onChange, onEnter }
  },
  template: `<input class="asn-text" :type="type" :value="modelValue" :placeholder="placeholder || null" :inputmode="inputmode || null" :enterkeyhint="enterkeyhint || null" :maxlength="maxlength > 0 ? maxlength : null" :disabled="disabled" :aria-label="label || null" @input="onInput" @change="onChange" @keydown.enter="onEnter">`,
}

// ---------- 按鈕：包 #2105 的 AsnButton（級別、狀態不變），只多一個 class 讓最小高度跟著點擊尺寸 ----------
export const AsnPartButton = {
  name: 'AsnPartButton',
  components: { AsnButton },
  props: { level: { type: String, default: 'secondary' }, state: { type: String, default: '' }, disabled: { type: Boolean, default: false } },
  emits: ['click'],
  template: `<asn-button class="asn-part-btn" :level="level" :state="state" :disabled="disabled" @click="$emit('click', $event)"><slot></slot></asn-button>`,
}


export const PARTS_U1 = Object.freeze({ AsnSettingCard, AsnSettingSection, AsnSettingRow, AsnToggle, AsnSelect, AsnText, AsnPartButton, AsnNote })
