import { AsnButton, AsnStatus } from '../lib/core/ui-kit.mjs'
import { FpMark } from '../lib/device/fp-mark.mjs'
import { DEVICE_TEXT } from '../lib/device/device-order.mjs'
import { useStack } from './layout.mjs'

export const DEVICE_LIST_LAYOUTS = Object.freeze(['split', 'stack'])

export const AsnDeviceRow = {
  name: 'AsnDeviceRow',
  components: { AsnButton, FpMark },
  props: {
    d: { type: Object, required: true },                                       // 一台設備（device-state 算出來的一列：key、label、self、online、hidden、reportTag、phone）
    layout: { type: String, default: 'split' },                                // split＝電腦、stack＝手機（填別的值一律當 split）
    drag: { type: Object, default: () => ({ key: '', over: '', after: false }) }, // 拖曳中的狀態（殼算：key＝被拖的、over＝停在哪一列上、after＝放在它後面）
    line: { type: String, default: '' },                                       // 第二行（殼傳 deviceRowLine(d)）
    fp: { type: Object, default: null },                                       // 指紋小圖示 { kind, label }；沒有就不畫
    blocked: { type: Boolean, default: false },                                // 這台被擋下了
    blockedText: { type: String, default: '' },                                // 「已擋下」的字
  },
  emits: ['open', 'drag-start', 'drag-over', 'drag-drop', 'drag-end', 'grip-down', 'grip-move', 'grip-up', 'grip-cancel', 'grip-key'],
  setup(props) {
    const { computed } = globalThis.Vue
    const stack = useStack(props)
    const cls = computed(() => ({ hid: props.d.hidden, off: !props.d.online, dragging: props.drag.key === props.d.key, 'drop-before': props.drag.over === props.d.key && !props.drag.after, 'drop-after': props.drag.over === props.d.key && props.drag.after }))
    const hasDetail = computed(() => Boolean(props.d.key))
    return { stack, cls, hasDetail, DEVICE_TEXT }
  },
  template: `<li v-if="!stack" :data-dev="d.key" :class="['dv-row', cls]" @dragover="$emit('drag-over', d.key, $event)" @drop="$emit('drag-drop', d.key, $event)">
      <asn-button level="text" class="dv-grip" v-if="!d.self" draggable="true" :aria-label="DEVICE_TEXT.gripLabel(d.label)" @dragstart="$emit('drag-start', d.key, $event)" @dragend="$emit('drag-end')" @keydown="$emit('grip-key', d.key, $event)"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M8 6h.01M16 6h.01M8 12h.01M16 12h.01M8 18h.01M16 18h.01" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round"/></svg></asn-button>
      <span class="dv-grip-gap" v-else aria-hidden="true"></span>
      <span class="dv-row-go"><span class="dv-name">{{ d.label }}</span><span class="dv-tag hid" v-if="d.hidden">{{ DEVICE_TEXT.hiddenTag }}</span><span class="dv-tag warn noreport" v-if="d.reportTag">{{ d.reportTag }}</span><span class="dv-tag warn blocked" v-if="blocked">{{ blockedText }}</span><fp-mark v-if="fp" :kind="fp.kind" :label="fp.label"></fp-mark><small class="dv-sub">{{ line }}</small></span>
      <slot name="action"><asn-button v-if="hasDetail" fixed :aria-label="DEVICE_TEXT.detailLabel(d.label)" @click.stop="$emit('open', d.key)">{{ DEVICE_TEXT.detail }}</asn-button></slot>
    </li>
    <li v-else :data-dev="d.key" class="m-dv-row" :class="cls">
      <button type="button" class="m-dv-grip" v-if="!d.self" :aria-label="DEVICE_TEXT.gripLabel(d.label)" @pointerdown="$emit('grip-down', d.key, $event)" @pointermove="$emit('grip-move', $event)" @pointerup="$emit('grip-up', $event)" @pointercancel="$emit('grip-cancel', $event)" @keydown="$emit('grip-key', d.key, $event)"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M8 6h.01M16 6h.01M8 12h.01M16 12h.01M8 18h.01M16 18h.01" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round"/></svg></button>
      <span class="m-dv-grip-gap" v-else aria-hidden="true"></span>
      <span class="m-dv-rowinfo">
        <span class="m-dv-dot" :class="d.online ? 'on' : 'off'" aria-hidden="true"></span>
        <span class="m-dv-rn"><b>{{ d.label }}</b><span class="m-dv-rs">{{ line }}</span></span>
        <span class="m-dv-tag hid" v-if="d.hidden">{{ DEVICE_TEXT.hiddenTag }}</span>
        <span class="m-dv-tag warn noreport" v-if="d.reportTag">{{ d.reportTag }}</span>
        <span class="m-dv-tag warn blocked" v-if="blocked">{{ blockedText }}</span>
      </span>
      <fp-mark v-if="fp" :kind="fp.kind" :label="fp.label"></fp-mark>
      <slot name="action"><asn-button v-if="hasDetail" fixed class="m-dv-detail" :aria-label="DEVICE_TEXT.detailLabel(d.label)" @click="$emit('open', d.key)">{{ DEVICE_TEXT.detail }}</asn-button></slot>
    </li>`,
}

