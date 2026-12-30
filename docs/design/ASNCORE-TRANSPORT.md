# 核心收發信的傳輸契約

核心（`app/ui/lib/core/core.mjs` 的 `AsnCore`）要跟外面收發信，只認這一頁列的十二個方法。名單在 `app/ui/lib/core/transport-contract.mjs` 的 `MAIL_TRANSPORT_METHODS`；建立核心時由同檔的 `pickMailTransport` 挑出這十二個，多傳的一律忽略。

這是插件化路線（#935）第 1 步（#1916）定下來的界線：開終端、啟動夥伴、換模型這些電腦功能不是信，不准經由核心的傳輸進來。

## 十二個方法

「核心」欄寫沒有這個方法時核心會怎樣；「平台」欄寫三種平台有沒有給；「逾時」是核心自己等多久就放棄。

| 方法 | 傳進去 | 回傳 | 核心 | 平台 | 逾時 |
|---|---|---|---|---|---|
| `list` | 無 | `{ members }`，每台設備和它的夥伴 | 一定要有 | 都有 | 60 秒 |
| `inbox` | 無 | `{ messages }`，還沒收的信 | 一定要有 | 都有 | 120 秒 |
| `ack` | 信的編號陣列 | 不看內容 | 一定要有 | 都有 | 120 秒 |
| `send` | 一封信或一次震動：`to_node`、`to_agent`、`body`、`reply_to`、`from_agent`、`expects_reply`、`client_id`、`nudge`、`voice`，收件人不是 ASN 的視窗時再加 `person: true` | `{ id }` | 一定要有 | 都有 | 核心不設 |
| `history` | `node`、`agent`、`partnerId`、`before`、`limit`；帳本那一層另外多傳一個 `held` | `{ messages }` | 沒有就不補歷史 | 都有 | 60 秒 |
| `sentStatus` | 信的編號陣列 | 狀態列的陣列 | 沒有就不更新已收、已讀的勾 | 都有 | 60 秒 |
| `readSync` | `{ marks }` | `{ marks }`，其他設備讀到哪 | 沒有就不跟其他設備對已讀 | 都有 | 60 秒 |
| `avatar` | 設備編號 | `{ avatar }` | 沒有就不抓任何大頭貼 | 都有 | 60 秒 |
| `partnerAvatar` | 夥伴代號 | `{ avatar }` | 沒有就不抓夥伴的大頭貼 | 都有 | 60 秒 |
| `setAvatar` | 圖片的 data 網址；`null` 是移除 | `{ avatar_updated_at }` | 沒有就回「這個版本不支援大頭貼」 | 都有；網頁叫了會回不支援 | 核心不設 |
| `sendAttachment` | 一個檔：收件人（不是 ASN 的視窗時再加 `person: true`）、`kind`、`name`、`data`、`caption`、`reply_to`、`client_id`，照片再加 `width`、`height`、`thumb` | `{ id, attachment_id, name, bytes, missing_note }` | 沒有就回「這個版本不能傳照片或檔案」 | 都有 | 核心不設 |
| `localWindows` | 無 | 這台電腦上開著的夥伴視窗陣列 | 沒有就不看本機視窗 | 只有電腦 | 3 秒 |

逾時的 60 秒是建立核心時的 `stepMs`：`inbox`、`ack` 是它的兩倍，`localWindows` 是它和 3 秒取小的。

「平台一定要給」由 `app/ui/shells/transports.mjs` 的 `transportsFor` 檢查，少一個就丟錯。`localWindows` 只有電腦有，不在那份檢查裡，由 `app/test/ui/mail-transport-1916.test.mjs` 的固定名單守住。

## 錯誤

- 失敗一律丟 `Error`，`message` 是可以直接給人看的白話；有代號的另外放在 `code`（例如 `auth:tenant_inactive`）。原文由 `app/ui/lib/core/tauri.mjs` 的 `invoke` 寫進記錄。
- 逾時由核心丟，`message` 是方法名加「逾時」。
- 核心不改錯誤內容，也不會因為白名單多包一層。

## 為什麼 `rooms` 和 `pair` 不在裡面

- `pair` 是一對一對話用的。`app/ui/lib/chat/pair-transport.mjs` 的 `withPairs` 先包好 `inbox`、`send`，包完才交給核心，核心不知道有它。
- `rooms` 是群組清單，核心不管群組。

所以平台給的收發信那一包（電腦是 `mailTransport`，手機、網頁是 `relayApi`）比契約多這兩個。

## 要加方法時

1. 先想清楚它是不是信。不是信的放進 `transportsFor` 的其他組，不要進核心。
2. 改 `MAIL_TRANSPORT_METHODS`、這一頁的表、`app/test/ui/mail-transport-1916.test.mjs` 的固定名單。
3. 三種平台都要給的，加進 `makeRelayApi` 和 `TRANSPORT_METHODS.relay`；只有電腦有的，加進 `mailTransport`。
4. 決定要不要逾時；要的話加進 `core.mjs` 建構時包逾時的那份名單。
