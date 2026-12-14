// 「雲端代理」頁共用元件 AsnCloudPanel（#1763 C6，規格 U8）：電腦設定（lib/account/cloud-invite.mjs 的 CloudInvitePanel）與手機設定（m.html）都用這一個。
// 這個元件只負責畫與發事件：不碰 Tauri、不存任何東西、不碰剪貼簿。所有行為（建立、複製、撤銷、剪貼簿 60 秒清除、離開前詢問…）仍在各殼自己的邏輯裡：
//   電腦＝lib/account/cloud-invite.mjs 的 setup；手機＝lib/mobile/mobile-cloud.mjs 的 createMobileCloud。這一張不改任何行為，也沒有新增任何顯示、記錄或傳送金鑰的路徑。
// 金鑰規矩（照原樣，這裡只是畫出來）：金鑰只存在殼的記憶體（st.created.key），這裡只在「已建立」那一段畫成唯讀欄位，預設遮住（password），按「顯示」才看得到；
// 按「完成」或離開，殼就把 st.created 丟掉，這個元件就不再畫金鑰。撤銷是兩段式：第一次按只把 st.confirmId 設成那一列，畫面變成「確認撤銷」；第二次才發 revoke。
// 資料用 st（殼傳進來的狀態物件，欄位名稱兩邊一致）：signedIn、msg、rows、busy、stage（list｜form｜created）、created、reveal、copiedKey、copiedInvite、clipNote、
// name、approveForm、code、hostName、hostId、approved、renameId、renameName、confirmId。勾選與輸入用 v-model 直接寫回 st（跟搬家前一樣）。
// 版面照殼的 data-layout（shells/platform-attrs.mjs）：split＝電腦（設定卡、說明用 small）、stack＝手機（卡片、說明用段落、文字取自殼傳進來的 text）。
// 這一張只搬不改：兩種版面的標籤、順序、字都跟搬家前逐字相同；樣式沿用原本的 class（style.css、mobile.css），沒有新增或刪除 CSS。
import { AsnButton, AsnActions } from '../lib/core/ui-kit.mjs'
import { useLayout } from './layout.mjs'

export const CLOUD_LAYOUTS = Object.freeze(['split', 'stack'])

