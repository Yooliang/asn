export const CHATPANE_TEMPLATE = `
<open-wait-pane v-if="friend && friend.pending" :friend="friend" :friends="hintNames" :self-node="selfNode" :api="termViewApi" :remote-view-api="remoteViewApi" :remote-input-api="remoteInputApi" :event-hub="eventHub" :active="remoteLive" :end-on-leave="viewActive !== null" @screen="onRemoteScreen" @term="v => { pendingTerm = v }"><template #keys="k"><term-key-area v-if="noBar || phone" :number-key-list="numberKeyList" :url-row="urlRow" :keys-usable="k.usable" :copy-note="copyNote" :phone="phone" @press="k.press" @copy="copyScreen" @url="onUrlRow"></term-key-area></template><slot name="msgs-tail"><asn-ask-box v-if="askBox" :box="askBox" :body="askBody" @open="$emit('ask-open')"></asn-ask-box></slot></open-wait-pane>
<div class="pane chatpane" :class="classes" v-else-if="friend">
  <open-wait-pane v-if="friend.entryKind === 'process'" :friend="friend" :friends="hintNames" :self-node="selfNode" :api="termViewApi" :event-hub="eventHub" :active="active" @term="v => { waitTermOn = v }"></open-wait-pane>
  <action-bar :friend="friend" :self-node="selfNode" :api="agentApi" ref="abEl" :op-line="true" @op-note="onOpNote" @op-record="onOpRecord" :active="active" :callable="!!call" :phone="phone" :layout="dialogLayout" :dialog-holds="dialogHolds" :term="termBar" :screen="screen" :network="network" v-if="!noBar && !isNotice && (!isRoom || opsItems.length || groupItems.length)" :ops="opsItems" :group="groupItems" @ops="pickMenu" @call="startCall" @term="toggleTerm" :avatar="friendAv" :skin="skin" :show-back="showBack" @back="$emit('back')" @member="jumpMember"></action-bar>
  <div class="chatpane-body" v-show="!waitTermOn">
  <div class="chatpane-main">
  <term-view v-if="termShown" ref="tvEl" @unsent="restoreDraft" @used="onTermUsed":api="termViewApi" :event-hub="eventHub" :partner-id="termPartnerId" :name="termViewName" :active="active" :keep="viewActive === null"></term-view>
  <remote-view v-if="remoteShown && !typingShown" ref="rvEl" :ended-note="typingEndedNote" :api="remoteViewApi" :event-hub="eventHub" :node="friend.node" :name="termViewName" :machine="friend.device || friend.machine || friend.nodeName || ''" :active="remoteLive" :bar-inline="false" @cancel="showMsgs" @status="s => setRemoteBar('view', s)" @started="$emit('remote-started', $event)" @ended="$emit('remote-ended')" @screen="onRemoteScreen"></remote-view>
  <remote-input v-if="typingShown" ref="rinEl" @unsent="restoreDraft" :bar-inline="false" @status="s => setRemoteBar('input', s)" :api="remoteInputApi" :event-hub="eventHub" :node="friend.node" :name="termViewName" :machine="friend.device || friend.machine || friend.nodeName || ''" :active="remoteLive" @back="remoteTyping = false" @screen="onRemoteScreen" :snap="waitSnap" @phase="p => { inputPhase = p }" @refused="onInputRefused"></remote-input>
  <term-key-area v-if="keyRowShown" :number-key-list="numberKeyList" :url-row="urlRow" :keys-usable="keysUsable" :copy-note="copyNote" :phone="phone" @press="pressKey" @copy="copyScreen" @url="onUrlRow"></term-key-area>
  <div class="conv" v-show="!paneTermShown">
    <div class="conv-main">
      <div class="to-line" :class="{ 'is-offline': !isRoom && friend.status === 'offline' }"><asn-avatar class="to-av" v-if="!isRoom" :src="friendAv" :friend="friend" :status="friend.status" :hue="friend.hue"></asn-avatar><span v-html="emo(friend.nick)"></span><template v-if="friend.twinDevice">（{{ friend.twinDevice }}）</template>
        <span class="to-psm" v-if="toPsm" v-html="emo(toPsm)"></span>
        <span class="to-busy to-readonly" v-if="displayOnly">{{ DISPLAY_ONLY_TAG }}</span>
      </div>
      <confirm-cards v-if="isRoom" :cards="roomCards" @decide="(id, ok) => $emit('group-decide', id, ok)"></confirm-cards>
      <asn-card-submit v-if="isRoom && roomCard" :key="roomCard.request.id" :request="roomCard.request" :busy="roomCard.busy" :error="roomCard.error" :gone="roomCard.gone" :layout="roomCardLayout" @decide="(id, ok) => $emit('group-card-submit', id, ok)" @close="id => $emit('group-card-skip', id)"></asn-card-submit>
      <asn-note v-if="warn === 'offline'" banner>{{ plain(friend.nick) }} 目前離線，訊息會先留在 ASN，對方上線後才收得到。</asn-note>
      <asn-note v-if="warn === 'login'" banner>{{ loginText }}</asn-note>
      <asn-note v-if="warn === 'stopped' && canReopen" kind="warn" banner action-label="重開" @action="reopenPartner">{{ plain(friend.nick) }} 已停止，現在不會處理寄來的信。可以按「重開」；還是起不來的話，原因寫在詳情。</asn-note>
      <asn-note v-else-if="warn === 'stopped'" banner>{{ plain(friend.nick) }} 已停止，現在不會處理寄來的信。可以在夥伴管理按「重開」；還是起不來的話，原因寫在詳情。</asn-note>
      <div class="msgs" ref="msgsEl" aria-live="polite" @scroll.passive="onScroll">
        <asn-status v-if="olderFailed" class="older-note" kind="unreadable" :text="noteText" retry @retry="retryOlder"></asn-status>
        <div class="older-note" v-else-if="noteText">{{ noteText }}</div>
        <asn-status v-if="isRoom && roomUnread && !log.some(m => m.k !== 'unsent')" kind="unreadable" :text="roomUnread" retry @retry="$emit('room-retry')"></asn-status>
        <template v-for="(m, i) in log" :key="rkeys[i]">
          <div class="l-day" v-if="lrows[i] && lrows[i].pill">{{ lrows[i].pill }}</div>
          <slot v-if="m.k === 'local'" name="local-item" :m="m" :i="i"></slot>
          <div v-else-if="m.k === 'sys'" class="sys" :class="{ nudge: m.nudge || m.event }">{{ sysLine(m, isLine) }}</div>
          <div v-else-if="m.k === 'unsent'" class="msg mine pend-msg unsent" :class="'al-' + lay('me').align">
            <div class="m-main">
              <div class="who" v-if="!isLine">{{ plain(meName) }}</div>
              <div class="m-body" :class="'tone-' + lay('me').tone">{{ shownBody(m).text }}</div>
              <att-actions :items="m.first ? [] : UNSENT_ACTS" :off="m.busy" :note="m.busy ? UNSENT_TEXT.busy : m.why" :label="UNSENT_TEXT.label" @act="k => onUnsent(m, k)"></att-actions>
            </div>
          </div>
          <div v-else class="msg" :data-i="i" :class="['al-' + lay(m.k).align, { mine: m.k === 'me', 'has-menu': hasMenu(m), 'menu-on': msgMenu && msgMenu.mode === 'mouse' && msgMenu.m === m, 'act-on': actAt === i, 'l-cont': lrows[i] && lrows[i].cont }]" @click="tapMsg(i, $event)" @click.capture="menuSwallow" @pointerdown="menuDown(m, $event)" @pointermove="menuMove" @pointerup="menuUp" @pointercancel="menuUp" @pointerleave="menuUp" @contextmenu="menuContext(m, $event)" :tabindex="menuTab(m)" @focus="menuFocus(m, $event)" :aria-haspopup="hasMenu(m) ? 'menu' : null" @keydown="menuKey(m, $event)">
            <div class="m-av m-av-spk" :class="{ 'is-off': spkOff(m), 'can-jump': canJump(m) }" :role="canJump(m) ? 'button' : null" :tabindex="canJump(m) ? innerTab(m) : null" :aria-label="canJump(m) ? jumpLabel(m) : null" @click="onSpk(m, $event)" @keydown.enter="onSpk(m, $event)" @keydown.space="onSpk(m, $event)" v-if="m.av"><asn-avatar :src="speakerAv(m)" :vendor="m.kind === 'ai' ? spkVendorKey(m) : ''" :status="spkOff(m) ? 'offline' : 'online'" :hue="friend.hue"></asn-avatar></div>
            <div class="m-av m-av-spk m-av-me" v-if="isRoom && m.k === 'me'"><div class="dp xs" :style="{ '--h': 205 }"><span><img :src="meAv" alt=""></span></div></div>
            <div class="m-av" v-if="lay(m.k).avatar && !m.badge && !m.av"><asn-avatar :src="friendAv" :friend="isRoom ? null : friend" :status="friend.status" :hue="friend.hue"></asn-avatar></div>
            <div class="m-main">
              <div class="l-name" v-if="isLine && m.k === 'them' && !(lrows[i] && lrows[i].cont)"><span class="spk-av" :class="'is-' + m.kind" v-if="m.badge && !m.av" aria-hidden="true">{{ initial(plain(m.who || friend.nick)) }}</span><span class="who-name" :class="{ 'can-jump': canJump(m) }" :role="canJump(m) ? 'button' : null" :tabindex="canJump(m) ? innerTab(m) : null" :aria-label="canJump(m) ? jumpLabel(m) : null" @click="onSpk(m, $event)" @keydown.enter="onSpk(m, $event)" @keydown.space="onSpk(m, $event)">{{ plain(m.who || friend.nick) }}</span><span class="who-dev" v-if="noticeDevOf(m, isNotice)"> · {{ plain(noticeDevOf(m, isNotice)) }}</span><span class="who-badge" :class="'is-' + m.kind" v-if="m.badge && !(m.kind === 'ai' && m.av)">{{ m.badge }}</span></div>
              <div class="who" :class="{ 'who-float': lrows[i] && lrows[i].cont }" v-if="!isLine"><span class="spk-av" :class="'is-' + m.kind" v-if="m.badge && !m.av" aria-hidden="true">{{ initial(plain(m.who || friend.nick)) }}</span><template v-if="m.k === 'me'">{{ plain(meName) }}</template><span class="who-name" v-else :class="{ 'can-jump': canJump(m) }" :role="canJump(m) ? 'button' : null" :tabindex="canJump(m) ? innerTab(m) : null" :aria-label="canJump(m) ? jumpLabel(m) : null" @click="onSpk(m, $event)" @keydown.enter="onSpk(m, $event)" @keydown.space="onSpk(m, $event)">{{ plain(m.who || friend.nick) }}</span><span class="who-dev" v-if="noticeDevOf(m, isNotice)"> · {{ plain(noticeDevOf(m, isNotice)) }}</span><span class="who-badge" :class="'is-' + m.kind" v-if="m.badge && !(m.kind === 'ai' && m.av)">{{ m.badge }}</span>：<time>{{ fmt(m.t) }}</time><span class="from-dev" v-if="m.k === 'me' && m.from">從 {{ plain(m.from) }}</span><span class="voice-tag" v-if="m.k === 'me' && isVoiceMsg(m)" title="這則是通話中說的，辨識成文字後寄出">🎤 語音</span><span v-if="m.k === 'me' && msgTier(m) && msgTier(m) !== 'sent'" class="msg-st" :class="'st-' + msgTier(m)" :title="msgStatusTip(m)" :aria-label="msgStatusTip(m)">{{ msgTier(m) === 'delivered' ? '✓' : '✓✓' }}</span><span v-if="isRoom && m.k === 'me' && readLabel(m.rd)" class="read-n" :class="{ all: m.rd.n >= m.rd.total }" :title="readTitle(m.rd)">{{ readLabel(m.rd) }}</span>
                <button v-if="spk && m.k === 'them' && m.text" class="spk" :class="{ on: speaking(m, i) }" type="button" :tabindex="innerTab(m)" @click="speak(m, i)" :aria-label="speakTip(m, i)" :title="speakTip(m, i)">
                  <svg v-if="!speaking(m, i)" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M4 9.5v5h3.6L12 18.5v-13L7.6 9.5z" fill="currentColor"/><path d="M15 9.2a4 4 0 0 1 0 5.6M17.4 6.8a7.4 7.4 0 0 1 0 10.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>
                  <svg v-else viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor"/></svg>
                </button>
              </div>
              <div class="m-dev" v-if="m.dev && !noticeDevOf(m, isNotice)">{{ plain(m.dev) }}</div>
              <button v-if="msgQuote(m)" class="quote" type="button" :tabindex="innerTab(m)" @click="jumpTo(m, i)" :title="'跳到原訊息：' + quoteText(m, i)"><b>{{ plain(msgQuote(m).author) }}</b><span>{{ quoteText(m, i) }}</span></button>
              <asn-doing-done v-if="doingOf(m)" :run="doingOf(m)" :tab="innerTab(m)" @size="onDoingSize"></asn-doing-done>
              <div class="l-line" v-if="isLine">
                <div class="l-meta">
                  <span class="l-st" v-if="sentStateText(m, isRoom)" :class="[isRoom ? 'l-rd' : 'st-' + msgTier(m), { all: isRoom && m.rd && m.rd.n >= m.rd.total }]" :title="isRoom ? readTitle(m.rd) : msgStatusTip(m)" :aria-label="isRoom ? readLabel(m.rd) : msgStatusTip(m)">{{ sentStateText(m, isRoom) }}</span>
                  <span class="l-dev" v-if="m.k === 'me' && m.from">從 {{ plain(m.from) }}</span>
                  <span class="l-voice" v-if="m.k === 'me' && isVoiceMsg(m)" title="這則是通話中說的，辨識成文字後寄出">🎤 語音</span>
                  <time class="l-time">{{ clockLabel(m.t) }}</time>
                  <button v-if="spk && m.k === 'them' && m.text" class="spk" :class="{ on: speaking(m, i) }" type="button" :tabindex="innerTab(m)" @click="speak(m, i)" :aria-label="speakTip(m, i)" :title="speakTip(m, i)">
                    <svg v-if="!speaking(m, i)" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M4 9.5v5h3.6L12 18.5v-13L7.6 9.5z" fill="currentColor"/><path d="M15 9.2a4 4 0 0 1 0 5.6M17.4 6.8a7.4 7.4 0 0 1 0 10.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>
                    <svg v-else viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor"/></svg>
                  </button>
                </div>
                <div class="m-body" :class="['tone-' + lay(m.k).tone, 'md-on']" v-if="shownBody(m).text" v-html="bodyHtml(shownBody(m).text, m, innerTab(m))" @click="onBodyClick" @keydown.enter="onRefKey" @keydown.space="onRefKey" @pointerdown="onRefDown" @pointermove="onRefMove" @pointerup="onRefUp" @pointercancel="onRefUp" @contextmenu="onRefMenu"></div>
                <details class="m-screen-fold" v-if="shownBody(m).screen"><summary :tabindex="innerTab(m)">{{ NOTICE_SCREEN_LABEL }}</summary><div class="m-body md-on"><pre class="md-code"><code>{{ shownBody(m).screen }}</code></pre></div></details>
              </div>
              <div class="m-body" :class="['tone-' + lay(m.k).tone, 'md-on']" v-if="!isLine && shownBody(m).text" v-html="bodyHtml(shownBody(m).text, m, innerTab(m))" @click="onBodyClick" @keydown.enter="onRefKey" @keydown.space="onRefKey" @pointerdown="onRefDown" @pointermove="onRefMove" @pointerup="onRefUp" @pointercancel="onRefUp" @contextmenu="onRefMenu"></div>
              <details class="m-screen-fold" v-if="!isLine && shownBody(m).screen"><summary :tabindex="innerTab(m)">{{ NOTICE_SCREEN_LABEL }}</summary><div class="m-body md-on"><pre class="md-code"><code>{{ shownBody(m).screen }}</code></pre></div></details>
              <slot name="msg-extra" :m="m" :i="i"></slot>
              <div class="dup-act" v-if="shownBody(m).dup.length" aria-label="關掉重複的視窗">
                <button v-for="w in shownBody(m).dup" :key="w.pid" class="dup-close" type="button" :tabindex="innerTab(m)" :disabled="dupPressed(m, i) || displayOnly" @click="closeDup(m, i, w)" :title="dupCloseLabel(w.n)">{{ dupCloseLabel(w.n) }}</button>
              </div>
              <ask-reply v-if="shownBody(m).ask" v-bind="askView(m)" @answer="k => answerAsk(m, k)"></ask-reply>
              <div class="m-act" v-if="m.wake && m.wake.length">
                <div class="wake-tags" aria-label="叫醒順序"><template v-for="(w, wi) in m.wake" :key="wi"><span v-if="wi > 0 && !w.off && !m.wake[wi - 1].off" class="wake-arrow" aria-hidden="true">→</span><span class="wake-tag" :class="{ off: w.off, offline: w.offline }" :title="w.offline ? '目前離線，上線後會看到' : w.off ? '不通知' : ''">{{ w.label }}<small class="wake-off" v-if="w.offline">（離線）</small></span></template></div>
              </div>
              <div class="call-end-note" v-if="shownBody(m).ends">{{ CALL_END_NOTE }}</div>
              <div class="photos" v-if="m.photos && m.photos.length">
                <div class="att-grid" v-if="useGrid(imgsOf(m).length)" :style="{ '--gw': gridCellPx + 'px' }">
                  <att-photo v-for="p in imgsOf(m)" :key="p.id" :tab="innerTab(m)" :p="p" :state="picState(p)" :src="picSrc(p)" :box="picBox(p)" :cell="gridCellPx" :title="photoTitle(p)" :big-text="picBig(p)" :texts="picWhy(p)" :can-open="!!photoApi" @open="openPhoto(p)" @retry="wantInline(p, true)" @load="wantInline(p, true)"></att-photo>
                </div>
                <template v-else>
                  <div class="att" v-for="p in imgsOf(m)" :key="p.id">
                    <att-photo :tab="innerTab(m)" :p="p" :state="picState(p)" :src="picSrc(p)" :box="picBox(p)" :title="photoTitle(p)" :big-text="picBig(p)" :texts="picWhy(p)" :can-open="!!photoApi" @open="openPhoto(p)" @retry="wantInline(p, true)" @load="wantInline(p, true)"></att-photo>
                    <att-actions v-if="photoApi && picActs(p) !== 'none'" :items="attItems(p)" :off="picActs(p) === 'off' || isSaving(p)" :note="picNote(p)" :label="'照片：' + p.name" :tab="innerTab(m)" @act="k => actPhoto(p, k)"></att-actions>
                  </div>
                </template>
                <div class="att" v-for="p in filesOf(m)" :key="p.id">
                  <button type="button" class="filecard" :tabindex="innerTab(m)" :class="{ gone: expired(p) }" :title="photoTitle(p)" :aria-label="'檔案：' + photoTitle(p) + (expired(p) ? '（已過期）' : '，' + fileHint(p))" :disabled="expired(p) || !photoApi" :aria-busy="isSaving(p) ? 'true' : null" @click="openPhoto(p)">
                    <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path d="M6 2.5h8.5L19 7v14.5H6z" fill="#fff" stroke="#4a5d73" stroke-width="1.4" stroke-linejoin="round"/><path d="M14.5 2.5V7H19" fill="none" stroke="#4a5d73" stroke-width="1.4" stroke-linejoin="round"/></svg>
                    <span class="fc-text"><span class="fc-name">{{ p.name }}</span><span class="fc-sub">{{ expired(p) ? '已過期，檔案已刪除' : formatBytes(p.bytes) + '　' + fileHint(p) }}</span></span>
                  </button>
                  <att-actions v-if="photoApi && fileItems(p).length" :items="fileItems(p)" :off="isSaving(p)" :label="'檔案：' + p.name" :tab="innerTab(m)" @act="k => actPhoto(p, k)"></att-actions>
                </div>
              </div>
            </div>
          </div>
        </template>
        <div class="msg mine pend-msg" :class="'al-' + lay('me').align" v-for="e in pendingHere" :key="e.id" :data-pend-row="e.id">
          <div class="m-main"><div class="who" v-if="!isLine">{{ plain(meName) }}</div><div class="photos"><att-pending :e="e" :phone="phone" @act="k => onPendAct(e.id, k)" @noprev="onPendNoPrev(e.id)" @size="s => onPendSize(e.id, s)"></att-pending></div><div class="m-body" :class="'tone-' + lay('me').tone" v-if="e.caption">{{ e.caption }}</div></div>
        </div>
        <div class="msg doing-row" :class="'al-' + lay('them').align" v-if="doingLive" :key="'doing-' + doingLive.mail">
          <div class="m-av" v-if="lay('them').avatar"><asn-avatar :src="friendAv" :friend="friend" :status="friend.status" :hue="friend.hue"></asn-avatar></div>
          <div class="m-main"><div :class="isLine ? 'l-name' : 'who'">{{ plain(friend.nick) }}</div><asn-doing :run="doingLive" :now="doingNow" :cut="doingCut" @size="onDoingSize"></asn-doing></div>
        </div>
        <slot name="msgs-tail"><asn-ask-box v-if="askBox" :box="askBox" :body="askBody" @open="$emit('ask-open')"></asn-ask-box><asn-handover-card v-else-if="handoverShown" :busy="handoverBusy" @handover="handover(friend, $event)"></asn-handover-card></slot>
      </div>
      <div class="to-latest" v-if="showLatest"><button type="button" class="to-latest-btn" aria-label="捲到最新訊息" title="捲到最新訊息" @click="toLatest"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M12 5v13M6 12.5l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg><i aria-hidden="true"></i></button></div>
    </div>
  </div>
  <live-part v-if="!isNotice"><slot name="compose-top" :draft="draft"></slot></live-part>
  <div class="compose-row" :class="{ 'is-term': mSwitch && remoteShown }" v-if="!isNotice">
    <div class="compose-main" :class="{ 'lc-typing': lcTyping, 'lc-row': lineRow }" :style="tipRoom">
      <div class="toolbar" :class="{ 'mc-open': plusOpen, 'mc-has-dict': showDictBtn }" @click="onToolbarClick" @keydown.esc="plusOpen = false">
        <span class="tool-group" v-show="!termCompose">
          <button class="tool icon" type="button" @click="pickerOpen = !pickerOpen" :aria-expanded="pickerOpen" aria-label="表情符號" title="表情符號">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="#ffd84a" stroke="#b58a00"/><circle cx="8.6" cy="9.6" r="1.4" fill="#5a3b00"/><circle cx="15.4" cy="9.6" r="1.4" fill="#5a3b00"/><path d="M7.2 14c1.2 2.6 3 3.6 4.8 3.6s3.6-1 4.8-3.6" fill="none" stroke="#5a3b00" stroke-width="1.6" stroke-linecap="round"/></svg>
            <line-icon name="emoji"></line-icon>
          </button>
        </span>
        <button class="tool icon call" type="button" v-if="showCallBtn && noBar && !displayOnly" @click="startCall" :disabled="callActive || dictPhase !== 'idle'" aria-label="通話" title="通話：用說的跟這位夥伴對話，回信會念出來" v-show="!termCompose">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6.6 3.5l2.4-.6 1.7 4.2-1.9 1.6a11.5 11.5 0 0 0 5.5 5.5l1.6-1.9 4.2 1.7-.6 2.4a2.6 2.6 0 0 1-2.6 2C10.1 18.4 5.6 13.9 4.6 6.1a2.6 2.6 0 0 1 2-2.6z" fill="#2f9a45" stroke="#1f6b2f" stroke-width="1.2" stroke-linejoin="round"/></svg>
          <line-icon name="call"></line-icon>
        </button>
        <button class="tool icon dict" :class="{ rec: dictPhase === 'listening', busy: dictPhase === 'starting' }" type="button" v-if="showDictBtn" @click="dictClick" :disabled="callActive" :aria-pressed="dictPhase === 'listening'" aria-label="語音輸入" :title="dictTip">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><rect x="9" y="3.5" width="6" height="11" rx="3" fill="currentColor"/><path d="M5.8 11.5a6.2 6.2 0 0 0 12.4 0M12 17.7v3M8.6 20.7h6.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>
          <line-icon name="dict"></line-icon>
        </button>
        <button class="tool icon" type="button" v-if="!isRoom" @click="nudge" :disabled="nudgeCooling" aria-label="傳送震動" title="傳送震動" v-show="!termCompose">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><rect x="8.2" y="4.5" width="7.6" height="15" rx="1.8" fill="#dfeaf6" stroke="#4a5d73" stroke-width="1.4"/><circle cx="12" cy="16.6" r="1" fill="#4a5d73"/><path d="M4.6 8.5l-2 3.5 2 3.5M19.4 8.5l2 3.5-2 3.5" fill="none" stroke="#d9302b" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
          <line-icon name="nudge"></line-icon>
        </button>
        <button class="tool icon" type="button" @click="fileEl && fileEl.click()" :disabled="photoBusy" aria-label="傳照片" title="傳照片（一次可以選多張，最多 10 張；也可以直接貼上圖片）" v-show="!termCompose">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" fill="#e8f3ff" stroke="#4a5d73" stroke-width="1.4"/><circle cx="8.5" cy="10" r="1.7" fill="#f2b632"/><path d="M4.5 17l4.6-4.4 3.2 3 2.6-2.4 4.6 3.8" fill="none" stroke="#2f7d3c" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
          <line-icon name="photo"></line-icon>
        </button>
        <input ref="fileEl" type="file" accept="image/*" multiple hidden @change="pickPhoto" aria-hidden="true" tabindex="-1">
        <button class="tool icon cam" type="button" v-if="camera" @click="openCamera" :disabled="photoBusy" aria-label="拍照" title="拍照傳出（開手機的相機）" v-show="!termCompose">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M4 7.5h3.2l1.5-2.4h6.6l1.5 2.4H20a1 1 0 0 1 1 1V18a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8.5a1 1 0 0 1 1-1z" fill="#e8f3ff" stroke="#4a5d73" stroke-width="1.4" stroke-linejoin="round"/><circle cx="12" cy="13" r="3.6" fill="#fff" stroke="#2f7d3c" stroke-width="1.6"/></svg>
          <line-icon name="camera"></line-icon>
        </button>
        <input ref="camEl" v-if="camera" type="file" accept="image/*" capture="environment" hidden @change="pickCamera" @cancel="cameraCancelled" aria-hidden="true" tabindex="-1">
        <button class="tool icon" type="button" @click="docEl && docEl.click()" :disabled="photoBusy" aria-label="傳送檔案" title="傳送檔案（pdf、txt、md、json、csv、zip、docx、xlsx、pptx，單檔 25 MB 內；一次可以選多個）" v-show="!termCompose">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 2.5h8.5L19 7v14.5H6z" fill="#fff" stroke="#4a5d73" stroke-width="1.4" stroke-linejoin="round"/><path d="M14.5 2.5V7H19" fill="none" stroke="#4a5d73" stroke-width="1.4" stroke-linejoin="round"/><path d="M9 12h7M9 15.5h7" stroke="#2f7d3c" stroke-width="1.5" stroke-linecap="round"/></svg>
          <line-icon name="file"></line-icon>
        </button>
        <input ref="docEl" type="file" :accept="FILE_ACCEPT + ',image/*'" multiple hidden @change="pickPhoto" aria-hidden="true" tabindex="-1">
        <button class="tool icon" type="button" v-if="shotApi && shotOk" @click="startShot" :disabled="photoBusy || !!annot" aria-label="截圖" title="截圖（框選螢幕任一區域，可畫筆標註後傳送）" v-show="!termCompose">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M7 3v14h14M3 7h14v14" fill="none" stroke="#4a5d73" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M10 14l4-4" stroke="#d9302b" stroke-width="1.8" stroke-linecap="round"/></svg>
          <line-icon name="shot"></line-icon>
        </button>
        <button class="tool icon mic" :class="{ rec: voice && voice.state.mic.phase === 'recording', busy: voice && (voice.state.mic.phase === 'recognizing' || voice.state.mic.phase === 'starting') }" type="button" v-if="showMicBtn" @click="micClick" :aria-label="micTip" :aria-pressed="voice.state.mic.phase === 'recording'" :title="micTip">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><rect x="9" y="3.5" width="6" height="11" rx="3" fill="currentColor"/><path d="M5.8 11.5a6.2 6.2 0 0 0 12.4 0M12 17.7v3M8.6 20.7h6.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>
          <line-icon name="mic"></line-icon>
        </button>
        <!-- 對話／終端切換（手機）：一顆、放在這排最後面；字與圖示寫按了會去哪裡，不做選中樣式；沒有終端可看的夥伴不顯示 -->
        <button class="tool icon m-sw m-term-switch" type="button" v-if="mSwitch" :aria-disabled="mToggle.off ? 'true' : null" :aria-label="mToggle.label" :title="mToggle.label" @click="remoteShown ? showMsgs() : showTerm()"><img :src="mToggle.icon" alt="" width="22" height="22"><line-icon :name="mToggle.line" :size="22"></line-icon></button>
        <div class="picker" v-if="pickerOpen && (!isLine || plusOpen || lineRow)" role="menu">
          <button v-for="[code, icon] in EMO" :key="code" type="button" :title="code" @click="insertEmo(code)" role="menuitem">{{ icon }}</button>
        </div>
      </div>
      <div class="voice-install" ref="tipEl" v-if="voice && voice.state.install.needed">
        <asn-confirm v-if="!voice.state.install.busy" text="語音輸入在這台電腦上辨識，聲音不會上傳。第一次使用要先下載辨識引擎與語音模型（約 200 MB，只下載一次）。" yes="下載" @yes="voice.installStt()" @no="voice.dismissInstall()"></asn-confirm>
        <asn-status v-else kind="busy" :text="voice.state.install.text"></asn-status>
      </div>
      <div class="reply-bar" v-if="replying"><span class="reply-bar-text"><b>回覆 {{ plain(replying.author) }}</b>：{{ replying.shown }}</span><button class="reply-bar-x" type="button" @click="cancelReply" aria-label="取消回覆" title="取消回覆">✕</button></div>
      <form class="composer" @submit.prevent="send">
        <live-part><ul class="mention-menu" :class="{ 'is-slash': mention.kind === 'slash' }" ref="menuEl" v-if="mention" role="listbox" :aria-label="mention.title" @scroll.passive="syncMore" @mousedown.prevent>
          <template v-for="(o, i) in mention.options" :key="o.id">
            <li class="mention-head" v-if="o.head" role="presentation">{{ o.head }}</li>
            <li><button type="button" role="option" :class="{ on: i === mention.idx, off: o.off === true }" :aria-selected="i === mention.idx" @click="pickMention(o)"><span class="mention-name">{{ o.label }}</span><small class="mention-cards" v-if="o.cards">{{ o.cards }}</small><small class="who-badge" :class="'is-' + o.kind" v-if="o.badge">{{ o.badge }}</small><span class="mention-desc" v-if="o.desc">{{ o.desc }}</span></button></li>
          </template>
          <li class="mention-note" v-if="mention.note" role="status">{{ mention.note }}<asn-button v-if="mention.retry" level="text" @click="onDraftInput">{{ mention.retry }}</asn-button></li>
          <li class="mention-more" v-if="mentionMore" aria-hidden="true">{{ MENTION_MORE_HINT }} ▾</li>
        </ul></live-part>
        <button class="mc-plus" type="button" @click="plusOpen = !plusOpen" @keydown.esc="plusOpen = false" :aria-expanded="plusOpen" aria-label="附件與更多" title="附件與更多" v-show="!termCompose">
          <line-icon name="plus"></line-icon>
        </button>
        <!-- LINE 外觀（#1449 第三張）：「＋」旁攤開一顆圖片鈕（同一個選檔 input 與 pickPhoto），表情鈕放在輸入框內右側（同一個 pickerOpen）；其他外觀不輸出 -->
        <button class="lc-more" type="button" v-if="isLine" @mousedown.prevent @click="openLcTools" aria-label="展開附件與更多" title="展開附件與更多" v-show="!termCompose"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M9.5 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        <button class="lc-photo" type="button" v-if="isLine" @click="fileEl && fileEl.click()" :disabled="photoBusy" aria-label="傳照片" title="傳照片（也可以直接貼上圖片）" v-show="!termCompose"><line-icon name="photo"></line-icon></button>
        <live-part><textarea ref="composeEl" v-model="draft" @focus="onComposeFocus" @blur="onComposeBlur" @input="onDraftInput" @click="onDraftInput" @keydown="onComposeKey" @keydown.enter.exact="onEnter" @paste="onPaste" :placeholder="composeHint" :title="composeTitle || undefined" aria-label="輸入訊息" :disabled="composeLocked"></textarea></live-part>
        <button class="lc-emo" type="button" v-if="isLine" @click="plusOpen = false; pickerOpen = !pickerOpen" :aria-expanded="pickerOpen" :disabled="displayOnly" aria-label="表情符號" title="表情符號" v-show="!termCompose"><line-icon name="emoji"></line-icon></button>
        <div class="picker lc-picker" v-if="isLine && !lineRow && pickerOpen && !plusOpen" role="menu">
          <button v-for="[code, icon] in EMO" :key="code" type="button" :title="code" @click="insertEmo(code)" role="menuitem">{{ icon }}</button>
        </div>
        <button class="mc-dict" :class="{ rec: dictPhase === 'listening', busy: dictPhase === 'starting' }" type="button" v-if="showDictBtn" @click="dictClick" :disabled="callActive" :aria-pressed="dictPhase === 'listening'" aria-label="語音輸入" :title="dictTip">
          <line-icon name="dict"></line-icon>
        </button>
        <button class="mc-dict mc-mic" :class="{ rec: voice && voice.state.mic.phase === 'recording', busy: voice && (voice.state.mic.phase === 'recognizing' || voice.state.mic.phase === 'starting') }" type="button" v-if="showMicBtn && !showDictBtn" @click="micClick" :aria-label="micTip" :aria-pressed="voice.state.mic.phase === 'recording'" :title="micTip">
          <line-icon name="mic"></line-icon>
        </button>
        <live-part><asn-button level="primary" class="composer-send" type="submit" :aria-label="sendLabel" :disabled="composeLocked || !draft.trim()">{{ sendLabel }}</asn-button></live-part>
      </form>
    </div>
  </div>
  </div>
  <aside class="dp-side" v-if="sideCol" :class="'dp-side-' + side">
    <div class="dp-side-stack" v-show="!collapsed">
      <div class="dp-grp">
        <asn-avatar size="xl" :src="friendAv" :friend="isRoom ? null : friend" :status="friend.status" :hue="friend.hue"></asn-avatar>
        <button class="dp-fold-bar" type="button" @click="$emit('toggle-dp')" :disabled="foldLocked" :aria-label="foldTip" :aria-expanded="!collapsed" :title="foldTip">{{ barArrow }}</button>
      </div>
      <div class="dp-grp">
        <div class="dp xl" :class="'st-' + me.status" :style="{ '--h': 205 }"><span><img :src="meAv" alt=""></span></div>
        <button class="dp-fold-bar" type="button" @click="$emit('toggle-dp')" :disabled="foldLocked" :aria-label="foldTip" :aria-expanded="!collapsed" :title="foldTip">{{ barArrow }}</button>
      </div>
    </div>
    <button class="dp-fold-strip" type="button" v-if="collapsed" @click="$emit('toggle-dp')" :disabled="foldLocked" :aria-label="foldTip" :aria-expanded="false" :title="foldTip">{{ barArrow }}</button>
  </aside>
  </div>
  <!-- 對話底部那一條（開發紀律四之二）：只有兩種內容，有訊息畫訊息（一行、字多了截斷、沒有按鈕），沒有就畫額度列。訊息的先後與時間由 createBarStatus 決定。
       訊息分三段：可選的固定頭、中間 .bar-text、可選的固定尾（別台連線的「正在遠端查看」「正在遠端操控」、等待中快到期的「・1 分鐘後結束」）；固定頭尾 flex:none（不縮不截、不新增 class），放不下時只有中間用「…」截尾 -->
  <div class="typing" :class="barLook.classes" role="status" @pointerenter="opHold" @pointerleave="opRelease" @pointerdown="opPressHold" @pointerup="opPressRelease" @pointercancel="opPressRelease">
    <template v-if="barMsg"><span v-if="barMsg.head" style="flex:none" :title="barMsg.title">{{ barMsg.head }}</span><span class="bar-text" :title="barMsg.title">{{ barMsg.mid }}</span><span v-if="barMsg.tail" style="flex:none" :title="barMsg.title">{{ barMsg.tail }}</span></template>
    <template v-else-if="usageShown"><usage-bar :view="usageV" :phone="phone" @since="usageSince" @recalc="usageRecalc" @open="$emit('usage-open')"></usage-bar></template>
  </div>
  <teleport to="body" :disabled="!callApi">
    <call-view v-if="callActive" :state="call.state" :name="plain(friend.nick)" :avatar="friendAv" :hue="friend.hue" :status="friend.status" :phase-text="callApi && callApi.phaseText" @hangup="hangUp" @mute="call.toggleMute()"></call-view>
  </teleport>
  <voice-screen v-if="voiceView" :view="voiceView" @edit="voiceEdit" @retry="voiceRetry" @send="voiceSend"></voice-screen>
  <teleport to="body" v-if="annot"><annotator ref="annotEl" :blob="annot.blob" :caption="draft.trim()" :enter-sends="enterSends" :busy="annot.busy" :message="annot.msg" @done="annotDone" @cancel="annotCancel"></annotator></teleport>
  <teleport to="body" v-if="viewer">
  <div class="photo-viewer" :ref="holdViewer" tabindex="-1" :class="{ 'pv-multi': viewer.total > 1 }" role="dialog" aria-modal="true" :aria-label="viewer.doc ? '預覽文件' : '放大看照片'">
    <div class="pv-bar">
      <div class="pv-meta">
        <span class="pv-name" :title="viewer.title">{{ viewer.who || viewer.title }}</span>
        <span class="pv-sub" v-if="viewer.at">{{ viewer.at }}</span>
      </div>
      <span class="pv-count" v-if="viewer.total > 1" role="status">第 {{ viewer.n }}／{{ viewer.total }} 張</span>
      <asn-button v-if="!viewerHere" class="pv-btn pv-save" @click="saveViewer" :disabled="isSaving(viewer) || !(viewer.src || viewer.doc)" aria-label="另存" title="另存">
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><defs><linearGradient id="pvgb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8ec5f2"/><stop offset="1" stop-color="#2f78bd"/></linearGradient></defs><circle cx="12" cy="12" r="10" fill="url(#pvgb)" stroke="#245f96" stroke-width="1.2"/><path d="M12 6.2v7.4M8.6 10.6l3.4 3.4 3.4-3.4M7.4 17h9.2" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <line-icon name="save" :size="22"></line-icon>
      </asn-button>
      <asn-button class="pv-btn pv-close" @click="closeViewer" aria-label="關閉" title="關閉（Esc）">
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><defs><linearGradient id="pvgr" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f09a90"/><stop offset="1" stop-color="#c0392b"/></linearGradient></defs><circle cx="12" cy="12" r="10" fill="url(#pvgr)" stroke="#8c2a20" stroke-width="1.2"/><path d="M8.2 8.2l7.6 7.6M15.8 8.2l-7.6 7.6" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/></svg>
        <line-icon name="x" :size="22"></line-icon>
      </asn-button>
    </div>
    <div class="pv-body" :class="{ 'pv-doc': viewer.doc && viewer.doc.html }" @wheel="zoomer.onWheel" @dblclick="zoomer.onDblClick" @pointerdown="zoomer.onPointerDown($event); swipeDown($event)" @pointermove="zoomer.onPointerMove" @pointerup="zoomer.onPointerUp($event); swipeUp($event)" @pointercancel="zoomer.onPointerUp($event); swipeCancel($event)">
      <div v-if="viewer.doc && viewer.doc.html" class="m-body md-on doc-paper" v-html="viewer.doc.html" @click="onBodyClick"></div>
      <img v-if="viewer.src" class="pv-img" :class="{ zoomed: zoom.s > 1 }" :style="pvStyle" :src="viewer.src" :alt="viewer.title" draggable="false" :title="pvTall ? '滾輪往下看，按住 Ctrl 滾輪縮放；雙擊看整張' : '滾輪或雙指縮放，放大後可以拖曳；雙擊放大或還原'" @load="onPvLoad">
      <img v-else-if="viewer.thumb" class="pv-thumb" :src="viewer.thumb" alt="">
      <div class="pv-msg" v-if="viewer.msg || viewerHere" role="status">{{ viewer.msg }}<asn-button v-if="viewerOpen" @click="openSaved(viewer.id)">開啟檔案</asn-button> <asn-button v-if="viewerHere" @click="revealSaved(viewer.id)">開啟資料夾</asn-button></div>
    </div>
    <button class="pv-nav pv-prev" type="button" v-if="viewer.total > 1" :disabled="viewer.n <= 1" @click="stepViewer(-1)" aria-label="上一張" title="上一張（←）">
      <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><defs><linearGradient id="pvgb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8ec5f2"/><stop offset="1" stop-color="#2f78bd"/></linearGradient></defs><circle cx="12" cy="12" r="10.5" fill="url(#pvgb)" stroke="#245f96" stroke-width="1.2"/><path d="M14 7.5L9.5 12l4.5 4.5" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
      <line-icon name="prev" :size="26"></line-icon>
    </button>
    <button class="pv-nav pv-next" type="button" v-if="viewer.total > 1" :disabled="viewer.n >= viewer.total" @click="stepViewer(1)" aria-label="下一張" title="下一張（→）">
      <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><defs><linearGradient id="pvgb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8ec5f2"/><stop offset="1" stop-color="#2f78bd"/></linearGradient></defs><circle cx="12" cy="12" r="10.5" fill="url(#pvgb)" stroke="#245f96" stroke-width="1.2"/><path d="M10 7.5l4.5 4.5-4.5 4.5" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
      <line-icon name="next" :size="26"></line-icon>
    </button>
  </div>
  </teleport>
  <msg-menu v-if="msgMenu" :state="msgMenu" :items="menuItems" :targets="menuTargets" @pick="menuPick" @tag="menuTag" @close="closeMenu" @body="menuBody($event, onBodyClick)" @pointerdown.capture="menuTouched" @click.capture="menuRelease"></msg-menu>
</div>
<div class="pane" v-else><div class="empty-chat">{{ gone }}</div></div>`
