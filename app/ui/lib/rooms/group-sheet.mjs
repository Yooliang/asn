import { ASK_CARDS_LABEL, EXEC_CARDS_LABEL, INVITE_CARDS_BLANK, INVITE_CARDS_HINT, INVITE_CARDS_LABEL, inviteCardsProblem, inviteCardsSum, inviteCardsText, AI_NOTE_HINT, AI_NOTE_LABEL, AI_NOTE_MAX, AI_NOTE_PLACEHOLDER, AI_NOTE_TOO_LONG, INVITE_CONSENT_NEEDED, INVITE_CONSENT_TEXT, INVITE_COPIED, INVITE_COPY, INVITE_DONE, INVITE_SPENT, INVITE_FOR_ASN, INVITE_FOR_LINE, INVITE_INPUT_HINT, INVITE_LINE_UNAVAILABLE, INVITE_MENU_LABEL, INVITE_LINE_TEXT, GROUP_MADE_TEXT, INVITE_NOTE, INVITE_USED_UP, MEMBER_NOTE_TEXT, MEMBER_REMOVE_TEXT, PRIVACY_NOTE, SEED_MAX, GROUP_NAME_MAX, aiRowInfo, inviteLinkLead, inviteNoteLength } from './groups.mjs'
import { AsnActions, AsnButton, AsnConfirm, AsnHelp, AsnNote, AsnStatus } from '../core/ui-kit.mjs'
import { AsnDialog } from '../core/dialog.mjs'
import { AsnToggle } from '../../parts/setting-parts.mjs'
import { CARD_GRANT, CARD_GRANT_NOTE, CARD_KIND_TEXT, CARD_MODE_TEXT, CARDS_FOR_YOUR_AI, cardRowText, grantProblem, grantTitle, shownCount } from './member-cards.mjs'
import { cardRoomText } from './card-limit.mjs'
import { initial } from '../chat/text.mjs'
import { LineIcon } from '../chat/line-icons.mjs'
import { InvitePreview, inviteTime } from './invite-preview.mjs'

const { computed, reactive, ref, watch, nextTick } = Vue
const TITLE = { create: '建立群組', invite: INVITE_MENU_LABEL, join: '加入群組', manage: '成員與設定' }

