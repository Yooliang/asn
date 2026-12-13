// 設定頁「帳號」分類裡的「雲端代理」區塊：邀請雲端代理、已加入的清單、撤銷。
// 自己呼叫 Rust 指令（登入憑證在 Rust 端；不經名單樞紐的設定快照），整合模式與分離視窗共用。
// 這個檔在 node 也要能載入（測試），所以 Vue 與 Tauri 只在元件 setup 裡才取用。
// 畫面在共用元件 AsnCloudPanel（parts/cloud-panel.mjs，#1763 C6）：這個檔只管邏輯，把狀態組成 st 傳給它、接它發的事件。
//
// 金鑰規矩：新金鑰只存在這個元件的記憶體（created.key），只顯示一次——按「完成」、換到別的設定分類、關掉視窗都會丟掉；
// 不寫本機偏好、不寫檔、不送進任何記錄。給代理的說明（created.invite）不含金鑰，可以放心貼給代理。
import { AsnCloudPanel } from '../../parts/cloud-panel.mjs'
import { ATTRS_DESKTOP } from '../../shells/platform-attrs.mjs'
import { authApi, cloudApi } from '../core/tauri.mjs'
import { msgOf } from '../notice/plain-errors.mjs'

export const CLOUD_KEY_REPORT = 'asnCloudKeyReport'

export const DEFAULT_NAME = '雲端代理'
export const POLL_MS = 20000
export const KEY_ENV = 'ASN_RELAY_KEY'

export function startCloudPoll({ load, screen = null, ms = POLL_MS, every = setInterval, cancel = clearInterval }) {
  let missed = false, stopped = false
  const id = every(async () => {
    missed = false
    if (screen) {
      await screen.refresh?.()
      if (stopped) return
      if (!screen.visible()) { missed = true; return }
    }
    void load()
  }, ms)
  const off = screen?.onVisibility(() => {
    if (stopped || !missed || !screen.visible()) return
    missed = false
    void load()
  })
  return () => { stopped = true; cancel(id); if (typeof off === 'function') off() }
}

/** 雲端代理面板的錯誤字（電腦與手機共用）：有訊息照原文，什麼都沒有給一句通用的 */
export const cloudErrorText = e => msgOf(e).trim() || '沒有成功，請再試一次'

// 名稱：去前後空白，1～40 字、不含控制字元；不合格回 ''
export function cleanName(raw) {
  const s = String(raw ?? '').trim()
  const n = [...s].length
  return n >= 1 && n <= 40 && !/[\u0000-\u001f\u007f-\u009f]/.test(s) ? s : ''
}

// 「多久以前」：未滿 1 分鐘、N 分鐘、N 小時、N 天
export function agoText(iso, now = Date.now()) {
  const t = Date.parse(iso ?? '')
  if (!Number.isFinite(t)) return ''
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 60) return '不到 1 分鐘前'
  if (s < 3600) return `${Math.floor(s / 60)} 分鐘前`
  if (s < 86400) return `${Math.floor(s / 3600)} 小時前`
  return `${Math.floor(s / 86400)} 天前`
}

// 清單的一列：從來沒上線過＝等代理上線；5 分鐘內有呼叫＝在線；其餘＝離線（最後上線時間）
export function rowView(n, now = Date.now()) {
  const name = typeof n?.name === 'string' && n.name ? n.name : DEFAULT_NAME
  if (!n?.last_seen_at) return { id: n?.id ?? '', name, state: 'waiting', status: '等代理上線', title: '代理還沒有用金鑰連上來' }
  if (n.online === true) return { id: n.id, name, state: 'online', status: '在線', title: '' }
  const ago = agoText(n.last_seen_at, now)
  return { id: n.id, name, state: 'offline', status: ago ? `離線，最後上線：${ago}` : '離線', title: '' }
}

// 後台回應 → 清單（格式不對的列丟掉）
export function rowsFromList(res, now = Date.now()) {
  return (Array.isArray(res?.nodes) ? res.nodes : []).filter(n => n && typeof n.id === 'string' && n.id).map(n => rowView(n, now))
}

// 剛建立的代理：清單裡已經有人用金鑰連上來了＝「已加入」
export const joined = (rows, id) => rows.some(r => r.id === id && r.state !== 'waiting')

export const COPY_NOTE = '金鑰只會顯示這一次，關掉就再也看不到。請貼到代理平台的「秘密環境變數」，名稱是 ' + KEY_ENV + '，不要貼進聊天。'
export const INVITE_NOTE = '這段說明沒有金鑰，只有公開資訊，可以直接貼給代理。'

