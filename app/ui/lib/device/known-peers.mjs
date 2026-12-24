import { t } from '../i18n/t.mjs'
import { KNOWN_PEER_FAILED_TEXT } from '../notice/plain-errors.mjs'
import { displayDeviceName, unnamedLabelOf } from './device-known.mjs'
// 設定頁「認得的電腦」（#597 別台看畫面，0.2.8 改版：不再手動配對）。判斷都在 Rust（device_id.rs），這裡只整理要顯示的東西。
// 兩台第一次連線時各自記住對方的設備金鑰；之後金鑰換了就拒絕並通知本人。這裡只能看、只能「忘記」，不能新增。
export const clean = (s, n = 80) => String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, ' ').slice(0, n)

export const NAME_MAX = 40

// 提示句裡的設備名：有名字寫「X」，沒有就寫「這台設備」
const nameOf = label => { const n = String(label ?? '').trim(); return n ? t('common.quoted', { item: n }) : t('notice.inbox_watch.part_self') }

/** 這台是不是被擋下（同一個代號換了金鑰、指紋對不上）：只看紀錄上的 blocked 旗標，電腦手機同一個判斷 */
export const isBlockedPeer = peer => peer?.blocked === true

export const TEXT = {
  get title() { return t('known_peers.title') },
  get lead() { return t('known_peers.lead') },
  get none() { return t('known_peers.none') },
  get forgetTitle() { return t('known_peers.forget_title') },
  get forgetYes() { return t('known_peers.forget_yes') },
  get forgetCancel() { return t('common.cancel') },
  // 忘記前的確認句：沒名字就不寫名字、沒指紋就不寫括號（指紋取畫面上分組顯示的前兩組）
  forgetConfirm: (label, fp) => {
    const name = String(label ?? '').trim()
    const g = String(fp ?? '').replace(/\s+/g, '').slice(0, 8).replace(/(.{4})(?=.)/, '$1 ')
    return t('known_peers.forget_confirm', { who: name ? t('common.quoted', { item: name }) : t('notice.inbox_watch.part_self'), fp: g ? t('known_peers.fp_suffix', { fp: g }) : '' })
  },
  forgetSignedConfirm: label => t('known_peers.forget_signed_confirm', { who: nameOf(label) }),
  get ownFpToggle() { return t('known_peers.own_fp_toggle') },
  get trustKind() { return t('known_peers.trust_kind') },
  get forgottenNote() { return t('known_peers.forgotten_note') },
  get restore() { return t('known_peers.restore') },
  get reaccept() { return t('known_peers.reaccept') },
  get reacceptTitle() { return t('known_peers.reaccept_title') },
  get reacceptYes() { return t('known_peers.reaccept_yes') },
  reacceptNotice: label => t('known_peers.reaccept_notice', { who: nameOf(label) }),
  reacceptConfirm: label => t('known_peers.reaccept_confirm', { who: nameOf(label) }),
  get blockedTag() { return t('known_peers.blocked_tag') },
  get listUnreadable() { return t('known_peers.list_unreadable') },
  forgetFailed: label => t('known_peers.forget_failed', { who: nameOf(label) }),
  firstSeen: time => t('known_peers.first_seen', { time }),
  get fingerprint() { return t('known_peers.fingerprint') },
  ownFp: fp => t('known_peers.own_fp', { fp: groupFp(fp) }),
  get loginOk() { return t('known_peers.login_ok') },
  get loginOkWarn() { return t('known_peers.login_ok_warn') },
}

const BROKEN_RECORD = '紀錄壞了'
/** 給人核對的完整指紋：每 4 個字一組（和手機上顯示的一樣） */
export const groupFp = fp => String(fp ?? '').replace(/\s+/g, '').match(/.{1,4}/g)?.join(' ') ?? ''

export function errorText(e) {
  const s = String(e?.message ?? e ?? '')
  if (s.includes(BROKEN_RECORD)) return t('known_peers.broken')
  return KNOWN_PEER_FAILED_TEXT
}

export function createForgetConfirm({ box, forget }) {
  return {
    ask: rec => { if (rec?.id) box.value = { id: rec.id, text: rec.signed ? TEXT.forgetSignedConfirm(rec.label) : TEXT.forgetConfirm(rec.label, rec.fingerprint), title: TEXT.forgetTitle, yes: TEXT.forgetYes } },
    askReaccept: rec => { if (rec?.id) box.value = { id: rec.id, text: TEXT.reacceptConfirm(rec.label), title: TEXT.reacceptTitle, yes: TEXT.reacceptYes } },
    yes: () => { const r = box.value; box.value = null; if (r) forget(r.id) },
    no: () => { box.value = null },
  }
}

/** Rust 回的列表 → 畫面。欄位壞掉的丟掉 */
export function normalizeView(raw) {
  const arr = v => (Array.isArray(v) ? v : [])
  return {
    peers: arr(raw?.peers).filter(p => typeof p?.node === 'string' && p.node).map(p => ({
      node: p.node,
      name: clean(p.name, NAME_MAX).trim(),
      label: displayDeviceName(clean(p.name, NAME_MAX)) || unnamedLabelOf(p.node),
      fingerprint: clean(p.fingerprint, 32),
      loginOk: p.login_ok === true,
      ...(p.blocked === true ? { blocked: true } : {}),
      ...(p.signed === true ? { signed: true } : {}),
      firstSeenMs: Number.isFinite(p.first_seen_ms) && p.first_seen_ms > 0 ? p.first_seen_ms : 0,
      firstSeen: Number.isFinite(p.first_seen_ms) && p.first_seen_ms > 0 ? new Date(p.first_seen_ms).toLocaleString('zh-TW', { hour12: false }) : '',
    })),
    ...(forgottenNodes(raw).length ? { forgotten: forgottenNodes(raw) } : {}),
  }
}

export const forgottenNodes = raw => (Array.isArray(raw?.forgotten) ? raw.forgotten.filter(n => typeof n === 'string' && n) : [])

export const isForgottenDevice = (dev, record, forgotten) => Boolean(dev?.key) && !dev.self && !record && Array.isArray(forgotten) && forgotten.includes(dev.key)