export const GroupSheet = {
  name: 'GroupSheet',
  components: { AsnActions, AsnButton, AsnConfirm, AsnDialog, AsnHelp, AsnNote, AsnStatus, AsnToggle, InvitePreview, LineIcon },
  props: { flow: { type: Object, required: true }, roster: { type: Object, default: null }, layout: { type: String, default: 'split' } },
  emits: ['roster-retry'],
  setup(props) {
    const s = props.flow.state
    const boxClass = computed(() => (props.layout === 'stack' ? 'm-ops-input' : ''))
    const title = computed(() => (s.view === 'manage' && s.roomName ? `${s.roomName}：成員與設定` : TITLE[s.view] ?? ''))
    const fmtTime = inviteTime
    const onSeed = ev => props.flow.setSeed(ev.target.value)
    const noteLen = computed(() => inviteNoteLength(s.aiNote))
    const noteLong = computed(() => noteLen.value > AI_NOTE_MAX)
    const cardsWhy = computed(() => inviteCardsProblem(s.askCards, s.execCards))
    const opened = reactive({ cards: false, seed: false })
    watch(() => s.view, () => Object.assign(opened, { cards: false, seed: false }))
    const addHead = ref(null)
    watch(() => [s.view, s.focusAdd], ([view, focusAdd]) => {
      if (view === 'manage' && focusAdd) nextTick(() => addHead.value?.scrollIntoView({ block: 'start' }))
    })
    const humans = computed(() => s.members.filter(x => x.kind === 'human'))
    watch(() => (s.view === 'manage' ? `${s.roomId}|${s.members.map(m => m.ref).join(',')}` : ''), (k, was) => { if (k && was && k.split('|')[0] === was.split('|')[0]) props.flow.syncCards() })
    const grantNum = ref(null)
    watch(() => (s.grant ? `${s.grant.ref}|${s.grant.partnerId}` : ''), k => { if (k) nextTick(() => grantNum.value?.focus()) })
    const anyCards = computed(() => humans.value.some(m => s.cards[m.ref]))
    const grantWhy = computed(() => grantProblem(s.grant))
    const grantRoom = computed(() => (s.grant ? cardRoomText(s.grant[s.grant.kind], s.grant.mode) : ''))
    const editLen = computed(() => inviteNoteLength(s.noteDraft))
    const editLong = computed(() => editLen.value > AI_NOTE_MAX)
    const made = computed(() => (['made', 'ready'].includes(s.step) ? s.made : null))
    return { boxClass, made, GROUP_MADE_TEXT, INVITE_SPENT, s, title, initial, fmtTime, onSeed, noteLen, noteLong, cardsWhy, addHead, opened, inviteCardsSum, inviteCardsText, ASK_CARDS_LABEL, EXEC_CARDS_LABEL, INVITE_CARDS_BLANK, INVITE_CARDS_HINT, INVITE_CARDS_LABEL, grantRoom, aiRowInfo, inviteLinkLead, AI_NOTE_HINT, AI_NOTE_LABEL, AI_NOTE_MAX, AI_NOTE_PLACEHOLDER, AI_NOTE_TOO_LONG, INVITE_CONSENT_NEEDED, INVITE_CONSENT_TEXT, INVITE_COPIED, INVITE_COPY, INVITE_DONE, INVITE_FOR_ASN, INVITE_FOR_LINE, INVITE_INPUT_HINT, INVITE_LINE_UNAVAILABLE, INVITE_LINE_TEXT, INVITE_NOTE, INVITE_USED_UP, MEMBER_REMOVE_TEXT, PRIVACY_NOTE, SEED_MAX, GROUP_NAME_MAX, grantNum, humans, anyCards, grantWhy, editLen, editLong, MEMBER_NOTE_TEXT, cardRowText, grantTitle, shownCount, CARD_GRANT, CARD_GRANT_NOTE, CARD_KIND_TEXT, CARD_MODE_TEXT, CARDS_FOR_YOUR_AI }
  },
  template: `
<asn-dialog v-if="s.view" class="gs-panel" :class="layout === 'stack' ? 'gs-sheet' : ''" :layout="layout" :title="title" :initial-focus="['create', 'join'].includes(s.view) ? '.gs-input' : ''" @close="flow.close()">
    <h2 v-if="layout === 'stack'" class="m-ops-h">{{ title }}</h2>
    <div class="gs-body">

      <template v-if="made">
        <p class="gs-lead" role="status">{{ GROUP_MADE_TEXT[made.how](made.title, made.typed) }}<template v-if="s.step === 'ready' && (made.typed ?? made.title) === made.title && !made.others">{{ GROUP_MADE_TEXT.ready }}</template><template v-if="made.others">{{ GROUP_MADE_TEXT.others(made.others) }}</template></p>
        <asn-status v-if="s.step === 'made'" :kind="s.busy ? 'busy' : 'unreadable'" :text="s.busy ? '' : GROUP_MADE_TEXT.wait" retry @retry="flow.retryMade()"></asn-status>
      </template>

      <template v-else-if="s.view === 'create'">
        <asn-note v-if="s.made && s.made.how === 'create'" role="status">{{ GROUP_MADE_TEXT.already(s.made.title) }}</asn-note>
        <label class="gs-field">群組名稱
          <input :class="boxClass" class="set-input gs-input" v-model="s.name" :maxlength="GROUP_NAME_MAX" autocomplete="off" spellcheck="false" placeholder="例如：財務小組" @keydown.enter.prevent="flow.submitCreate()">
        </label>
        <fieldset class="gs-fs" v-if="s.choices.length">
          <legend>要帶進群組的我的夥伴（可以不選）</legend>
          <label class="gs-pick" v-for="c in s.choices" :key="c.key">
            <input type="checkbox" :checked="s.picks.includes(c.key)" @change="flow.togglePick(c.key)">
            <span class="gs-who"><span class="gs-pick-name">{{ c.label }}</span><small class="gs-sub" v-if="aiRowInfo(c).device">{{ aiRowInfo(c).device }}</small><small class="gs-sub off" v-if="aiRowInfo(c).offline">{{ aiRowInfo(c).offlineText }}</small></span>
          </label>
        </fieldset>
        <asn-status v-else-if="roster" :kind="roster.kind" :text="roster.text" retry @retry="$emit('roster-retry')"></asn-status>
        <asn-note v-else>名單上還沒有你的夥伴，先建立空群組也可以，之後再邀請別人或帶夥伴進來。</asn-note>
        <asn-note>{{ PRIVACY_NOTE }}</asn-note>
      </template>

      <template v-else-if="s.view === 'invite'">
        <template v-if="s.step === 'confirm'">
          <div class="gs-field">
            <div class="gs-seedrow gs-line"><span>{{ AI_NOTE_LABEL }}</span><asn-help :label="INVITE_LINE_TEXT.help(AI_NOTE_LABEL)" :text="AI_NOTE_HINT"></asn-help><span class="gs-count">{{ noteLen }}/{{ AI_NOTE_MAX }}</span></div>
            <input :class="boxClass" class="set-input gs-input gs-ainote" type="text" v-model="s.aiNote" :disabled="s.busy" :placeholder="AI_NOTE_PLACEHOLDER" autocomplete="off" :aria-label="AI_NOTE_LABEL">
          </div>
          <small class="asn-why" v-if="noteLong">{{ AI_NOTE_TOO_LONG }}</small>
          <div class="gs-seedrow gs-line">
            <span>{{ INVITE_LINE_TEXT.quota }}</span><span class="gs-line-now">{{ inviteCardsSum(s.askCards, s.execCards) }}</span><asn-help :label="INVITE_LINE_TEXT.help(INVITE_LINE_TEXT.quota)" :text="INVITE_CARDS_HINT"></asn-help>
            <asn-button :aria-expanded="opened.cards ? 'true' : 'false'" :aria-label="INVITE_LINE_TEXT.quota + INVITE_LINE_TEXT.set" @click="opened.cards = !opened.cards">{{ INVITE_LINE_TEXT.set }}</asn-button>
          </div>
          <div class="gs-fold gs-cards" v-if="opened.cards" role="group" :aria-label="INVITE_CARDS_LABEL">
            <label class="gs-seed">{{ ASK_CARDS_LABEL }}
              <input :class="boxClass" class="set-input gs-input gs-num gs-askcards" type="number" inputmode="numeric" min="0" step="1" v-model="s.askCards" :disabled="s.busy" :placeholder="INVITE_CARDS_BLANK" :aria-label="ASK_CARDS_LABEL + '張數'">張
            </label>
            <label class="gs-seed">{{ EXEC_CARDS_LABEL }}
              <input :class="boxClass" class="set-input gs-input gs-num gs-execcards" type="number" inputmode="numeric" min="0" step="1" v-model="s.execCards" :disabled="s.busy" :placeholder="INVITE_CARDS_BLANK" :aria-label="EXEC_CARDS_LABEL + '張數'">張
            </label>
            <asn-note v-if="s.cardsNote">{{ s.cardsNote }}</asn-note>
          </div>
          <small class="asn-why" v-if="cardsWhy">{{ cardsWhy }}</small>
          <template v-if="s.target && s.target.type === 'friend'">
            <div class="gs-seedrow gs-line">
              <span>{{ INVITE_LINE_TEXT.seed(s.seed) }}</span><asn-help label="說明" :text="'原本的一對一對話不受影響；' + PRIVACY_NOTE"></asn-help>
              <asn-button :aria-expanded="opened.seed ? 'true' : 'false'" :aria-label="INVITE_LINE_TEXT.view + INVITE_LINE_TEXT.seed(s.seed)" @click="opened.seed = !opened.seed">{{ INVITE_LINE_TEXT.view }}</asn-button>
            </div>
            <div class="gs-fold" v-if="opened.seed">
              <label class="gs-seed">最近
                <input :class="boxClass" class="set-input gs-input gs-num" type="number" inputmode="numeric" min="0" :max="SEED_MAX" :value="s.seed" aria-label="讓對方看到最近幾則" @input="onSeed">則
              </label>
              <ol class="gs-seedlist" v-if="s.preview.length" aria-label="對方會看到的內容">
                <li v-for="(m, i) in s.preview" :key="i"><b>{{ m.who }}</b><span>{{ m.text }}</span></li>
              </ol>
              <asn-note v-else-if="s.seed > 0">這段對話在這台裝置上沒有可預覽的內容（對方看到的是雲端上最近的紀錄）。</asn-note>
            </div>
          </template>
          <div class="gs-seedrow" v-else>
            <p class="gs-lead">{{ s.lead }}</p>
            <asn-help label="說明" :text="PRIVACY_NOTE"></asn-help>
          </div>
          <asn-toggle class="gs-consent" v-model="s.consent" :label="INVITE_CONSENT_TEXT" :disabled="s.busy"></asn-toggle>
          <small class="asn-why gs-consent-why">{{ INVITE_CONSENT_NEEDED }}</small>
        </template>
        <template v-else-if="s.step === 'link' && s.link">
          <p class="gs-lead">{{ inviteLinkLead(s.link) }}</p>
          <div class="gs-field gs-linkfield">
            <span class="gs-linkhead">{{ INVITE_FOR_ASN }}</span>
            <asn-actions class="gs-linkrow">
              <input :class="boxClass" class="set-input gs-input gs-link" readonly :value="s.link.share" :aria-label="'ASN 邀請' + (s.link.link ? '連結' : '碼')" @focus="$event.target.select()">
              <asn-button level="primary" :aria-label="INVITE_COPY + ' ASN 邀請' + (s.link.link ? '連結' : '碼')" @click="flow.copyLink('asn')">{{ s.copied === 'asn' ? INVITE_COPIED : INVITE_COPY }}</asn-button>
            </asn-actions>
          </div>
          <div class="gs-field gs-linkfield">
            <span class="gs-linkhead">{{ INVITE_FOR_LINE }}</span>
            <asn-actions class="gs-linkrow" v-if="s.link.lineLink">
              <input :class="boxClass" class="set-input gs-input gs-link" readonly :value="s.link.lineLink" aria-label="LINE 邀請連結" @focus="$event.target.select()">
              <asn-button level="primary" :aria-label="INVITE_COPY + ' LINE 邀請連結'" @click="flow.copyLink('line')">{{ s.copied === 'line' ? INVITE_COPIED : INVITE_COPY }}</asn-button>
            </asn-actions>
            <small class="asn-why" v-else>{{ INVITE_LINE_UNAVAILABLE }}</small>
          </div>
          <asn-note v-if="s.sentNote">{{ AI_NOTE_LABEL }}：{{ s.sentNote }}</asn-note>
          <asn-note v-if="s.sentCards" class="gs-sentcards">{{ inviteCardsText(s.sentCards) }}</asn-note>
          <asn-note><b>{{ INVITE_NOTE }}</b>{{ INVITE_USED_UP }}<template v-if="s.link.expiresAt">到期：{{ fmtTime(s.link.expiresAt) }}。</template><template v-if="s.link.link">也可以直接傳邀請碼：<code class="gs-code">{{ s.link.code }}</code></template></asn-note>
        </template>
        <p class="gs-lead" v-else-if="s.step === 'revoked'">邀請已撤銷，這個邀請不能再用了。</p>
        <p class="gs-lead" v-else-if="s.step === 'spent'">{{ INVITE_SPENT }}</p>
      </template>

      <template v-else-if="s.view === 'join'">
        <template v-if="s.step === 'input'">
          <label class="gs-field">邀請連結或邀請碼
            <input :class="boxClass" class="set-input gs-input" v-model="s.input" autocomplete="off" autocapitalize="off" spellcheck="false" :placeholder="INVITE_INPUT_HINT" @paste="flow.pasteInvite($event)" @keydown.enter.prevent="flow.lookup()">
          </label>
        </template>
        <invite-preview v-else-if="s.step === 'preview' && s.join" :join="s.join"></invite-preview>
      </template>

      <template v-else-if="s.view === 'manage'">
        <template v-if="s.host">
          <label class="gs-field">群組名稱
            <input :class="boxClass" class="set-input gs-input" v-model="s.newName" :maxlength="GROUP_NAME_MAX" autocomplete="off" spellcheck="false" @keydown.enter.prevent="flow.rename()">
          </label>
          <asn-actions><asn-button level="secondary" :disabled="s.busy || !flow.canRename()" :title="flow.canRename() ? null : '先把名稱改成別的（不能空白）'" @click="flow.rename()">改名</asn-button></asn-actions>
        </template>
        <h3 class="gs-h">真人</h3>
        <ul class="gs-members">
          <template v-for="m in humans" :key="m.ref">
            <li><span class="gs-av human" aria-hidden="true">{{ initial(m.label) }}</span><span class="gs-who"><span class="gs-name">{{ m.label }}</span><small class="gs-badge" v-if="m.host">主持人</small><small class="gs-badge" v-if="m.mine">你</small><small class="gs-sub" v-if="flow.noteOf(m)">{{ AI_NOTE_LABEL }}：{{ flow.noteOf(m) }}</small></span><asn-button v-if="flow.isInviter(m)" :disabled="s.busy || flow.web || s.editingNote === m.ref" :aria-describedby="flow.web ? 'gs-note-web' : null" @click="flow.openNote(m.ref)">{{ MEMBER_NOTE_TEXT.button }}</asn-button><asn-button v-if="flow.canRemove(m)" state="danger" :disabled="s.busy || flow.web || s.removing === m.ref" :aria-describedby="flow.web ? 'gs-rm-web' : null" @click="flow.askRemove(m.ref)">{{ MEMBER_REMOVE_TEXT.button }}</asn-button></li>
            <li v-if="s.editingNote === m.ref">
              <fieldset class="gs-fs">
                <label class="gs-field">
                  <span class="gs-fieldhead">{{ AI_NOTE_LABEL }}<span class="gs-count">{{ editLen }}/{{ AI_NOTE_MAX }}</span></span>
                  <input :class="boxClass" class="set-input gs-input" type="text" v-model="s.noteDraft" :disabled="s.busy" :placeholder="AI_NOTE_PLACEHOLDER" autocomplete="off" :aria-describedby="'gs-note-hint-' + m.ref" @keydown.enter.prevent="flow.saveNote(m.ref)">
                </label>
                <asn-note :id="'gs-note-hint-' + m.ref">{{ AI_NOTE_HINT }}</asn-note>
                <small class="asn-why" v-if="editLong">{{ AI_NOTE_TOO_LONG }}</small>
                <asn-actions>
                  <asn-button :disabled="s.busy" @click="flow.cancelNote()">{{ MEMBER_NOTE_TEXT.cancel }}</asn-button>
                  <asn-button level="primary" :disabled="s.busy || editLong" @click="flow.saveNote(m.ref)">{{ MEMBER_NOTE_TEXT.save }}</asn-button>
                </asn-actions>
              </fieldset>
            </li>
            <li v-if="s.removing === m.ref"><asn-confirm danger :text="MEMBER_REMOVE_TEXT.confirm(m.label)" :yes="MEMBER_REMOVE_TEXT.button" :no="MEMBER_REMOVE_TEXT.cancel" :busy="s.busy" @yes="flow.removeMember(m.ref)" @no="flow.cancelRemove()"></asn-confirm></li>
            <template v-if="s.cards[m.ref]">
              <li class="gs-cardrow"><small class="gs-sub">{{ CARDS_FOR_YOUR_AI }}</small></li>
              <li class="gs-cardrow" v-for="c in s.cards[m.ref]" :key="c.partnerId">
                <span class="gs-name">{{ cardRowText(c) }}</span>
                <asn-button :disabled="s.busy" :aria-label="grantTitle({ who: m.label, aiName: c.name })" @click="flow.openGrant(m, c)">{{ CARD_GRANT }}</asn-button>
              </li>
            </template>
          </template>
          <li v-if="flow.web && s.members.some(m => flow.canRemove(m))"><small class="asn-why" id="gs-rm-web">{{ MEMBER_REMOVE_TEXT.web }}</small></li>
          <li v-if="flow.web && s.members.some(m => flow.isInviter(m))"><small class="asn-why" id="gs-note-web">{{ MEMBER_NOTE_TEXT.web }}</small></li>
        </ul>
        <asn-note v-if="s.cardsNote" role="status">{{ s.cardsNote }}</asn-note>
        <fieldset class="gs-fs" v-if="s.grant">
          <legend>{{ grantTitle(s.grant) }}</legend>
          <label class="gs-pick" v-for="k in ['ask', 'exec']" :key="k"><input type="radio" name="gs-grant-kind" :value="k" v-model="s.grant.kind" :disabled="s.busy">{{ CARD_KIND_TEXT[k] }}（現在 {{ shownCount(s.grant[k]) }}）</label>
          <label class="gs-pick" v-for="k in ['add', 'set']" :key="k"><input type="radio" name="gs-grant-mode" :value="k" v-model="s.grant.mode" :disabled="s.busy">{{ CARD_MODE_TEXT[k] }}</label>
          <label class="gs-seed">張數
            <input ref="grantNum" :class="boxClass" class="set-input gs-input gs-num" type="number" inputmode="numeric" min="0" v-model="s.grant.count" :disabled="s.busy" aria-label="張數" aria-describedby="gs-grant-room" @keydown.enter.prevent="flow.submitGrant()">
          </label>
          <asn-note id="gs-grant-room">{{ grantRoom }}</asn-note>
          <small class="asn-why" v-if="grantWhy">{{ grantWhy }}</small>
          <asn-actions>
            <asn-button :disabled="s.busy" @click="flow.cancelGrant()">先不要</asn-button>
            <asn-button level="primary" :disabled="s.busy || !!grantWhy" @click="flow.submitGrant()">{{ s.busy ? '補卡中…' : CARD_GRANT }}</asn-button>
          </asn-actions>
        </fieldset>
        <asn-note v-if="anyCards">{{ CARD_GRANT_NOTE }}</asn-note>
        <h3 class="gs-h">AI 夥伴</h3>
        <ul class="gs-members">
          <li v-for="m in s.members.filter(x => x.kind === 'ai')" :key="m.ref">
            <span class="gs-av ai" aria-hidden="true">{{ initial(m.label) }}</span><span class="gs-name">{{ m.label }}<div class="b-psm b-last" :class="{ faded: m.line.faded }" v-if="m.line"><line-icon :name="m.line.icon" :size="13"></line-icon> {{ m.line.text }}</div></span>
            <template v-if="m.mine">
              <asn-button :disabled="s.busy" @click="flow.removeAi(m.ref)">移出</asn-button>
            </template>
          </li>
          <li class="gs-empty" v-if="!s.members.some(x => x.kind === 'ai')">還沒有 AI 夥伴。</li>
        </ul>
        <h3 class="gs-h" ref="addHead" :class="{ 'gs-focus': s.focusAdd }">加我的另一個 AI</h3>
        <ul class="gs-members">
          <li v-for="a in s.addable" :key="a.key"><span class="gs-av ai" aria-hidden="true">{{ initial(a.label) }}</span><span class="gs-who"><span class="gs-name">{{ a.label }}</span><small class="gs-sub" v-if="aiRowInfo(a).device">{{ aiRowInfo(a).device }}</small><small class="gs-sub off" v-if="aiRowInfo(a).offline">{{ aiRowInfo(a).offlineText }}</small></span><asn-button :disabled="s.busy" @click="flow.addAi(a.key)">帶進來</asn-button></li>
          <li v-if="!s.addable.length && roster"><asn-status :kind="roster.kind" :text="roster.text" retry @retry="$emit('roster-retry')"></asn-status></li>
          <li class="gs-empty" v-else-if="!s.addable.length">你名下沒有其他夥伴可以帶進來。</li>
        </ul>
        <asn-note>{{ PRIVACY_NOTE }}</asn-note>
      </template>

      <asn-note v-if="s.note" role="status">{{ s.note }}</asn-note>
    </div>

    <asn-status class="gs-status" v-if="s.error" kind="fail" :text="s.error"></asn-status>
    <div class="gs-status" v-if="s.view === 'manage' && s.leaving"><asn-confirm danger text="確定要退出這個群組嗎？你和你帶進來的夥伴都會一起退出。" yes="退出群組" no="先不要" :busy="s.busy" @yes="flow.leave()" @no="flow.cancelLeave()"></asn-confirm></div>
    <footer class="gs-foot">
      <template v-if="made">
        <asn-button @click="flow.close()">{{ GROUP_MADE_TEXT.close }}</asn-button>
        <asn-button level="primary" v-if="s.step === 'ready'" @click="flow.openMade()">{{ GROUP_MADE_TEXT.open }}</asn-button>
      </template>
      <template v-else-if="s.view === 'create'">
        <asn-button @click="flow.close()">取消</asn-button>
        <asn-button level="primary" :disabled="s.busy || !!flow.createProblem()" @click="flow.submitCreate()">{{ s.busy ? '建立中…' : '建立' }}</asn-button>
      </template>
      <template v-else-if="s.view === 'invite'">
        <template v-if="s.step === 'confirm'">
          <asn-button @click="flow.close()">取消</asn-button>
          <asn-button level="primary" :disabled="s.busy || noteLong || !!cardsWhy || !s.consent" @click="flow.confirmInvite()">{{ s.busy ? '產生中…' : '產生邀請連結' }}</asn-button>
        </template>
        <template v-else-if="s.step === 'link'">
          <asn-button state="danger" :disabled="s.busy" @click="flow.revokeInvite()">撤銷這個邀請</asn-button>
          <asn-button @click="flow.close()">{{ INVITE_DONE }}</asn-button>
        </template>
        <asn-button level="primary" v-else @click="flow.close()">完成</asn-button>
      </template>
      <template v-else-if="s.view === 'join'">
        <asn-button @click="flow.close()">取消</asn-button>
        <asn-button level="primary" v-if="s.step === 'input'" :disabled="s.busy || !s.input.trim()" @click="flow.lookup()">{{ s.busy ? '查詢中…' : '查看邀請' }}</asn-button>
        <asn-button level="primary" v-else :disabled="s.busy" @click="flow.acceptInvite()">{{ s.busy ? '加入中…' : '加入群組' }}</asn-button>
      </template>
      <template v-else-if="s.view === 'manage'">
        <asn-button state="danger" :disabled="s.leaving" @click="flow.askLeave()">退出群組</asn-button>
        <asn-button level="primary" @click="flow.close()">完成</asn-button>
      </template>
    </footer>
</asn-dialog>`,
}

export const ConfirmCards = {
  name: 'ConfirmCards',
  components: { AsnButton, AsnStatus },
  props: { cards: { type: Array, default: () => [] } },
  emits: ['decide'],
  template: `
<div class="gc-list" v-if="cards.length" aria-label="待主人確認的請求">
  <article class="gc-card" v-for="c in cards" :key="c.id" :class="'is-' + c.status">
    <div class="gc-top"><b class="gc-kind">{{ c.kindLabel }}</b><span class="gc-st">{{ c.statusText }}</span></div>
    <p class="gc-sum">{{ c.summary }}</p>
    <div class="gc-who">請求的夥伴：{{ c.requester }}</div>
    <asn-status v-if="c.error" kind="fail" :text="c.error"></asn-status>
    <div class="gc-act" v-if="c.canDecide">
      <asn-button :disabled="c.busy" @click="$emit('decide', c.id, false)">拒絕</asn-button>
      <asn-button level="primary" :disabled="c.busy" @click="$emit('decide', c.id, true)">同意</asn-button>
    </div>
    <div class="gc-wait" v-else-if="c.status === 'pending'">要由這位夥伴的主人確認，確認前不會執行。</div>
  </article>
</div>`,
}