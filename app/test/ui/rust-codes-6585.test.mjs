import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { codedCalls } from '../helpers/coded-calls.mjs'
import { isRustTestFile, rustShown } from '../helpers/rust-source-scan.mjs'
import { DEFAULT_LANG, setLang } from '../../ui/lib/i18n/lang.mjs'
import { hasCjk, onboardErrorText, plainMessage, renameErrorText } from '../../ui/lib/notice/plain-errors.mjs'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const ZH = JSON.parse(fs.readFileSync(path.join(ROOT, 'shared/i18n/zh-Hant.json'), 'utf8'))
const BEFORE = {
  'settings:io': '設定檔讀寫失敗，這次沒有存，稍後再試',
  'settings:unreadable': '設定檔暫時讀不到（可能被其他程式占用），這次沒有存，稍後再試',
  'settings:backup': '設定檔寫入前的備份存不下來，這次沒有存，稍後再試',
  'settings:write': '設定檔寫入失敗，這次沒有存，稍後再試',
  'settings:dir': '設定資料夾還沒決定',
  'settings:to_text': '設定內容無法轉成文字，這次沒有存',
  'settings:shape': '設定的最上層必須是物件',
  'settings:name': '存檔名稱不合格',
  'settings:too_big': '存檔太大',
  'settings:merge': '設定檔內容無法合併，這次沒有存',
  'rename:unsigned': '要先登入 ASN 帳號才能改設備名稱',
  'rename:invalid_name': '名字不合規則：1～40 字，不能含「指紋」兩個字，也不能像指紋（8 個英數字連在一起，或 4 碼＋空白＋4 碼），也不能是系統保留的名字',
  'rename:login_expired': '登入過期了，請重新登入後再改',
  'rename:unsupported': '目前不能改名，請稍後再試，或把各台 ASN 更新到最新版',
  'rename:rate_limited': '改名太頻繁，請過一分鐘再試',
  'rename:failed': '改名沒成功，請稍後再試',
  'stt:not_downloaded': '還沒下載語音辨識',
  'shot:no_monitor': '找不到這個螢幕',
  'shot:not_running': '沒有進行中的截圖',
  'shot:unsupported': '這個系統還不支援截圖',
  'shot:empty_area': '框選範圍是空的',
  'shot:small_area': '框選範圍太小',
  'shot:no_size': '讀不到螢幕大小',
  'shot:no_access': '無法存取螢幕',
  'shot:no_bitmap': '無法建立擷取用的點陣圖',
  'shot:capture_failed': '擷取螢幕失敗',
  'shot:read_failed': '讀取擷取結果失敗',
  'shot:busy': '正在截圖中',
  'voice:bad_voice': '聲音代號格式不對',
  'tts:no_text': '沒有可以念的文字',
  'tts:too_long': '一次最多念 {max} 字',
  'tts:disabled': '維護者還沒有在後台啟用念出訊息。',
  'tts:rate_limited': '念得太頻繁了，請稍後再試。',
  'tts:text_too_long': '一次最多念 {max} 字。',
  'tts:voice_failed': '語音合成暫時失敗，請稍後再試。',
  'tts:offline': '連不上 ASN。',
  'tts:failed': '念出訊息失敗。',
  'tts:not_connected': '尚未連上 ASN',
  'voice:bad_lang': '語音輸入的語言不認得',
  'voice:bad_model': '語音輸入的模型不認得',
  'avatar:bad_type': '大頭貼只接受 png 或 webp 圖片',
  'avatar:too_big': '大頭貼太大了',
  'avatar:bad_data': '大頭貼的內容不是有效的圖片資料',
  'avatar:over_limit': '大頭貼不能超過 {kb} KB',
  'avatar:type_mismatch': '圖片內容跟格式對不上',
  'quota:offline': '連線失敗',
  'quota:timed_out': '逾時',
  'quota:cannot_run': '無法執行',
  'quota:not_saved': '寫入失敗',
  'quota:no_login': '沒有登入資料',
  'quota:no_key': '找不到 key',
  'quota:no_data': '沒有回傳額度資料',
  'quota:bad_reply': '回應格式不對',
  'quota:claude_offline': 'Claude（{name}）：連線失敗',
  'quota:claude_renewing': 'Claude（{name}）：另一個程式正在換新',
  'quota:claude_no_account': 'Claude（{name}）：查不到帳號',
  'quota:claude_unclear': 'Claude（{name}）：回應看不懂',
  'quota:grok_expired': 'Grok 登入已過期，請在這台開一次 Grok 或重新登入',
  'quota:gemini_expired': 'Gemini 登入已過期，請在這台開一次 agy 或重新登入',
  'quota:minimax_expired': 'MiniMax 登入已過期，請重新輸入 key',
  'quota:claude_expired': 'Claude（{name}）登入已過期，請重新登入這個帳號',
  'quota:later': '暫時讀不到額度，稍後會自動重試',
  'quota:claude_later': 'Claude（{name}）：暫時讀不到額度，稍後會自動重試',
  'quota:renewing': '另一個程式正在換新',
  'quota:no_account': '查不到帳號',
  'quota:unclear': '回應看不懂',
  'account:offline': '連不上後台，請檢查網路',
  'account:no_reply': '讀不到後台的回應',
  'account:bad_node': '後台回的節點資料格式不對',
  'account:key_mismatch': '金鑰存到這台電腦後讀回不一致',
  'account:notices_unreadable': '通知設定暫時讀不到，請稍後再試',
  'account:no_computer': '這個帳號還沒有接上任何電腦，接上一台之後就能調整通知',
  'account:no_key': '這台電腦還沒有 ASN 金鑰，需要先登入',
  'account:name_empty': '名字不能是空的',
  'account:name_too_long': '名字最多 40 個字',
  'account:name_control': '名字不能含控制字元',
  'account:setting_unreadable': '這項設定暫時讀不到，請稍後再試',
  'account:setting_not_saved': '這項設定沒有存成，請稍後再試',
  'account:devices_bad': '設備設定格式不對',
  'account:devices_too_many': '設備設定太多',
  'account:devices_no_version': '設備設定缺少版本',
  'account:pins_bad': '釘選設定格式不對',
  'account:pins_too_many': '釘選設定太多',
  'account:pins_no_version': '釘選設定缺少版本',
  'account:no_option': '沒有這個選項，請重新選',
  'cloud:too_many': '雲端代理（或電腦）的數量已達上限，請先撤銷用不到的',
  'cloud:not_found': '找不到這個雲端代理（可能已經撤銷了）',
  'cloud:agent_name': '請輸入代理的名字（1 到 40 個字）',
  'cloud:bad_reply': '後台回的資料格式不對',
  'cloud:bad_agent': '代理資料不對',
  'cloud:device_name': '請輸入設備名（1 到 40 個字）',
  'cloud:bad_account': '要配對的帳號不對，請重新打開帳號頁再試',
  'cloud:name_length': '名字要 1 到 40 個字',
  'cloud:invalid_code': '設備碼不對、已經用過，或已經過期（10 分鐘內有效）。打錯了就改正再試；過期或用過的設備碼不能再用，請雲端代理重新給你一組',
  'cloud:account_mismatch': '代理自報的帳號和要綁的不一樣，沒有加入。請核對後重新申請。',
  'cloud:channel_self': '這是代理自己所在的頻道，不用另外帶入',
  'cloud:channel_joined': '這個頻道已經加入 ASN 了',
  'cloud:channel_rate_limited': '帶入的次數太多，請過一小時再試',
  'cloud:channel_not_found': '找不到這個頻道，請代理重新回報頻道清單',
  'cloud:bad_channel': '頻道資料不對',
  'cloud:partner_name': '請輸入夥伴的名字（1 到 40 個字）',
  'cloud:host_code_wrong': '設備碼不對，或已經過期（{minutes} 分鐘有效）。請看主機上顯示的設備碼再輸入一次',
  'cloud:too_many_tries': '輸錯太多次了，請 15 分鐘後再試',
  'cloud:id_taken': '這個節點代號已經有人用了，請換一個',
  'cloud:bad_id_prefix': '節點代號的開頭不符合這個帳號的規則，請留空讓系統自動取，或改用帳號指定的開頭',
  'cloud:nodes_full': '節點（電腦、雲端代理、無畫面主機）已達上限，請先撤銷用不到的',
  'cloud:host_code': '請輸入主機上顯示的 8 碼設備碼（例如 ABCD-2345）',
  'cloud:host_name': '請輸入這台主機的名字（1 到 40 個字）',
  'cloud:bad_node_id': '節點代號只能用英文、數字、-、_，最多 32 個字',
  'cloud:agent_code': '請輸入雲端代理給你的 8 碼設備碼（例如 ABCD-2345）',
  'account:unauthorized': '登入已失效，請重新登入',
  'account:tenant_not_yours': '這個節點還在舊的 ASN 帳號空間底下，要等舊租戶認領到你的帳號',
  'account:already_claimed': '這個節點已經被別的帳號認領了',
  'account:invalid_key': '這台電腦的節點金鑰後台不認得（可能已被換掉）',
  'account:too_many': '這個帳號的電腦數量已達上限',
  'account:tenant_inactive': '這個帳號目前停用中',
  'account:internal': '後台暫時有問題，請稍後再試',
  'account:not_found': '找不到這台設備（它不在你的帳號底下）',
  'account:asn_offline': '電腦上的 ASN 目前沒有開著，等它上線再試',
  'account:rate_limited': '剛剛更新失敗，請稍候一分鐘再試',
  'account:refused': '後台沒有接受這個要求',
  'login:bad_reply': '後台回應的格式不對',
  'login:no_token': '後台沒有回登入憑證',
  'login:offline': '連不上登入服務',
  'login:no_reply': '讀不到登入服務的回應',
  'login:refused': '登入服務拒絕（{status}）',
  'login:service_down': '登入服務暫時有問題（{status}）',
  'login:retry_later': '登入服務暫時連不上，稍後會自動再試',
  'login:just_changed': '登入狀態剛變更，請再試一次',
  'login:no_provider': '不支援這種登入方式',
  'login:busy': '已經在等登入了，請先完成或取消',
  'login:open_yourself': '沒辦法自動開啟瀏覽器，請自己開這個網址登入：{url}',
  'login:ports_taken': '本機的 {first}～{last} 埠都被占用了，沒辦法接登入回呼',
  'login:cancelled': '已取消登入',
  'login:timed_out': '登入逾時，請再試一次',
  'login:too_many': '登入回呼收到太多無關的請求，已停止',
  'login:bad_image': '不是有效的圖片',
  'login:none': '還沒有登入',
  'login:expired': '登入已過期，請重新登入',
  'saved:bad_id': '附件編號格式不對',
  'saved:gone': '找不到這個檔案，可能已被移動或刪除',
  'saved:never_saved': '還沒有存過這個檔案',
  'saved:unsure': '暫時查不到這個檔案，請稍後再試',
  'saved:no_open': '這種檔案不能直接開啟，請改按「開啟資料夾」',
  'saved:no_mark': '這個檔案不能直接開啟，請改按「開啟資料夾」',
  'saved:folder_failed': '開不了資料夾，請稍後再試',
  'saved:open_failed': '開不了這個檔案，請稍後再試',
}
afterEach(() => setLang(DEFAULT_LANG))

