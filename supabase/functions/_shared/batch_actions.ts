// #2505：後台「一次收一批」的登記表。每個吃陣列的地方都要寫明「壞一筆時怎麼處理」，守門測試（batch_actions_test.ts）
// 掃 supabase/functions 的原始碼：新增一處吃陣列的檢查沒登記在這裡就紅（舊的登記已經不在原始碼也紅）。
//
// rule：
//   drop_one       壞的那一筆只丟那一筆、其餘照收、照回成功（有丟才在回應多帶 dropped；見 #2500 roster、#2505 partner_sync）
//   whole_batch    壞一筆整批拒絕或整批不寫。目前已知的缺口，不是設計：要改請另開單，改好後把這裡改成 drop_one
//   keep_whole     評估後刻意整批：丟一筆比整批退回更糟。note 要以「評估後維持（#單號）：」開頭寫理由
//   single_request 陣列是「同一則請求」的內容（例如一個確認框的選項），不是一批各自獨立的條目，壞了整則請求拒絕才對
//   read_only      只讀取、不寫入；壞條件整批拒絕即可
//   not_input      不是外來資料的輸入檢查（例如解析資料庫回來的結果），壞了就當沒有
//
// 登記方式：file＝相對 supabase/functions 的檔案；expr＝原始碼裡那段 `!Array.isArray(…)` 的原文；times＝這個檔案裡出現幾次。
// 掃描只認「!Array.isArray(…)」，且排除「typeof x === "object" && !Array.isArray(x)」那種判斷是不是物件的寫法。
// action 是對外動作名（沒有單一動作或是共用函式就填 null，label 寫它的用途）。
export type BadEntryRule = "drop_one" | "whole_batch" | "keep_whole" | "single_request" | "read_only" | "not_input";

export interface BatchSite {
  file: string;
  expr: string;
  times: number;
  action: string | null;
  label: string;
  rule: BadEntryRule;
  note: string;
}

export const BATCH_RULES: readonly BadEntryRule[] = ["drop_one", "whole_batch", "keep_whole", "single_request", "read_only", "not_input"];