export const AsnListRow = {
  name: 'AsnListRow',
  props: { layout: { type: String, default: 'split' } },
  setup(props) {
    return { stack: useStack(props) }
  },
  template: `<li v-if="!stack" class="dv-row dv-plain"><span class="dv-row-go"><span class="dv-name"><slot></slot></span></span><slot name="action"></slot></li>
    <li v-else class="m-dv-row m-dv-plain"><span class="m-row-tx"><slot></slot></span><slot name="action"></slot></li>`,
}

export const AsnDeviceList = {
  name: 'AsnDeviceList',
  components: { AsnButton, AsnDeviceRow, AsnStatus },
  props: {
    devs: { type: Array, default: () => [] },
    layout: { type: String, default: 'split' },
    drag: { type: Object, default: () => ({ key: '', over: '', after: false }) },
    removed: { type: Object, default: () => ({ count: 0, items: [] }) },
    rowLine: { type: Function, default: () => '' },
    fpOf: { type: Function, default: () => null },
    blockedOf: { type: Function, default: () => false },
    blockedText: { type: String, default: '' },
    forgetBusy: { type: Boolean, default: false },
    forgetNote: { type: String, default: null },
    readError: { type: String, default: '' },
  },
  emits: ['open', 'drag-start', 'drag-over', 'drag-drop', 'drag-end', 'grip-down', 'grip-move', 'grip-up', 'grip-cancel', 'grip-key', 'restore', 'forget', 'retry'],
  setup(props) {
    return { stack: useStack(props), DEVICE_TEXT }
  },
  template: `<template v-if="!stack">
      <small v-if="!devs.length">{{ DEVICE_TEXT.empty }}</small>
      <ul class="dv-list" aria-label="設備" v-else>
        <asn-device-row v-for="d in devs" :key="d.key" layout="split" :d="d" :drag="drag" :line="rowLine(d)" :fp="fpOf(d)" :blocked="blockedOf(d)" :blocked-text="blockedText"
          @open="k => $emit('open', k)" @drag-start="(k, e) => $emit('drag-start', k, e)" @drag-over="(k, e) => $emit('drag-over', k, e)" @drag-drop="(k, e) => $emit('drag-drop', k, e)" @drag-end="$emit('drag-end')" @grip-key="(k, e) => $emit('grip-key', k, e)"></asn-device-row>
      </ul>
      <details class="dv-removed" v-if="removed.count || readError" :open="readError ? true : null">
        <summary>{{ DEVICE_TEXT.removedTitle(removed.count) }}</summary>
        <ul class="dv-removed-list">
          <li class="dv-removed-row" v-for="r in removed.items" :key="r.key" :data-removed="r.key">
            <span class="dv-row-go"><span class="dv-name">{{ r.label }}</span><small class="dv-sub" v-if="r.firstSeen">{{ DEVICE_TEXT.firstConnected(r.firstSeen) }}</small></span>
            <asn-button fixed v-if="r.kind === 'restore'" @click="$emit('restore', r)">{{ DEVICE_TEXT.restore }}</asn-button>
            <asn-button fixed v-else state="danger" :disabled="forgetBusy" @click="$emit('forget', r)">{{ DEVICE_TEXT.forget }}</asn-button>
          </li>
          <li class="dv-removed-row dv-removed-err" v-if="readError"><asn-status kind="unreadable" :text="readError" retry @retry="$emit('retry')"></asn-status></li>
        </ul>
      </details>
    </template>
    <template v-else>
      <p class="m-note" v-if="!devs.length">{{ DEVICE_TEXT.empty }}</p>
      <ul class="m-dv-list" aria-label="設備" v-else>
        <asn-device-row v-for="d in devs" :key="d.key" layout="stack" :d="d" :drag="drag" :line="rowLine(d)" :fp="fpOf(d)" :blocked="blockedOf(d)" :blocked-text="blockedText"
          @open="k => $emit('open', k)" @grip-down="(k, e) => $emit('grip-down', k, e)" @grip-move="e => $emit('grip-move', e)" @grip-up="e => $emit('grip-up', e)" @grip-cancel="e => $emit('grip-cancel', e)" @grip-key="(k, e) => $emit('grip-key', k, e)"></asn-device-row>
      </ul>
      <details class="m-dv-removed" v-if="removed.count || readError" :open="readError ? true : null">
        <summary>{{ DEVICE_TEXT.removedTitle(removed.count) }}</summary>
        <ul class="m-dv-removed-list">
          <li class="m-dv-removed-row" v-for="r in removed.items" :key="r.key" :data-removed="r.key">
            <span class="m-row-tx"><b>{{ r.label }}</b><small v-if="r.firstSeen">{{ DEVICE_TEXT.firstConnected(r.firstSeen) }}</small></span>
            <asn-button fixed v-if="r.kind === 'restore'" @click="$emit('restore', r)">{{ DEVICE_TEXT.restore }}</asn-button>
            <asn-button fixed v-else state="danger" :disabled="forgetBusy" @click="$emit('forget', r)">{{ DEVICE_TEXT.forget }}</asn-button>
          </li>
          <li class="m-dv-removed-row dv-removed-err" v-if="readError"><asn-status kind="unreadable" :text="readError" retry @retry="$emit('retry')"></asn-status></li>
        </ul>
        <p class="m-fine" v-if="forgetNote !== null && removed.items.some(r => r.kind === 'forget')">{{ forgetNote }}</p>
      </details>
    </template>`,
}
