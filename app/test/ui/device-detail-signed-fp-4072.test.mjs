import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnDeviceDetail } from '../../ui/parts/device-detail.mjs'
import { DEVICE_DETAIL_TEXT } from '../../ui/lib/device/device-order.mjs'
import { mountComponent } from '../helpers/render.mjs'

const dev = { key: 'M1', name: '手機', title: '手機', phone: true, self: false, online: true, identity: { title: '手機' }, buddies: [], tasks: [] }
const signed = { node: 'M1', name: '手機', label: '手機', fingerprint: '', signed: true, confirmed: true, firstSeenMs: 1, firstSeen: '2026/1/1' }
const headings = m => m.findAll('h4.m-dv-sech').map(h => h.textContent.trim())
const show = props => mountComponent(AsnDeviceDetail, { dev, layout: 'stack', ...props })

test('#4072 電腦版：有本人證明的設備沒有指紋可給看，不留空的指紋標題', () => {
  const m = show({ known: signed, knownSt: { peers: [], busy: false, error: '' } })
  try { assert.ok(!headings(m).includes(DEVICE_DETAIL_TEXT.fingerprint), headings(m).join('、')) } finally { m.unmount() }
})

test('#4072 手機版與沒有本人證明的設備：指紋標題照舊', () => {
  const phone = show({ known: signed })
  const desk = show({ known: { ...signed, signed: false, fingerprint: 'a'.repeat(32) }, knownSt: { peers: [], busy: false, error: '' } })
  try {
    assert.ok(headings(phone).includes(DEVICE_DETAIL_TEXT.fingerprint))
    assert.ok(headings(desk).includes(DEVICE_DETAIL_TEXT.fingerprint))
  } finally { phone.unmount(); desk.unmount() }
})