export const BATCH_SITES: readonly BatchSite[] = [
  // ---- 設備與夥伴回報（電腦端、Node 橋）
  { file: "relay/index.ts", expr: "!Array.isArray(b.agents)", times: 1, action: "roster", label: "視窗名單", rule: "drop_one", note: "名單本身不是陣列才整份拒絕；每一筆的檢查在資料庫 asn_relay_roster，只丟壞的那筆並回 dropped（#2500）" },
  { file: "_shared/partners.ts", expr: "!Array.isArray(ws)", times: 1, action: "partner_sync", label: "夥伴編號同步", rule: "drop_one", note: "名單本身不是陣列或超過 100 筆才整份拒絕；名字壞的那筆只丟那筆，回 dropped（#2505）" },
  { file: "_shared/partner_usage.ts", expr: "!Array.isArray(raw)", times: 1, action: "partner_sync", label: "夥伴用量（用量列）", rule: "drop_one", note: "usage 不是陣列或超過 100 列只放棄用量、夥伴同步照常；某一列的對話編號／六個數字格式壞只丟那一列，其餘照收（#2708；後台 asn_relay_partner_usage_put 也是壞列只丟那一列並回 dropped 與 dropped_reasons）" },
  { file: "_shared/partners.ts", expr: "!Array.isArray(l)", times: 2, action: null, label: "解析資料庫回的 dropped 與 refused", rule: "not_input", note: "資料庫回應" },
  { file: "_shared/partner_status.ts", expr: "!Array.isArray(members)", times: 1, action: null, label: "把夥伴狀態併進資料庫回的名單", rule: "not_input", note: "資料庫回應" },
  { file: "_shared/roster.ts", expr: "!Array.isArray(l)", times: 1, action: null, label: "解析資料庫回的門鈴主題", rule: "not_input", note: "資料庫回應" },
  { file: "_shared/line_push.ts", expr: "!Array.isArray(data?.targets)", times: 1, action: null, label: "解析資料庫回的 LINE 推播名單", rule: "not_input", note: "資料庫回應；不是陣列就整次不推，名單裡格式不對的那一筆跳過" },
  { file: "_shared/account_switch.ts", expr: "!Array.isArray(b.accounts)", times: 1, action: "acct_report", label: "帳號回報", rule: "drop_one", note: "名單本身不是陣列或超過 20 筆才整份拒絕；某個帳號的 vendor／email／plan／旗標格式壞只丟那一個，回 dropped 與 dropped_reasons（#2510；Edge 與資料庫的 asn_relay_acct_report、asn_relay_acct_roster_report 都是）" },
  { file: "_shared/account_switch.ts", expr: "!Array.isArray(ids)", times: 1, action: null, label: "解析資料庫回的 dropped", rule: "not_input", note: "資料庫回應" },
  { file: "_shared/account_switch.ts", expr: "!Array.isArray(v)", times: 1, action: "acct_report", label: "帳號額度視窗", rule: "drop_one", note: "壞的那一窗略過，其餘留下" },
  { file: "_shared/read_sync.ts", expr: "!Array.isArray(raw)", times: 1, action: "read_sync", label: "已讀位置", rule: "drop_one", note: "名單本身不是陣列或超過 100 筆才整份拒絕；某一筆的 key／at 格式壞只丟那一筆，其餘照收，回 dropped（筆數）與 dropped_reasons（#2511；Edge 與資料庫的 asn_relay_read_sync 都是）" },
  { file: "_shared/usage.ts", expr: "!Array.isArray(raw)", times: 1, action: "usage_report", label: "每小時用量", rule: "drop_one", note: "名單不是陣列、空或超過 48 筆才整份拒絕；某一列的 hour／七個計數欄位格式壞只丟那一列，其餘照收，回 dropped（筆數）與 dropped_reasons（#2512；Edge 與資料庫的 asn_relay_usage_report 都是）" },
  { file: "_shared/mux_down_notice.ts", expr: "!Array.isArray(b.failed)", times: 1, action: "mux_resume_notice", label: "沒接回的夥伴名單", rule: "drop_one", note: "名單不是陣列、超過 100 筆或人數對不上才整則拒絕；名字空、過長或不是字串的只丟那一個（在名單裡以空字串占位、資料庫清名字時會略過），其餘照收並回 dropped（#2506、PR #2515）" },
  { file: "_shared/mux_down_notice.ts", expr: "!Array.isArray(names)", times: 1, action: "mux_resume_notice", label: "被改回存檔名的夥伴名單", rule: "drop_one", note: "選填欄位：不是陣列或超過 100 筆只放棄這個欄位、通知照寄；名字空、過長或不是字串的只丟那一個，其餘照收（#2498）" },
  { file: "_shared/report.ts", expr: "!Array.isArray(b.nodes)", times: 1, action: "report_get", label: "要查的節點", rule: "read_only", note: "只讀取，任一節點代號格式不對就整批拒絕" },
  { file: "_shared/launch.ts", expr: "!Array.isArray(v)", times: 2, action: "roster", label: "啟動設定摘要裡的模型清單（pi 模型、各廠牌模型）", rule: "drop_one", note: "不合格的條目略過，不整份拒收" },
  { file: "_shared/launch.ts", expr: "!Array.isArray(models)", times: 1, action: "roster", label: "單一廠牌的模型清單", rule: "drop_one", note: "壞的條目 continue" },
  { file: "_shared/launch.ts", expr: "!Array.isArray(l.profiles)", times: 1, action: "roster", label: "啟動設定摘要（profiles）", rule: "drop_one", note: "profiles 或 cwd_allow 不是陣列時整份摘要 bad_request（結構層級）；某一筆啟動設定不是物件或編號不合規只丟那一筆，超過 20 筆丟後面的（終端項目保住名額），回 launcher_dropped（#2506）" },
  { file: "_shared/launch.ts", expr: "!Array.isArray(l.cwd_allow)", times: 1, action: "roster", label: "啟動設定摘要（cwd_allow）", rule: "drop_one", note: "某一個資料夾不是字串或超過 260 字只丟那一個，超過 50 個或整份超過 16000 位元組從後面丟，回 launcher_dropped（#2506）" },
  { file: "_shared/legacy_env.ts", expr: "!Array.isArray(v)", times: 1, action: "roster", label: "還在用的舊環境變數名", rule: "drop_one", note: "不合格的名字略過" },
  { file: "_shared/cloud_channels.ts", expr: "!Array.isArray(list)", times: 1, action: "cloud_channels_report", label: "雲端代理回報的頻道清單", rule: "keep_whole", note: "評估後維持（#3534）：清單是整份取代，沒回報的頻道會從清單拿掉；只丟壞的那一筆等於把那個頻道從清單刪掉，整批 400 讓代理修好再報，每批最多 50" },
  { file: "_shared/attachments.ts", expr: "!Array.isArray(v)", times: 1, action: "send", label: "寄信附件編號", rule: "single_request", note: "同一封信的附件，壞編號整封信退回" },
  { file: "_shared/attachments.ts", expr: "!Array.isArray(messages)", times: 2, action: null, label: "整理要回傳的信件", rule: "not_input", note: "內部資料" },
  { file: "_shared/agent_inbox.ts", expr: "!Array.isArray(ids)", times: 1, action: "ack", label: "確認收信編號（單一視窗）", rule: "keep_whole", note: "評估後維持（#2506）：編號是後台自己發的，用戶端只回送領到的編號、每批最多 100；壞一個代表用戶端有錯，整批 400" },
  { file: "relay/index.ts", expr: "!Array.isArray(ids)", times: 2, action: "ack", label: "確認收信編號", rule: "keep_whole", note: "評估後維持（#2506）：同上（節點版）" },
  { file: "_shared/screen_read.ts", expr: "!Array.isArray(v.options)", times: 1, action: "screen_read_ask", label: "請別台讀的選項", rule: "single_request", note: "同一個畫面的選項" },
  { file: "_shared/seconds_left.ts", expr: "!Array.isArray(rows)", times: 1, action: null, label: "替詢問清單補剩餘秒數", rule: "not_input", note: "資料庫回應" },
  { file: "_shared/perm_request.ts", expr: "!Array.isArray(options)", times: 1, action: "perm_req_create", label: "權限框選項", rule: "single_request", note: "同一個確認框的選項" },
  { file: "_shared/perm_request.ts", expr: "!Array.isArray(of)", times: 1, action: "perm_req_create", label: "權限框完整選項", rule: "single_request", note: "同上" },
  { file: "_shared/perm_request.ts", expr: "!Array.isArray(v.options)", times: 1, action: "perm_req_reading", label: "權限框選項的解讀", rule: "single_request", note: "同一個確認框的解讀" },
  { file: "_shared/resume_marks.ts", expr: "!Array.isArray(list.rooms)", times: 1, action: null, label: "補漏算群組清單的版本", rule: "not_input", note: "資料庫回應；不是陣列就列進 unsure，請用戶端自己拿" },
  { file: "_shared/rooms.ts", expr: "!Array.isArray(r.data?.rooms)", times: 1, action: null, label: "收發室問群組清單，只回收發室會讀的欄位", rule: "not_input", note: "資料庫回應；不是陣列就照原樣回" },
  { file: "_shared/term_request.ts", expr: "!Array.isArray(b.options)", times: 1, action: "term_req_create", label: "終端代答選項", rule: "single_request", note: "同一個代答請求的選項" },
  { file: "_shared/device_replace.ts", expr: "!Array.isArray(d.cards)", times: 1, action: null, label: "解析資料庫回的換機卡片", rule: "not_input", note: "資料庫回應" },
  { file: "_shared/pairs.ts", expr: "!Array.isArray(raw)", times: 1, action: "room_ack", label: "處理完的訊息編號", rule: "drop_one", note: "名單本身不是陣列或超過 100 筆才整份拒絕；格式壞的編號只丟那一筆，其餘照記，回 dropped（#3069）" },
  { file: "_shared/pairs.ts", expr: "!Array.isArray(params.attachment_ids)", times: 1, action: "room_post", label: "重送時的附件編號", rule: "single_request", note: "同一則訊息的附件；格式已由寄信附件那一列檢查，這裡只決定要不要查重送" },
  { file: "_shared/push_ctl.ts", expr: "!Array.isArray(data?.users)", times: 1, action: null, label: "解析資料庫回的推播收件人", rule: "not_input", note: "資料庫回應；不是陣列就整次不推，格式不對的那一筆跳過" },
  { file: "_shared/rooms.ts", expr: "!Array.isArray(res.data?.wake_info)", times: 1, action: null, label: "解析資料庫回的喚醒資訊", rule: "not_input", note: "資料庫回應" },
  { file: "_shared/account.ts", expr: "!Array.isArray(v)", times: 3, action: null, label: "帳號設定清單（排序／顯示／移除、聊天置頂、專案）", rule: "keep_whole", note: "評估後維持（#2506）：整份取代加版本號，只寫一部分會讓版本號相同、各台內容不同而互相覆蓋；用戶端讀寫前已整理過" },
  { file: "_shared/groups.ts", expr: "!Array.isArray(v)", times: 1, action: null, label: "建群組／邀請的視窗鍵清單", rule: "keep_whole", note: "評估後維持（#2506）：人當場勾選、畫面看得到錯誤，悄悄少帶一位更糟" },
  { file: "_shared/rooms.ts", expr: "!Array.isArray(v)", times: 1, action: null, label: "群組自動收入的開頭字串", rule: "keep_whole", note: "評估後維持（#2506）：目前沒有呼叫端（只有測試）；套用規則時 matchAutoJoins 本來就略過壞的字串" },
  { file: "_shared/site_write.ts", expr: "!Array.isArray(v)", times: 1, action: null, label: "官網內容的文字清單", rule: "single_request", note: "同一筆官網記錄的內容，少一條會公開出缺漏的頁面；回應指出是哪個欄位（#2506）" },
  { file: "_shared/site_write.ts", expr: "!Array.isArray(r)", times: 1, action: null, label: "官網內容的關聯編號", rule: "single_request", note: "同上" },
  { file: "_shared/link_gone.ts", expr: "!Array.isArray(list)", times: 1, action: "link_gone", label: "常駐層回報的斷線設備", rule: "keep_whole", note: "評估後維持（#8822）：只有我們自己的常駐層會送，設備編號在接下連線時就驗過；格式不對代表兩邊版本對不上，整批退回，那幾台照原本的有效期離線" },
];