export const CloudInvitePanel = {
  components: { AsnCloudPanel },
  props: { layout: { type: String, default: ATTRS_DESKTOP.layout }, screen: { type: Object, default: null }, text: { type: Object, default: () => ({}) } },
  setup(props) {
    const { ref, computed, reactive, onMounted, onUnmounted, watch, inject } = globalThis.Vue
    const signedIn = ref(null)          // null＝還沒問到
    const rows = ref([]), busy = ref(false), msg = ref('')
    const form = ref(false), name = ref(DEFAULT_NAME)
    const created = ref(null)            // { id, name, key, invite } —— 只在記憶體，按「完成」就丟
    const reveal = ref(false), copiedKey = ref(false), copiedInvite = ref(false)
    const confirmId = ref('')
    let stopPoll = null
    const errText = cloudErrorText
    const refresh = async () => {
      try {
        const st = await authApi.status()
        signedIn.value = st?.signed_in === true
        rows.value = signedIn.value ? rowsFromList(await cloudApi.list()) : []
      } catch (e) { if (signedIn.value) msg.value = errText(e) }
    }
    const create = async () => {
      if (busy.value) return
      const n = cleanName(name.value)
      if (!n) { msg.value = '請輸入代理的名字（1 到 40 個字）'; return }
      busy.value = true; msg.value = ''
      try {
        created.value = await cloudApi.create(n)
        form.value = false; reveal.value = false; copiedKey.value = false; copiedInvite.value = false
        await refresh()
      } catch (e) { msg.value = errText(e) } finally { busy.value = false }
    }
    const copy = async (text, flag) => {
      try { await navigator.clipboard.writeText(text); flag.value = true } catch { msg.value = '複製沒有成功，請手動選取後複製' }
    }
    const copyKey = () => { if (created.value?.key) copy(created.value.key, copiedKey) }
    const copyInvite = () => { if (created.value?.invite) copy(created.value.invite, copiedInvite) }
    const done = () => { created.value = null; reveal.value = false; copiedKey.value = false; copiedInvite.value = false }
    const revoke = async id => {
      if (busy.value) return
      if (confirmId.value !== id) { confirmId.value = id; return }
      busy.value = true; msg.value = ''
      try {
        await cloudApi.revoke(id)
        if (created.value?.id === id) done()
        confirmId.value = ''
        msg.value = '已撤銷，這個代理的金鑰立刻失效。'
        await refresh()
      } catch (e) { msg.value = errText(e) } finally { busy.value = false }
    }
    const renameId = ref(''), renameName = ref('')
    const openRename = id => { const r = rows.value.find(x => x.id === id); msg.value = ''; renameId.value = id; renameName.value = r?.name ?? '' }
    const cancelRename = () => { renameId.value = ''; renameName.value = '' }
    const rename = async () => {
      if (busy.value || !renameId.value) return
      const n = cleanName(renameName.value)
      if (!n) { msg.value = '請輸入設備名（1 到 40 個字）'; return }
      busy.value = true; msg.value = ''
      try {
        await cloudApi.rename(renameId.value, n)
        renameId.value = ''; renameName.value = ''
        msg.value = '已改名。'
        await refresh()
      } catch (e) { msg.value = errText(e) } finally { busy.value = false }
    }
    // 核准無畫面主機：主機上跑 asn-bridge login 會印出短碼；這裡輸入短碼、替主機取名。金鑰不經過這裡（主機自己輪詢拿）
    const approveForm = ref(false), code = ref(''), hostName = ref(''), hostId = ref(''), approved = ref('')
    const approve = async () => {
      if (busy.value) return
      const n = cleanName(hostName.value)
      if (!n) { msg.value = '請輸入這台主機的名字（1 到 40 個字）'; return }
      if (!code.value.trim()) { msg.value = '請輸入主機上顯示的設備碼'; return }
      busy.value = true; msg.value = ''; approved.value = ''
      try {
        const r = await cloudApi.approve(code.value, n, hostId.value.trim())
        approved.value = '已核准「' + (r?.name || n) + '」（' + (r?.id || '') + '），主機會自動拿到金鑰，不用再貼任何東西。'
        approveForm.value = false; code.value = ''; hostName.value = ''; hostId.value = ''
      } catch (e) { msg.value = errText(e) } finally { busy.value = false }
    }
    const openForm = () => { form.value = true }
    const cancelForm = () => { form.value = false }
    const openApprove = () => { approveForm.value = true; approved.value = '' }
    const cancelApprove = () => { approveForm.value = false }
    const justJoined = computed(() => !!created.value && joined(rows.value, created.value.id))
    // 交給共用元件畫的狀態：欄位名稱跟手機一致；stage 由 created／form 算出來（有金鑰優先，跟搬家前的 v-if 順序相同）
    const st = reactive({ signedIn, rows, busy, msg, stage: computed(() => (created.value ? 'created' : form.value ? 'form' : 'list')), created, reveal, copiedKey, copiedInvite, name, approveForm, code, hostName, hostId, approved, renameId, renameName, confirmId })
    onMounted(() => { refresh(); stopPoll = startCloudPoll({ load: refresh, screen: props.screen }) })
    const reportKey = inject(CLOUD_KEY_REPORT, null)
    watch(created, c => { reportKey?.(!!c) })
    onUnmounted(() => { stopPoll?.(); created.value = null; reportKey?.(false) })
    const layout = computed(() => (props.layout === 'stack' ? 'stack' : 'split'))
    const text = computed(() => (layout.value === 'stack' ? props.text : {}))
    return { st, layout, text, signedIn, rows, busy, msg, form, name, created, reveal, copiedKey, copiedInvite, confirmId, justJoined, COPY_NOTE, INVITE_NOTE, create, copyKey, copyInvite, done, revoke, openForm, cancelForm, renameId, renameName, openRename, cancelRename, rename, approveForm, code, hostName, hostId, approved, openApprove, cancelApprove, approve }
  },
  template: `<asn-cloud-panel :layout="layout" :st="st" :text="text" :joined="justJoined" :copy-note="COPY_NOTE" :invite-note="INVITE_NOTE" @open-form="openForm" @cancel-form="cancelForm" @create="create" @copy-key="copyKey" @copy-invite="copyInvite" @done="done" @revoke="revoke" @open-rename="openRename" @cancel-rename="cancelRename" @rename="rename" @open-approve="openApprove" @cancel-approve="cancelApprove" @approve="approve"></asn-cloud-panel>`,
}
