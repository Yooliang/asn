import { INVITE_INPUT_HINT, INVITE_MENU_LABEL, INVITE_NOTE, PRIVACY_NOTE, SEED_MAX, GROUP_NAME_MAX, aiRowInfo } from './groups.mjs'
import { AsnActions, AsnButton, AsnHelp, AsnNote, AsnStatus } from '../core/ui-kit.mjs'
import { AsnDialog } from '../core/dialog.mjs'

const { computed, ref, watch, nextTick } = Vue
const TITLE = { create: '建立群組', invite: INVITE_MENU_LABEL, join: '加入群組', manage: '成員與設定' }

export const GroupSheet = {
  name: 'GroupSheet',
  components: { AsnActions, AsnButton, AsnDialog, AsnHelp, AsnNote, AsnStatus },
  props: { flow: { type: Object, required: true } },
  setup(props) {
    const s = props.flow.state
    const title = computed(() => (s.view === 'manage' && s.roomName ? `${s.roomName}：成員與設定` : TITLE[s.view] ?? ''))
    const fmtTime = t => (t ? new Date(t).toLocaleString('zh-TW', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '')
    const onSeed = ev => props.flow.setSeed(ev.target.value)
    const addHead = ref(null)
    watch(() => [s.view, s.focusAdd], ([view, focusAdd]) => {
      if (view === 'manage' && focusAdd) nextTick(() => addHead.value?.scrollIntoView({ block: 'start' }))
    })
    return { s, title, fmtTime, onSeed, addHead, aiRowInfo, INVITE_INPUT_HINT, INVITE_NOTE, PRIVACY_NOTE, SEED_MAX, GROUP_NAME_MAX }
  },
  template: `
<asn-dialog v-if="s.view" class="gs-panel" :title="title" @close="flow.close()">
    <div class="gs-body">

      <template v-if="s.view === 'create'">
        <label class="gs-field">群組名稱
          <input class="gs-input" v-model="s.name" :maxlength="GROUP_NAME_MAX" autocomplete="off" spellcheck="false" placeholder="例如：財務小組" @keydown.enter.prevent="flow.submitCreate()">
        </label>
        <fieldset class="gs-fs" v-if="s.choices.length">
          <legend>要帶進群組的我的夥伴（可以不選）</legend>
          <label class="gs-pick" v-for="c in s.choices" :key="c.key">
            <input type="checkbox" :checked="s.picks.includes(c.key)" @change="flow.togglePick(c.key)">
            <span class="gs-pick-name">{{ c.label }}</span><small class="gs-sub" v-if="aiRowInfo(c).device">{{ aiRowInfo(c).device }}</small><small class="gs-sub off" v-if="aiRowInfo(c).offline">{{ aiRowInfo(c).offlineText }}</small>
          </label>
        </fieldset>
        <asn-note v-else>名單上還沒有你的夥伴，先建立空群組也可以，之後再邀請別人或帶夥伴進來。</asn-note>
        <asn-note>{{ PRIVACY_NOTE }}</asn-note>
      </template>

      <template v-else-if="s.view === 'invite'">
        <template v-if="s.step === 'confirm'">
          <div class="gs-seedrow" v-if="s.target && s.target.type === 'friend'">
            <label class="gs-seed">讓對方看到最近
              <input class="gs-input gs-num" type="number" inputmode="numeric" min="0" :max="SEED_MAX" :value="s.seed" aria-label="讓對方看到最近幾則" @input="onSeed">則
            </label>
            <asn-help label="說明" :text="'原本的一對一對話不受影響；' + PRIVACY_NOTE"></asn-help>
          </div>
          <div class="gs-seedrow" v-else>
            <p class="gs-lead">{{ s.lead }}</p>
            <asn-help label="說明" :text="PRIVACY_NOTE"></asn-help>
          </div>
          <ol class="gs-seedlist" v-if="s.preview.length" aria-label="對方會看到的內容">
            <li v-for="(m, i) in s.preview" :key="i"><b>{{ m.who }}</b><span>{{ m.text }}</span></li>
          </ol>
          <asn-note v-else-if="s.target && s.target.type === 'friend' && s.seed > 0">這段對話在這台裝置上沒有可預覽的內容（對方看到的是雲端上最近的紀錄）。</asn-note>
        </template>
        <template v-else-if="s.step === 'link' && s.link">
          <p class="gs-lead">把這個{{ s.link.shareWhat }}傳給要邀請的人：</p>
          <input class="gs-input gs-link" readonly :value="s.link.share" :aria-label="'邀請' + (s.link.link ? '連結' : '碼')" @focus="$event.target.select()">
          <asn-note><b>{{ INVITE_NOTE }}</b>用掉就失效。<template v-if="s.link.expiresAt">到期：{{ fmtTime(s.link.expiresAt) }}。</template><template v-if="s.link.link">也可以直接傳邀請碼：<code class="gs-code">{{ s.link.code }}</code></template></asn-note>
        </template>
        <p class="gs-lead" v-else-if="s.step === 'revoked'">邀請已撤銷，這個邀請不能再用了。</p>
      </template>

      <template v-else-if="s.view === 'join'">
        <template v-if="s.step === 'input'">
          <label class="gs-field">邀請連結或邀請碼
            <input class="gs-input" v-model="s.input" autocomplete="off" autocapitalize="off" spellcheck="false" :placeholder="INVITE_INPUT_HINT" @keydown.enter.prevent="flow.lookup()">
          </label>
        </template>
        <template v-else-if="s.step === 'preview' && s.join">
          <p class="gs-lead">{{ s.join.lead }}</p>
          <asn-note v-if="s.join.expiresAt">邀請到期：{{ fmtTime(s.join.expiresAt) }}</asn-note>
          <asn-note>{{ PRIVACY_NOTE }}</asn-note>
        </template>
      </template>

      <template v-else-if="s.view === 'manage'">
        <template v-if="s.host">
          <label class="gs-field">群組名稱
            <input class="gs-input" v-model="s.newName" :maxlength="GROUP_NAME_MAX" autocomplete="off" spellcheck="false" @keydown.enter.prevent="flow.rename()">
          </label>
          <asn-actions><asn-button level="secondary" :disabled="s.busy || !flow.canRename()" :title="flow.canRename() ? null : '先把名稱改成別的（不能空白）'" @click="flow.rename()">改名</asn-button></asn-actions>
        </template>
        <h3 class="gs-h">真人</h3>
        <ul class="gs-members">
          <li v-for="m in s.members.filter(x => x.kind === 'human')" :key="m.ref"><span class="gs-av human" aria-hidden="true">{{ m.label.slice(0, 1) }}</span><span class="gs-name">{{ m.label }}</span><small class="gs-badge" v-if="m.host">主持人</small><small class="gs-badge" v-if="m.mine">你</small></li>
        </ul>
        <h3 class="gs-h">AI 夥伴</h3>
        <ul class="gs-members">
          <li v-for="m in s.members.filter(x => x.kind === 'ai')" :key="m.ref">
            <span class="gs-av ai" aria-hidden="true">{{ m.label.slice(0, 1) }}</span><span class="gs-name">{{ m.label }}</span>
            <template v-if="m.mine">
              <asn-button :disabled="s.busy" @click="flow.removeAi(m.ref)">移出</asn-button>
            </template>
          </li>
          <li class="gs-empty" v-if="!s.members.some(x => x.kind === 'ai')">還沒有 AI 夥伴。</li>
        </ul>
        <h3 class="gs-h" ref="addHead" :class="{ 'gs-focus': s.focusAdd }">加我的另一個 AI</h3>
        <ul class="gs-members">
          <li v-for="a in s.addable" :key="a.key"><span class="gs-av ai" aria-hidden="true">{{ a.label.slice(0, 1) }}</span><span class="gs-name">{{ a.label }}</span><small class="gs-sub" v-if="aiRowInfo(a).device">{{ aiRowInfo(a).device }}</small><small class="gs-sub off" v-if="aiRowInfo(a).offline">{{ aiRowInfo(a).offlineText }}</small><asn-button :disabled="s.busy" @click="flow.addAi(a.key)">帶進來</asn-button></li>
          <li class="gs-empty" v-if="!s.addable.length">你名下沒有其他夥伴可以帶進來。</li>
        </ul>
        <asn-note>{{ PRIVACY_NOTE }}</asn-note>
        <asn-status v-if="s.leaving" kind="warn" text="確定要退出這個群組嗎？你和你帶進來的夥伴都會一起退出。"></asn-status>
      </template>

      <asn-note v-if="s.note" role="status">{{ s.note }}</asn-note>
    </div>

    <asn-status class="gs-status" v-if="s.error" kind="fail" :text="s.error"></asn-status>
    <footer class="gs-foot">
      <template v-if="s.view === 'create'">
        <asn-button @click="flow.close()">取消</asn-button>
        <asn-button level="primary" :disabled="s.busy || !!flow.createProblem()" @click="flow.submitCreate()">{{ s.busy ? '建立中…' : '建立' }}</asn-button>
      </template>
      <template v-else-if="s.view === 'invite'">
        <template v-if="s.step === 'confirm'">
          <asn-button @click="flow.close()">取消</asn-button>
          <asn-button level="primary" :disabled="s.busy" @click="flow.confirmInvite()">{{ s.busy ? '產生中…' : '確認，產生邀請連結' }}</asn-button>
        </template>
        <template v-else-if="s.step === 'link'">
          <asn-button state="danger" :disabled="s.busy" @click="flow.revokeInvite()">撤銷這個邀請</asn-button>
          <asn-button level="primary" @click="flow.copyLink()">{{ s.copied ? '已複製' : '複製' }}</asn-button>
        </template>
        <asn-button level="primary" v-else @click="flow.close()">完成</asn-button>
      </template>
      <template v-else-if="s.view === 'join'">
        <asn-button @click="flow.close()">取消</asn-button>
        <asn-button level="primary" v-if="s.step === 'input'" :disabled="s.busy || !s.input.trim()" @click="flow.lookup()">{{ s.busy ? '查詢中…' : '查看邀請' }}</asn-button>
        <asn-button level="primary" v-else :disabled="s.busy" @click="flow.acceptInvite()">{{ s.busy ? '加入中…' : '加入群組' }}</asn-button>
      </template>
      <template v-else-if="s.view === 'manage'">
        <template v-if="s.leaving">
          <asn-button @click="flow.cancelLeave()">先不要</asn-button>
          <asn-button state="danger" :disabled="s.busy" @click="flow.leave()">退出群組</asn-button>
        </template>
        <template v-else>
          <asn-button state="danger" @click="flow.askLeave()">退出群組</asn-button>
          <asn-button level="primary" @click="flow.close()">完成</asn-button>
        </template>
      </template>
    </footer>
</asn-dialog>`,
}

export const ConfirmCards = {
  name: 'ConfirmCards',
  components: { AsnButton },
  props: { cards: { type: Array, default: () => [] }, busy: { type: Boolean, default: false } },
  emits: ['decide'],
  template: `
<div class="gc-list" v-if="cards.length" aria-label="待主持人確認的請求">
  <article class="gc-card" v-for="c in cards" :key="c.id" :class="'is-' + c.status">
    <div class="gc-top"><b class="gc-kind">{{ c.kindLabel }}</b><span class="gc-st">{{ c.statusText }}</span></div>
    <p class="gc-sum">{{ c.summary }}</p>
    <div class="gc-who">請求的夥伴：{{ c.requester }}</div>
    <div class="gc-act" v-if="c.canDecide">
      <asn-button :disabled="busy" @click="$emit('decide', c.id, false)">拒絕</asn-button>
      <asn-button level="primary" :disabled="busy" @click="$emit('decide', c.id, true)">同意</asn-button>
    </div>
    <div class="gc-wait" v-else-if="c.status === 'pending'">要由主持人確認，確認前這位夥伴不會執行。</div>
  </article>
</div>`,
}