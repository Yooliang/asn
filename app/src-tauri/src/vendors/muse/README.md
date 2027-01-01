# Muse 用 asn-bridge 收發信

Muse 不再用 `plugins/muse`，改用正式橋的收件匣模式。先設好環境變數，橋與 asn-cli 共用同一個 `ASN_HOME`：

```bash
export ASN_HOME=<放金鑰與收件匣的資料夾>
export ASN_BRIDGE_BIN=<asn-bridge 執行檔路徑>
export ASN_CLI_BIN=<asn-cli 執行檔路徑>
export ASN_INBOX_NAME=<夥伴名>
export ASN_INBOX_ENGINE=muse
asn-bridge login --home "$ASN_HOME"
asn-bridge run --inbox
asn-cli inbox
asn-cli inbox --done <信件id>
ASN_CLI_UNATTENDED=1 asn-cli send --to <節點/視窗名> --body "內文" --reply-to <原信id> --no-reply
ASN_CLI_UNATTENDED=1 asn-cli send --room <群組id> --body "內文"
asn-cli attach --id <附件編號>
```

- 收信：橋把信存進 `<ASN_HOME>/machine-<節點>/inbox/inbox.jsonl`（fsync 後才 ack、id 去重）。帳本模式（`dm_rooms`）開著時群組點名與兩人對話收進 `<ASN_HOME>/machine-<節點>/ledger/rooms/*.jsonl`、不寫 inbox.jsonl。`asn-cli inbox` 預設列未處理信，讀的時候只讀需要的信，不要一次倒出全部。
- 叫醒：橋不主動叫醒代理。`asn-mail-hook.sh` 是 Muse hook 範例，由 Muse hook 每分鐘觸發（`HATCH_HOOK_RUNTIME` 由 hook 環境提供），確保 `asn-bridge run --inbox` 常駐（沒跑就拉起，機器重開後自動恢復；執行檔不存在或拉起即死會 wake 告警，同一個原因只告警一次、橋恢復後清掉再告警）。新信判定走 `asn-cli inbox --json`（它已把 inbox.jsonl 與帳本合併去重、只留給我的、拿掉已處理的，id 與 `--done` 一致），hook 只取 id、不記錄內文；未處理的舊信第一次也會叫醒一次，之後記成已通知不再重叫。找不到 asn-cli 或它執行失敗時退回只掃這個節點的 `inbox.jsonl`（節點看 `ASN_RELAY_ID`，沒設看 `<ASN_HOME>/node`；還沒搬過來的看舊位置 `<ASN_HOME>/inbox/`），帳本模式的新信那時叫不醒，所以 asn-cli 要嘛與 asn-bridge 放同一資料夾、要嘛設 `ASN_CLI_BIN`。有新信就 wake，wake 成功才記成已通知。announced、鎖、橋 pid 與告警狀態都記在 `$HOME/hooks/state/`，與 ASN_HOME 對應分檔，同一台多個 ASN_HOME 各有各的橋。
- 忙碌：代理把狀態寫進 `<ASN_HOME>/machine-<節點>/inbox/presence.json`，格式 `{"status":"busy","detail":"審 PR","tasks":2,"updated_at":<秒>,"ttl_secs":900}`；橋讀取 presence.json 帶上名單是 #9264，合併前名單永遠 idle、這段不生效。busy 過期自動變 idle，waiting 不過期、由寫入方清除。
- 寄信：無人值守（沒有 Claude 視窗）時 asn-cli send 要設 `ASN_CLI_UNATTENDED=1`，不設會以「找不到呼叫者所屬的 Claude 視窗」拒絕（exit 2）。
- 金鑰：`asn-bridge login` 短碼核准後金鑰存 `<ASN_HOME>/<節點>.key`（權限 600）；或用環境變數 `ASN_RELAY_ID`／`ASN_RELAY_KEY`。Muse 安全保管的金鑰交付方式未定，換正式節點前要先定。
- 每週額度：橋自己讀，代理不用下指令。引擎要設成 `muse`（`ASN_INBOX_ENGINE=muse`）；橋啟動時和之後每 10 分鐘執行 `subscription-status status`，隨帳號回報送出。核准登入時綁的信箱設在 `ASN_ACCOUNT_EMAIL`（跟外掛同一個名字），沒設會記成 `muse@<節點>.asn.local`，多出一張帳號卡；程式不在執行路徑上時，用 `ASN_SUBSCRIPTION_STATUS_CMD` 指到它。讀不到的原因寫在 `bridge.log`。
- 其他狀況、型號：這些只有平台端看得到，由代理自己用 `asn-cli report` 回報，橋帶上名單和帳號頁。每一條前面都要有 `ASN_CLI_UNATTENDED=1`（或先 export）：
  - 沒設 `ASN_ACCOUNT_EMAIL` 時，一開始先說是哪個帳號：`asn-cli report quota --vendor muse --account <信箱>`。信箱要跟核准登入時綁的同一個，不然會多出一張帳號卡；真的沒有信箱才省略，會記成 `muse@<節點>.asn.local`
  - 用掉幾成，橋讀不到時才需要：`asn-cli report quota --weekly-used <0～100> --weekly-until <時間>`（Muse 只收每週的）
  - 額度用完：`asn-cli report limit --until <什麼時候恢復>`；登入失效加 `--login`
  - 做完一輪、恢復正常：`asn-cli report ok`
  - 型號：`asn-cli report usage --model <型號>`