const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(x => (x.isDirectory() ? (x.name === 'tests' ? [] : walk(path.join(d, x.name))) : x.name.endsWith('.rs') && !isRustTestFile(x.name) ? [path.join(d, x.name)] : []))
const sources = walk(path.join(ROOT, 'app/src-tauri/src')).map(f => [f, fs.readFileSync(f, 'utf8')])
const made = new Set(sources.flatMap(([, s]) => codedCalls(s).filter(c => c.literal).map(c => c.domain + ':' + c.word)))

test('#6585 搬進字串表的句子，繁中跟搬之前逐字相同', () => {
  for (const [code, said] of Object.entries(BEFORE)) assert.equal(ZH['err.' + code.replace(':', '.')], said, code)
})

const PARAMS = { max: 2000, kb: 32, name: 'work', minutes: 10, status: 503, url: 'https://example.test', first: 49200, last: 49219 }

test('#6585 每一句都說得出英文；顯示錯誤的三個出口都照語言', () => {
  setLang('en')
  for (const [code, said] of Object.entries(BEFORE)) {
    const thrown = Object.assign(new Error(said), { code, params: PARAMS })
    for (const show of [plainMessage, onboardErrorText, renameErrorText]) {
      assert.ok(!hasCjk(show(thrown)), `${show.name} ${code}：${show(thrown)}`)
      assert.equal(show(`[${code}]${JSON.stringify(PARAMS)} ${said}`), show(thrown))
      assert.doesNotMatch(show(thrown), /[{}]/)
    }
  }
})

test('#6588 字串表裡電腦版的錯誤句，程式都還在用；代碼不直接寫在句子前面', () => {
  const domains = new Set([...made].map(c => c.split(':')[0]))
  const kept = Object.keys(ZH).filter(k => k.startsWith('err.') && domains.has(k.split('.')[1])).map(k => k.slice(4).replace(/_(one|other)$/, '').replace('.', ':'))
  assert.deepEqual(kept.filter(c => !made.has(c)), [])
  assert.deepEqual(Object.keys(BEFORE).filter(c => !made.has(c)), [])
  const byHand = sources.flatMap(([f, s]) => [...rustShown(s).matchAll(/"\[([a-z][a-z0-9_]*:[a-z][a-z0-9_]*)\]/g)].map(m => `${path.basename(f)} ${m[1]}`))
  assert.deepEqual(byHand, ['err_code.rs auth:signed_out'], '改用 coded(…)；尚未登入那句在 #6582')
})