export const AsnCloudPanel = {
  name: 'AsnCloudPanel',
  components: { AsnButton, AsnActions },
  props: {
    st: { type: Object, required: true },
    layout: { type: String, default: 'split' },
    joined: { type: Boolean, default: false },
    copyNote: { type: String, default: '' },
    inviteNote: { type: String, default: '' },
    text: { type: Object, default: () => ({}) },
  },
  emits: ['open-form', 'cancel-form', 'create', 'copy-key', 'copy-invite', 'done', 'revoke', 'open-rename', 'cancel-rename', 'rename', 'open-approve', 'cancel-approve', 'approve', 'press', 'unpress', 'look'],
  setup(props) {
    return useLayout(props)
  },
  template: `<section v-if="!stack" class="set-card cloud-set asn-cloud-card" :class="lay" aria-label="雲端代理">
      <header class="vendor-h"><b>雲端代理</b><small>讓跑在雲端的 AI 代理加入 ASN</small></header>
      <small v-if="st.signedIn === false">請先在「個人」登入，才能邀請雲端代理。</small>
      <template v-else>
        <div v-if="st.stage === 'created' && st.created" class="cloud-created">
          <b>已建立「{{ st.created.name }}」</b>
          <p class="cloud-step">第一步：把金鑰設到代理的平台</p>
          <div class="cloud-key">
            <input class="set-code" readonly :type="st.reveal ? 'text' : 'password'" :value="st.created.key" aria-label="金鑰" autocomplete="off" spellcheck="false">
            <asn-button @click="st.reveal = !st.reveal">{{ st.reveal ? '隱藏' : '顯示' }}</asn-button>
            <asn-button @click="$emit('copy-key')">{{ st.copiedKey ? '已複製金鑰' : '複製金鑰' }}</asn-button>
          </div>
          <small>{{ copyNote }}</small>
          <p class="cloud-step">第二步：把說明貼給代理</p>
          <div class="av-btns"><asn-button @click="$emit('copy-invite')">{{ st.copiedInvite ? '已複製說明' : '複製給代理的說明' }}</asn-button></div>
          <small>{{ inviteNote }}</small>
          <p class="cloud-step">第三步：等代理上線</p>
          <small role="status">{{ joined ? '「' + st.created.name + '」已加入。' : '等待中…代理照說明做完、連上來後，這裡會顯示已加入。' }}</small>
          <div class="av-btns"><asn-button level="primary" @click="$emit('done')">完成（關掉後看不到金鑰）</asn-button></div>
        </div>
        <div v-else-if="st.stage === 'form'" class="cloud-form">
          <label>代理的名字
            <input class="set-sel" type="text" v-model="st.name" maxlength="40" aria-label="代理的名字" @keydown.enter.prevent="$emit('create')">
          </label>
          <small>這會顯示在好友名單上，例如 小真。</small>
          <asn-actions>
            <asn-button :disabled="st.busy" @click="$emit('cancel-form')">取消</asn-button>
            <asn-button level="primary" :disabled="st.busy" @click="$emit('create')">建立</asn-button>
          </asn-actions>
        </div>
        <div v-else class="av-btns"><asn-button :disabled="st.busy" @click="$emit('open-form')">邀請雲端代理</asn-button></div>
        <div v-if="st.approveForm" class="cloud-form" :class="{ 'av-hold': st.checking }">
          <label>主機上顯示的設備碼
            <input class="set-sel" type="text" v-model="st.code" maxlength="12" placeholder="ABCD-2345" aria-label="設備碼" autocomplete="off" spellcheck="false" @change="$emit('look')" @keydown.enter.prevent="$emit('look')">
          </label>
          <small v-if="st.reqText" role="status">{{ st.reqText }}</small>
          <small v-if="st.confirmText">{{ st.confirmText }}</small>
          <small v-if="st.replaceText" role="alert">{{ st.replaceText }}</small>
          <label v-if="!st.bindMode">主機的名字
            <input class="set-sel" type="text" v-model="st.hostName" maxlength="40" aria-label="主機的名字" @keydown.enter.prevent="$emit('approve', $event)">
          </label>
          <label v-if="!st.bindMode">節點代號（可留空，系統自動取）
            <input class="set-sel" type="text" v-model="st.hostId" maxlength="32" aria-label="節點代號" autocomplete="off" spellcheck="false" @keydown.enter.prevent="$emit('approve', $event)">
          </label>
          <asn-actions>
            <asn-button :disabled="st.busy" @click="$emit('cancel-approve')">取消</asn-button>
            <asn-button v-if="!st.unknown" level="primary" :disabled="st.busy" @pointerdown="$emit('press')" @pointercancel="$emit('unpress', $event)" @click="$emit('approve')">{{ st.approveLabel || '核准' }}</asn-button>
          </asn-actions>
        </div>
        <div v-else class="av-btns"><asn-button :disabled="st.busy" @click="$emit('open-approve')">輸入設備碼核准主機</asn-button></div>
        <small v-if="st.approved" role="status">{{ st.approved }}</small>
        <ul class="acct-list" v-if="st.rows.length" aria-label="已加入的雲端代理">
          <li v-for="r in st.rows" :key="r.id">
            <span class="acct-txt"><span class="acct-name">{{ r.name }}<em v-if="r.state === 'online'">在線</em></span><small :title="r.title">{{ r.status }}</small></span>
            <asn-button :disabled="st.busy" @click="$emit('open-rename', r.id)">改名</asn-button>
            <asn-button state="danger" :disabled="st.busy" @click="$emit('revoke', r.id)">{{ st.confirmId === r.id ? '確認撤銷' : '撤銷' }}</asn-button>
          </li>
        </ul>
        <small v-else-if="st.signedIn">還沒有邀請過雲端代理。</small>
        <div v-if="st.renameId" class="cloud-form">
          <label>設備名
            <input class="set-sel" type="text" v-model="st.renameName" maxlength="40" aria-label="設備名" @keydown.enter.prevent="$emit('rename')">
          </label>
          <small>只改設備名，代理底下 bot 的名字不會變。</small>
          <asn-actions>
            <asn-button :disabled="st.busy" @click="$emit('cancel-rename')">取消</asn-button>
            <asn-button level="primary" :disabled="st.busy" @click="$emit('rename')">儲存</asn-button>
          </asn-actions>
        </div>
        <small v-if="st.confirmId">撤銷後，這個代理的金鑰立刻失效，好友名單上也會消失。</small>
        <small role="status">{{ st.msg }}</small>
      </template>
    </section>
    <div v-else class="m-card m-form m-cloud asn-cloud-card" :class="lay" :aria-label="text.title">
      <p class="m-note" v-if="st.signedIn === false">{{ text.needLogin }}</p>
      <p class="m-note" v-else-if="st.signedIn === null">{{ st.msg || text.loading }}</p>
      <template v-else>
        <div class="m-cloud-created" v-if="st.stage === 'created' && st.created">
          <b>{{ text.created(st.created.name) }}</b>
          <p class="m-cloud-step">{{ text.step1 }}</p>
          <input class="set-input m-cloud-key" readonly :type="st.reveal ? 'text' : 'password'" :value="st.created.key" aria-label="金鑰" autocomplete="off" autocapitalize="off" spellcheck="false">
          <div class="m-cloud-btns">
            <asn-button @click="st.reveal = !st.reveal">{{ st.reveal ? text.hide : text.show }}</asn-button>
            <asn-button @click="$emit('copy-key')">{{ st.copiedKey ? text.copiedKey : text.copyKey }}</asn-button>
          </div>
          <p class="m-fine">{{ copyNote }}</p>
          <p class="m-fine">{{ text.clipNote }}</p>
          <p class="m-fine" v-if="st.clipNote" role="status">{{ st.clipNote }}</p>
          <p class="m-cloud-step">{{ text.step2 }}</p>
          <div class="m-cloud-btns"><asn-button @click="$emit('copy-invite')">{{ st.copiedInvite ? text.copiedInvite : text.copyInvite }}</asn-button></div>
          <p class="m-fine">{{ inviteNote }}</p>
          <p class="m-cloud-step">{{ text.step3 }}</p>
          <p class="m-fine" role="status">{{ joined ? text.joined(st.created.name) : text.waiting }}</p>
          <div class="m-cloud-btns"><asn-button level="primary" @click="$emit('done')">{{ text.done }}</asn-button></div>
        </div>
        <div class="m-cloud-form" v-else-if="st.stage === 'form'">
          <label>{{ text.nameLabel }}<input class="set-input" v-model="st.name" maxlength="40" enterkeyhint="done" :aria-label="text.nameLabel" @keydown.enter.prevent="$emit('create')"></label>
          <p class="m-fine">{{ text.nameHint }}</p>
          <asn-actions>
            <asn-button :disabled="st.busy" @click="$emit('cancel-form')">{{ text.cancel }}</asn-button>
            <asn-button level="primary" :disabled="st.busy" @click="$emit('create')">{{ text.create }}</asn-button>
          </asn-actions>
        </div>
        <template v-else>
          <div class="m-cloud-btns"><asn-button :disabled="st.busy" @click="$emit('open-form')">{{ text.invite }}</asn-button></div>
          <div class="m-cloud-form" :class="{ 'av-hold': st.checking }" v-if="st.approveForm">
            <b>{{ text.approveTitle }}</b>
            <label>{{ text.approveCode }}<input class="set-input" v-model="st.code" maxlength="12" placeholder="ABCD-2345" autocomplete="off" autocapitalize="characters" spellcheck="false" :aria-label="text.approveCode" @change="$emit('look')" @keydown.enter.prevent="$emit('look')"></label>
            <p class="m-fine" v-if="st.reqText" role="status">{{ st.reqText }}</p>
            <p class="m-fine" v-if="st.confirmText">{{ st.confirmText }}</p>
            <p class="m-fine" v-if="st.replaceText" role="alert">{{ st.replaceText }}</p>
            <label v-if="!st.bindMode">{{ text.approveName }}<input class="set-input" v-model="st.hostName" maxlength="40" :aria-label="text.approveName"></label>
            <label v-if="!st.bindMode">{{ text.approveId }}<input class="set-input" v-model="st.hostId" maxlength="32" autocomplete="off" autocapitalize="off" spellcheck="false" :aria-label="text.approveId"></label>
            <asn-actions>
              <asn-button :disabled="st.busy" @click="$emit('cancel-approve')">{{ text.cancel }}</asn-button>
              <asn-button v-if="!st.unknown" level="primary" :disabled="st.busy" @pointerdown="$emit('press')" @pointercancel="$emit('unpress', $event)" @click="$emit('approve')">{{ st.approveLabel || text.approveGo }}</asn-button>
            </asn-actions>
          </div>
          <div class="m-cloud-btns" v-else><asn-button :disabled="st.busy" @click="$emit('open-approve')">{{ text.approveBtn }}</asn-button></div>
          <p class="m-fine" v-if="st.approved" role="status">{{ st.approved }}</p>
          <ul class="m-cloud-list" v-if="st.rows.length" :aria-label="text.title">
            <li v-for="r in st.rows" :key="r.id">
              <span class="m-cloud-tx"><b>{{ r.name }}<em v-if="r.state === 'online'">在線</em></b><small :title="r.title">{{ r.status }}</small></span>
              <asn-button :disabled="st.busy" @click="$emit('open-rename', r.id)">{{ text.rename }}</asn-button>
              <asn-button state="danger" :disabled="st.busy" @click="$emit('revoke', r.id)">{{ st.confirmId === r.id ? text.revokeSure : text.revoke }}</asn-button>
            </li>
          </ul>
          <p class="m-fine" v-else>{{ text.empty }}</p>
          <div class="m-cloud-form" v-if="st.renameId">
            <label>{{ text.rename }}<input class="set-input" v-model="st.renameName" maxlength="40" enterkeyhint="done" :aria-label="text.rename" @keydown.enter.prevent="$emit('rename')"></label>
            <p class="m-fine">{{ text.renameNote }}</p>
            <asn-actions>
              <asn-button :disabled="st.busy" @click="$emit('cancel-rename')">{{ text.cancel }}</asn-button>
              <asn-button level="primary" :disabled="st.busy" @click="$emit('rename')">{{ text.renameSave }}</asn-button>
            </asn-actions>
          </div>
          <p class="m-fine" v-if="st.confirmId">{{ text.revokeNote }}</p>
          <p class="m-fine">{{ text.lostKey }}</p>
        </template>
      </template>
      <p class="m-err" v-if="st.msg" role="status">{{ st.msg }}</p>
    </div>`,
}
