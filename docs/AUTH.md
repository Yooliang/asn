# 登入與帳號對應設備

## 現況

- 新後台（Supabase `asn`）已啟用 **Google** 與 **GitHub** 登入（Supabase Auth）；同一個電子郵件的兩種登入自動連結成同一個帳號（D4）。
- Google：OAuth 同意畫面已發布；需要的「應用程式首頁、隱私權政策、服務條款」由官網提供（`https://myasn.app`、`/privacy`、`/terms`；舊網域 asnmessenger.web.app 並存，授權網域加新不刪舊）。
- **第一期「登入與認領」已實作**（見下一節）：ASN 桌面版一鍵登入、每個帳號一個租戶（D3）、新電腦自動建立節點與金鑰、舊電腦登入後自動綁定現有節點、管理者一次性認領舊租戶。內建收發室橋是之後幾期，這期沒有。
- 還沒做：真人好友（見 [design/ONBOARDING.md](design/ONBOARDING.md)）。
- 雲端代理也可以自己申請：代理拿到 8 碼設備碼（10 分鐘內有效、只能用一次）交給人，人在帳號頁那個帳號卡片的「雲端」欄按「配對」貼上，就核准並綁到那個帳號；金鑰只發給代理（#3521，見 [design/ONBOARDING.md](design/ONBOARDING.md) 4.5.2）。

## 第一期：登入與認領（已實作）

### 流程

開 ASN 先檢查登入狀態（Rust 端 `account.rs`／`auth.rs`：更新憑證存在 DPAPI 加密檔）。**沒登入就顯示登入畫面，舊電腦（已有節點金鑰）也一樣要登入一次。** 登入成功後金鑰自動處理，使用者不用按任何「連到帳號」的鈕。

```
開機 → 登入了嗎？
  ├─ 已登入 ─────────────────────────────────────────────→ 進名單
  │             （已有節點金鑰：背景每次啟動自動 node_claim 一次，見下）
  └─ 沒登入 → 登入畫面（用 Google／GitHub 登入）
        ▼
  ① Rust 產生 PKCE 驗證碼＋state，在 127.0.0.1:49200～49219 開一次性小伺服器
  ② 系統瀏覽器開 <後台>/auth/v1/authorize?provider=…&redirect_to=http://127.0.0.1:<埠>/callback?state=…&code_challenge=…
  ③ 使用者在 Google／GitHub 登入 → 後台導回 http://127.0.0.1:<埠>/callback?state=…&code=…
  ④ Rust 驗 state、收下授權碼、回「登入完成」靜態頁、關伺服器（5 分鐘沒回呼也關）
  ⑤ Rust 用授權碼＋驗證碼向 /auth/v1/token?grant_type=pkce 換權杖
        存取憑證只放記憶體；更新憑證存 DPAPI 加密檔（%APPDATA%\tw.irori.asn\login.bin）
  ⑥ relay?action=account_bootstrap   （Bearer 登入憑證）→ 第一次就建立這個帳號的租戶
  ⑦ 自動處理金鑰（`auth_bind`）：
       這台沒有節點金鑰 → node_create：後台發新金鑰（只回這一次）→ Rust 寫 ~/.asn/<節點>.key（權限只給本人）與 node
                          → ASN 自動重新啟動進名單
       這台已有節點金鑰（~/.asn 的現有節點）→ node_claim：Bearer 登入憑證＋x-relay-key 現有金鑰，
                          節點的 owner_user 設成此帳號，金鑰不變 → 直接進名單
                          └ 回 tenant_not_yours（舊租戶還沒被管理者認領）→ **不擋使用**，照常用現有金鑰進名單
                          └ 回 already_claimed（這台是別的帳號的）→ 換到他自己的節點和資料夾，重新開啟（見「換一個 ASN 帳號登入」）
```

**綁定失敗不擋使用，只有換人登入、還沒換好節點的時候例外。** 已有金鑰的電腦 node_claim 沒成功（舊租戶還沒被認領、連不上後台、…），照常進名單；之後**每次啟動，只要已登入就在背景再試一次**（開機後約 2 秒），管理者認領舊租戶後下次啟動就自動綁上。設定「個人」頁的登入區用小字提示：「這台電腦尚未綁到你的帳號（管理者認領後會自動完成）」。

**登出**：通知後台作廢這次登入、清掉本機登入權杖，ASN 重新啟動並回到登入畫面。**節點金鑰照樣保留，不刪。**

電腦版登出時可以選「關掉 AI 夥伴」（預設選著，#9045）：

- 選了：先把開著的夥伴寫進他自己資料夾的 `logout-partners.json`（代號、名字、哪一家、對話編號、工作資料夾、權限旗標、是不是隱藏，沒有對話內容），再關夥伴，最後才登出。名單寫不進去、或有人關不掉，就不登出，畫面講原因。
- 終端裡的 Codex 夥伴一樣記進名單、登入後接回同一段對話（#9173），要開著 `ASN_CODEX_MANAGE`。沒開，或那段還沒有對話紀錄、找不到是哪個視窗的，照其他 AI（例如 Grok）處理：一起關，登入後要自己再開。
- 登入之前，重開 ASN 或重開機都停在登入畫面：收發室不啟動，不領信，夥伴不會自己開。他登入後照名單接回同一段對話，沒有天數限制。
- 沒選：夥伴繼續工作，照常收發信；名單照記，他再登入時，中間重開過機才照名單補接。
- 登入過期不算登出，夥伴照常工作。

**換一個 ASN 帳號登入**：每個人在這台有自己的節點和自己的資料夾。換人登入就直接換到他那一份，不用選，也不刪任何人的東西。

1. 後台說這台現在的節點是別人的，就找這個人在這台用過的節點（記在 `~/.asn/people.json`，登入的人只記雜湊），用留著的金鑰問後台，認得就換過去。
2. 沒來過、或金鑰不能用了，就替他建節點。同一個帳號加同一台電腦，後台給回同一個編號，不會變成兩台。被移除又加回來、拿到新編號的，第一次開啟時把他舊資料夾裡的對話和設定接過來，舊的留著。
3. 金鑰寫好，最後才改「這台現在是哪個節點」，然後重新開啟，回到登入畫面對過一次就進名單。中間斷網或當機都留在登入畫面，兩個人的資料都沒動；按「再試一次」、或下次開啟會接著做。

- 前一個人的資料夾、節點金鑰、開著的終端視窗都不動，他再登入就接回來。登出時選了關掉夥伴的，名單也留在他自己的資料夾，等他登入才接回。他的設備清單裡，這台在他登出期間是離線。
- **背景的夥伴會停**：背景模式的 Gemini、Grok 是 ASN 帶著跑的，換人時 ASN 會重新開啟，它們跟著結束，等主人登入再接回原本的對話。開在終端視窗裡的不受影響。
- 手機一樣分開。「收到的檔案」和看電腦畫面的驗證記號由外殼直接讀寫，留在原位；換人登入時，上一個人的驗證在登出那一刻就作廢。
- 節點用環境變數指定（`ASN_RELAY_ID`、`ASN_RELAY_KEY`）、設了 `ASN_DATA`、或 `ASN_OWN_WINDOWS=0` 關掉分開時，不能在這台換人，登入畫面會說明，請用回原本的帳號。已經分開的，關掉之後照用自己的資料夾。
- **裝回舊版要小心**：舊版不認得個人資料夾，誰登入都會讀原位那一份（第一個用新版的人搬家之前的對話和設定）。

登出後仍記得上次是哪個帳號（只記雜湊）：登入的不是同一位、又連不上後台時，留在登入畫面，連上了再試。**網頁版不一樣**：資料在瀏覽器裡，換帳號登入時先停下來問；改成我的只刪這個瀏覽器存的，外觀和這次的登入留著。程式在 `accounts/account/account_switch.rs`、`device/people.rs`、`paths/own_data.rs`；網頁版在 `ui/lib/account/account-switch.mjs`、`ui/parts/other-account-choice.mjs`。

**沒有「不登入也能用」這條路。** 沒登入就停在登入畫面，已有節點金鑰的電腦也一樣；背景收發信和夥伴照常工作。以前按過「暫時不登入」的電腦，開起來會清掉那個記號（資料夾裡的 `login_skipped`），要登入才進得了名單。沒有畫面的 Linux 主機用 `asn-bridge`，不走這個畫面，不受影響。

### 為什麼用本機回送位址（127.0.0.1），不用自訂網址協定

| | 本機回送位址（採用） | 自訂網址協定（tauri 的 deep-link） |
|---|---|---|
| 開發模式（`npm start`） | 可直接測 | Windows 要寫登錄檔才會導回，開發模式很難測 |
| 安裝方式 | 不動登錄檔 | 安裝時註冊登錄檔；移除、搬位置容易殘留 |
| 瀏覽器行為 | 導回後立刻有頁面可顯示「登入完成」 | 瀏覽器會跳「要開啟 ASN 嗎？」的確認 |
| 被搶 | 同一台電腦的別的程式也能綁 127.0.0.1，但綁不到我們已占用的埠；有 state、PKCE 驗證碼、Host 檢查，截到授權碼也換不到權杖 | 別的程式可註冊同名協定搶授權碼（仍受 PKCE 保護） |
| 防火牆 | 只綁迴路介面，不對外，不跳 Windows 防火牆提示 | 無 |
| 缺點 | 埠可能被占（已準備 20 個） | 需要單一執行個體機制把網址轉給執行中的程式 |

結論：Windows 上回送位址比較可靠（不依賴登錄檔、不依賴瀏覽器是否允許開啟外部協定），所以採用；ONBOARDING 3.2 節也是這個選擇。

### 要在 Supabase 後台設定的（由管理者做，不進 repo）

Authentication → URL Configuration → **Redirect URLs** 加入以下 22 條（電腦版的回送位址逐個列出比萬用字元安全；`?state=…` 對 `http://127.0.0.1` 這類本機位址不用列，但非本機位址比對時**不會**忽略查詢字串，所以網頁版要用結尾 `/**` 那條）：

```
http://127.0.0.1:49200/callback
http://127.0.0.1:49201/callback
…（依序到）…
http://127.0.0.1:49219/callback
https://web.myasn.app/**
https://asn-message.web.app/**
```

最後兩條給網頁版（`site_webapp/deploy.mjs` 的 `WEBAPP_BASES`）：網頁版登入完成後導回打開登入的那個網址再加 `?state=`（`app/ui/lib/account/browser-login.mjs` 的 `returnUrl`），根網址也是登入入口（#6033），所以要用結尾 `/**`，只列長網址 `pages/list/list.html` 接不住根網址。不在清單裡的網址照舊不收。

下面六條是以前給官網 8 碼核准頁用的，頁面已經拿掉（#4161）。以前加過的要從後台移除，新架設的不用加：

```
https://myasn.app/link/
https://myasn.app/link/**
https://www.myasn.app/link/
https://www.myasn.app/link/**
https://asnmessenger.web.app/link/
https://asnmessenger.web.app/link/**
```

Site URL 不用改。Google 與 GitHub 的授權回呼網址仍是 Supabase 提供的那一條，不用動。

### 部署順序

1. 套用 migration `supabase/migrations/20261021030000_account_login.sql`（只新增欄位、表、函式，不改既有資料；回復：`supabase/rollback/20261021030000_account_login_down.sql`）。
2. 部署 Edge Function `relay`（`node release/backend_deploy.mjs fn`，見 `BACKEND.md`；`verify_jwt` 維持 false，因為舊的節點動作用金鑰、不用登入憑證；新動作在函式內自己驗登入憑證）。
3. 在 Supabase 後台加上面 22 條 Redirect URLs。
4. 發 ASN 新版（舊版 ASN 不認得登入，照常運作）。
5. 管理者登入一次後，執行一次性的舊租戶認領（下一節）。

先 1、2 再 4：新版 ASN 打到還沒部署的後台時，登入會得到「後台沒有接受這個要求」。

### 舊的 16 個節點：管理者認領舊租戶（一次性）

現有節點都在舊租戶（序號 1），`owner_user` 是空的。D3 的決定是由管理者認領整個舊租戶：

1. 用管理者自己的 Google／GitHub 在任一台 ASN 登入一次（後台會替這個帳號建一個空租戶——別擔心，下一步會處理）。
2. 在 Supabase 的 SQL 編輯器執行：

   ```sql
   select public.asn_admin_adopt_tenant('管理者的 email');          -- 預設租戶序號 1
   ```

   函式會：找到該 email 的帳號 → 若它剛才自動建的空租戶底下沒有任何節點就刪掉（有節點就拒絕，回 `user_has_nodes`）→ 把舊租戶的 `owner_user` 設成此帳號 → 把舊租戶底下 `owner_user` 為空的節點全部掛到此帳號。回傳 `{"ok":true,"nodes_claimed":N}`。
   其他錯誤：`user_not_found`（email 沒登入過）、`tenant_owned`（舊租戶已經被別的帳號認領）。
3. 重開 ASN（已登入就會在背景自動綁定），設定 → 個人，應該看到「這台電腦已連到你的帳號，帳號底下共有 16 台電腦」。
4. 認領前，舊租戶的節點在別的帳號登入時，自動綁定會得到 `tenant_not_yours`，這台電腦照常使用但不會綁上，這是刻意的：避免舊租戶被不相干的人認領。認領之後，已登入的舊電腦下次啟動會自動綁上。

### 後端動作

都在 `relay` 函式，網址 `?action=<動作>`，POST；驗證用 `Authorization: Bearer <Supabase 存取憑證>`（函式內用 `auth.getUser` 驗，匿名使用者不收）。程式在 `supabase/functions/_shared/account.ts`。

| 動作 | 輸入 | 輸出／說明 |
|---|---|---|
| `account_bootstrap` | 無 | 沒有租戶就建（代號前綴 `t<序號>-`）；回 `{created, user, tenant, nodes}`（名下節點，不含金鑰） |
| `account_name` | 無 | 讀／改帳號層的「我的名字」（所有設備共用，存 `relay.tenants.owner_name`）：沒帶 `name` ＝讀，帶 `name`（1～40 字）＝改；回 `{name}`。信頭「寄件人：…」說明行的名字用它，見 design/MAIL-HEADER.md |
| `node_create` | `{name, machine, device_id}` | 建節點（歸此帳號與其租戶），回 `{id, key, bell_topic, rotated}`；**金鑰只在這次回應出現**，資料庫只存雜湊。同帳號同 `device_id` 重送＝換新金鑰（舊的立即失效，解決「回應遺失」）。每個帳號預設最多 40 個節點、可對單一帳號另設（網頁節點不算，數字見設定表與 `relay.node_cap_total(帳號)`） |
| `node_claim` | 標頭 `x-relay-key`＝這台電腦現有節點金鑰 | 節點尚未被認領、且在自己租戶底下才成功，回 `{ok, already, node}`；`409 already_claimed`／`409 tenant_not_yours`／`403 invalid_key` |

資料庫函式（`asn_account_bootstrap`、`asn_node_create`、`asn_node_claim`、`asn_admin_adopt_tenant`）全是 SECURITY DEFINER、只授權 `service_role`；新表 `relay.account_events`（稽核，不含金鑰）開 RLS 不建 policy，照現有慣例全關。`nodes` 新增 `device_id`、`created_via` 兩欄。

### 桌面端的安全做法

- OAuth `state`（16 位元組亂數）放在 `redirect_to` 的查詢字串裡，回呼時用常數時間比對；沒有或不符一律回 400 並繼續等（別人亂打的請求不能中斷你的登入）。PKCE 用 S256，驗證碼 32 位元組亂數，只存在 Rust 記憶體。
- 回呼伺服器只綁 `127.0.0.1`、只收 `GET /callback`、檢查 `Host`（擋 DNS 重綁定）、收到第一個有效回呼就關、5 分鐘逾時、最多處理 30 條連線；回應頁是不含外部資源的靜態頁（CSP `default-src 'none'`），不回顯授權碼。
- 權杖：存取憑證只放記憶體；更新憑證存 DPAPI 加密檔（Linux 用系統金鑰庫包起來，沒有金鑰庫才只靠 0600 檔案權限）；`Session`／`StoredLogin` 不實作 Debug 與 Serialize（有守門測試），權杖不進 log、不傳前端——前端只拿得到 `{signed_in, email}`。
- Linux 金鑰庫鎖著（例如開機自動登入、還沒打過密碼）：讀登入會回錯，不當成沒登入，登入檔也不動。登入畫面改成說明和一顆「解鎖」，每 3 秒看一次，解開了就接著登入或進名單。背景不跳系統的解鎖視窗，只有本人按「解鎖」才跳。用到一半才鎖上時，剛換到的新憑證先留在記憶體，解鎖後再存。
- 節點金鑰：只經 Rust 一次，寫進 `~/.asn/<節點>.key`（沿用現有格式：只有金鑰本身）。先建空檔、用 `icacls` 限縮成只有本人，才寫入內容；寫完讀回比對；限縮失敗就刪檔放棄。
- 登出：通知後台作廢這次登入（盡力而為），再清掉本機登入權杖。**不刪節點金鑰**，沒選「關掉 AI 夥伴」的電腦登出後照常收發信。

### 設定頁

設定 → 「個人」頁的登入狀態（AI 工具的帳號在另一頁「帳號」）：
- 未登入：顯示「尚未登入」與兩個登入鈕（登入完成後自動綁定這台電腦）。
- 已登入：只留已登入的 email 與「登出」；這台還沒綁到帳號時多一行小字提示（見上）。**沒有**「把這台電腦連到我的帳號」按鈕。

### 測試

`--shot` 端到端測試用既有參數（`noKey` 等），加上 `login`：`'skipped'`（預設，已有金鑰、沒登入，靠資料夾裡的 `login_skipped` 直接進名單，只有 `--shot` 認得）、`'none'`（已有金鑰、沒登入，停在登入畫面）、或一個 email（假裝已登入；只有 `--shot` 模式認得環境變數 `ASN_SHOT_LOGIN`，且只連本機假後端）。假後端的 `claim` 選項可模擬 `tenant_not_yours`。涵蓋情境：已有金鑰未登入、登入後自動綁定、綁定失敗不擋、新電腦登入後自動建立節點。

## 設定位置（不放任何密鑰）

| 項目 | 位置 |
|---|---|
| 登入方式開關、Client ID／Secret | Supabase 主控台 → Authentication → Sign In / Providers（Google、GitHub） |
| 重新導向網址（Redirect URLs）、Site URL | Supabase 主控台 → Authentication → URL Configuration；新增前端網址時要在這裡加白名單 |
| Google 的 OAuth 用戶端與同意畫面 | Google Cloud 主控台 → API 與服務 → 憑證／OAuth 同意畫面（授權的重新導向 URI 填 Supabase 提供的 callback 網址） |
| GitHub 的 OAuth App | GitHub → Settings → Developer settings → OAuth Apps（Authorization callback URL 填 Supabase 提供的 callback 網址） |
| 官網三頁 | `site_official/public/`（部署見 `site_official/README.md`） |

Client Secret 只存在 Supabase 與各平台主控台，**不進 repo、不寫進文件**。

## 設計草案：帳號對應設備（認領）

（第一期已依此大致實作，細節以上方為準；認領碼的做法改成「節點金鑰證明擁有」，沒有另外發認領碼。）

目標：一個人登入後，看到「自己名下」的設備與代理，並能管理它們；為「真人好友」與共享記憶的權限（見 [ROADMAP.md](ROADMAP.md)）打底。

### 模型

```
auth.users（人）  1 ──< N  relay.nodes（設備／代理）   以 nodes.owner_user 關聯
                 1 ── 0..1 relay.tenants（租戶，擁有者）
```

- 人＝登入帳號；節點＝設備或代理。節點金鑰仍是「節點對後端」的憑證，**登入不取代金鑰**；兩者分工：金鑰證明「我是這個節點」，登入證明「我是這個人」，`owner_user` 把兩者綁起來。
- 後端對外介面分兩條：節點動作（金鑰）與人類動作（登入 JWT）。人類動作是新的，不要塞進現有 `relay` 函式的金鑰驗證邏輯，建議新增獨立函式（例如 `account`），驗 JWT。

### 認領流程（建議）

1. 人在網頁登入（Google／GitHub）。
2. 網頁按「認領設備」→ 後端產生一組一次性**認領碼**（比照現有邀請碼：只存雜湊、15 分鐘失效、一次性），綁定 `auth.uid()`。
3. 設備端（橋或 ASN）執行 `claim <認領碼>`：用節點金鑰＋認領碼呼叫後端 → 後端驗證碼有效後，把該節點的 `owner_user` 設為碼的擁有者。
4. 已被認領的節點不可再被他人認領；換主人需原主人釋出（`owner_user` 設回空）或維護者處理。
5. 新註冊的節點（邀請碼流程）若由已登入的人發出邀請，註冊時直接帶 `owner_user`。

### 權限

- 人可以：列出名下節點與狀態、改顯示名／頭像、重發金鑰（重設碼）、移除節點、查名下節點的訊息（依隱私設定）。
- 人不可以：讀別人名下節點的信、冒用別人節點寄信。
- RLS：若人類介面直接用 Supabase 用戶端讀表，需補 policy（以 `owner_user = auth.uid()` 為準）；目前表不暴露，建議維持「全走函式」。

### 要先決定的事

- 一個節點能否有多位擁有者（家人共用設備）？草案先限一位，多人走「群組」。
- 登入帳號合併（同一人用 Google 與 GitHub 兩種登入）：Supabase 可連結身分，需決定是否開放。
- 既有 16 個節點的認領：由維護者逐一發認領碼，或比對（舊後台已有的對應）後批次設定。
- 隱私：人能否看到自己名下節點的訊息內文？與之後的端對端加密互相牽動（加密後後端讀不到，認領只管名單與管理）。

### 工作量（估計）

認領碼＋帳號函式＋最小網頁（登入、名單、認領）約 1～2 週；含重設金鑰、釋出與既有節點遷移約再加 1 週。

## 本人簽章（issue #118）

在 ASN 視窗裡人打的字，信上標 `trust=owner`；AI 用 `asn-cli` 或雲端代理腳本寄的照舊是 `member`。**`trust=owner` 只認本人簽章**（#14 R7，migration `20261023050000_trust_owner_signed_only.sql`）：寄件節點的 `role` 是 `owner`（Irori 時代的角色節點）不再讓信變成 owner；該角色仍可做遠端開視窗、切換帳號等特權動作，但那是授權，不是信任標記。

- 用戶端：只有 ASN 視窗的寄信指令（`relay_send`、`relay_send_attachment`）在 Rust 端盡力取登入憑證，放在標頭 `x-asn-user: Bearer <憑證>`（`Authorization` 要留給平台閘道）。取不到（沒登入、過期、逾時）就不帶，照舊寄。`asn-cli`、內建橋（含無視窗版）不碰憑證；`relay.rs` 的守門測試掃 `cli/`、`bin/`、`bridge/` 原始碼確認。
- 後端：節點金鑰驗證照舊必備。`send`、`room_post` 讀 `x-asn-user`，驗證過才把使用者 id 傳給資料庫函式；函式再核對「這個節點的擁有者與所屬租戶的擁有者都是這個人」才標 owner（信件記在 `relay.messages.owner_signed`，群組訊息直接記 trust）。驗證失敗一律當沒帶，不擋寄送。
- 網頁登入：網頁登入後就能直接下令（擁有者定案，#4373），網頁登入的憑證也算本人簽章；網頁路線的 `send` 照樣帶 `x-asn-user`，資料庫核對「網頁節點與租戶都是這個人的」，所以網頁寄的信標 `trust=owner`，跟電腦、手機本人打的字一樣；沒帶簽章或簽章是別人的，照舊標 `member`。測試：`supabase/test/web_send_owner_sql.test.mjs`、`supabase/functions/_shared/owner_sign_test.ts`。
- 收件端：橋原樣顯示後端給的 `trust`，不用改。
- 部署順序：先套 migration `20261021060000_owner_signed.sql`，再部署 `relay` 函式（函式只在有簽章時才帶新參數，舊資料庫不受影響）。

## 網頁登入（#1751 第 0 階段）

網頁用「登入身分」，不持有長期金鑰，只能做明確列入的動作。看畫面與打字用的網頁金鑰一次登入一把、登入失效或鎖住就刪（見下面「網頁的設備金鑰」）。

- 請求：沒有 `x-relay-key`，帶 `x-asn-user: Bearer <登入憑證>` 加 `x-asn-web: <瀏覽器代號>`（瀏覽器自己產的亂數，不是秘密，後台只存雜湊）。登入憑證要帶 `session_id`，沒有就一律拒絕；這條只管網頁，電腦與手機缺 `session_id` 照舊處理。網頁不持有節點金鑰，帶金鑰的網頁來源一律 403。
- 後台每次請求都重新驗憑證，再核對 `relay.web_sessions`（登入記錄）：記錄裡沒有、已登出、瀏覽器代號對不上，都不放行；登出的網頁打任何動作回 401。
- 判斷順序（`_shared/web_session.ts` 的 `gateWebRequest`）：先確認是誰（401），再看放行清單（403）。第一次來的登入、而且動作在放行清單內，才建立網頁節點與登入記錄；沒登記過的瀏覽器打清單外的動作，不會因此被建立。
- 網頁節點：`relay.nodes` 裡 `kind='web'`、`platform='web'`，`key_hash` 是 `web:` 開頭的佔位值（比對不到任何金鑰）；每個帳號最多 10 個有效的網頁節點，不佔真設備的名額；滿了以後新的瀏覽器回 429 `web_full`，網頁退回登入畫面說明要先登出一個（#7942）。
- 放行清單（`_shared/web_session.ts` 的 `WEB_ALLOWED_ACTIONS`）預設拒絕，不在清單內回 403 `web_forbidden`。守門測試要求每個動作在「放行」或「禁止」兩份清單之一明列，而且每個動作都要在級別對照表（`WEB_ACTION_LEVELS`）標一個級別，見下一節。
- 網頁登入的憑證只能走網頁路線，在網頁路線之外一律 403 `web_forbidden`。
- 跨來源許可只給網頁版的網域（Edge 設定 `ASN_WEB_ORIGINS`，逗號分隔）與 LINE 入口的網域（`ASN_LIFF_ORIGINS`，要同時設 `ASN_LINE_LOGIN_CHANNEL_ID` 才算）；兩邊都沒設就誰都不給；預檢請求在所有驗證之前處理。網頁分支只在 Origin 是設定的網域時啟用，沒設網域或 Origin 不在清單裡，帶 `x-asn-web` 一律 403。
- 登出紀錄保留 90 天供稽核，之後刪除（每天由排程清理；網頁節點本身留著，信件掛在上面）。
- 動作：`web_sessions_list`（登入清單）、`web_logout`（只登出自己這一筆）、`web_logout_node`（從清單登出指定的一筆，本文 `{ node }`，只能是自己帳號的，別人的回 404）、`web_logout_all`（登出這個帳號所有網頁）。新的瀏覽器第一次登入，寄一封通知信給本人（`notice:web_login`）。
- 登入的一生（#4376）：下面幾種情況那筆登入就失效，之後那個憑證打任何動作都回 401，同帳號其他沒被登出的網頁照常可用。
  - 取代（replaced）：同一個瀏覽器（同帳號、同一個瀏覽器代號）有新登入進來，舊的那筆失效，一個瀏覽器只留一筆有效登入。「新登入」指同一個瀏覽器帶著新的 session_id 打放行清單內的動作。別的帳號用同一個瀏覽器代號不會影響這個帳號。
  - 閒置（idle）：最後使用時間超過本人在帳號設定選的時間（`web_idle_minutes`，六檔：1 小時、4 小時、12 小時、1 天、3 天、7 天，預設 4 小時；只能在手機或電腦改，網頁不能改；沒設或值不在名單就用預設），由 `relay.web_idle_for(使用者)` 算。改了設定，已登入的網頁下一個請求就用新值。後台在這三個時機收掉閒置的登入：那筆登入下次來請求時（回 401）、同帳號有新登入時（先收掉閒置的，不佔 10 個的名額）、每天的排程清理（`asn_relay_web_sessions_purge`）。還沒被收掉的，登入清單也先標成已登出。
  - 總時長（max_age）：登入滿 14 天（`relay.web_max_age()`，固定常數、不給選）即使一直有在用也失效，要重新登入；判斷與閒置在同樣的時機。
  - 單一登出（one）：網頁按登出（`web_logout`）、從清單登出一筆（`web_logout_node`）、設備頁登出一筆（`device_web_logout`）。
  - 登出全部：`web_logout_all`、`device_web_logout_all`。
  - 失效時網頁節點一併撤銷，常駐層開著時也關掉它的連線（見 [BACKEND.md](BACKEND.md) 的「常駐層：推下行與撤銷連線」）。取代、閒置、單一登出各留一筆 `account_events`（`web_logout`，detail 記原因 replaced／idle／max_age／one、筆數與節點）；登出全部照舊記 `web_logout_all`，只記筆數。
  - 失效（上面每一種）或被鎖住（`web_lock`、有 PIN 時閒置、改 PIN 或設備頁設 PIN 鎖住其他網頁）時，這個網頁進行中的看畫面與打字一起結束（`relay.term_views` 結束原因 `web_ended`，照現有規則清掉一次性欄位），網頁金鑰刪掉；解鎖後網頁要再交一次。登出走 `relay.web_end_sessions`、登出全部走 `asn_relay_web_logout_all`、鎖住走 `relay.web_lock_sessions`，三處都叫同一個內部函式 `relay.web_end_views`，不寫三份（#8538）。`web_ended` 只由後台寫，被看的電腦回報結束（`term_view_stop`）不收。
  - 帳號停用（`relay.tenants` 狀態從 `active` 改成別的）時，這個帳號每個網頁進行中的看畫面與打字也一起結束、網頁金鑰刪掉，走 `relay.tenants` 上的觸發器叫同一個 `relay.web_end_views`；不替帳號登出，帳號恢復後重新登入、再交一次公鑰就好（#8649）。
  - 網頁發起看畫面（`term_view_start` 由網頁節點發起）先拿跟交公鑰、登出、鎖住同一把帳號鎖，在鎖裡確認這筆網頁登入沒登出、節點還在、帳號沒停用、沒鎖住，不成立回 `forbidden`（#8649）。
  - 因為登入失效或鎖住而結束觀看時，回傳多帶 `view_topics`（被看那幾台電腦的門鈴代號，只算這一次結束的），Edge 經 `_shared/term_view_ctl.ts` 的 `knockViewTargets` 從常駐連線送看畫面的指令（`view_req`，跟發起時同一個出口）敲那幾台；連線不在時照舊靠被看的電腦定時查。帳號停用不敲：停用的帳號本來就不經常駐連線收東西，被看的電腦照現有的定時檢查收掉（#8649）。
  - 看的那方回報暫停、從暫停繼續或結束（`term_view_report`），狀態真的變了時，回應也多帶 `view_topics`（被看那台的門鈴代號；那台已撤銷就不帶），Edge 經同一個 `knockViewTargets` 敲它，回給看的那方的內容不變；被看的電腦收到後當輪查控制狀態，照新狀態停送、恢復或收掉。定時回報、只查、狀態沒變（包括剛接受後第一次回報在看）都不帶；連線不在時照舊靠被看的電腦定時查（#8726）。電腦、手機、網頁看別台都走這支，三邊一起生效。
- 網頁的設備金鑰（#8538）：網頁看畫面與遠端打字不用代碼、不經手機允許（擁有者 2026-12-28 定）。網頁交出這次登入的簽章公鑰（`web_key_publish`，本文 `{ sign_pub }`，格式同設備金鑰），後台記在這個網頁節點底下（`relay.device_keys`，平台 `web`，`signed_by` 是本人，網頁登入本來就算本人簽章）。記在哪個節點、哪一筆登入只看閘道驗過的這筆網頁登入，不看本文；一次登入一把，同一筆登入再交就取代，不發換金鑰通知；鎖著的網頁交不了。只走 HTTPS，不走常駐連線。
  - 網頁這一端（#4406，`app/ui/lib/web/web-view.mjs`）：登入後第一次看畫面時產金鑰，私鑰不能匯出、只留在這一頁的記憶體，同一次登入一直用同一把；登出、換帳號、被登出就丟掉並結束正在看的，鎖住或重新整理時頁面重載，金鑰也跟著沒了。每次發起看畫面前都再交一次公鑰。瀏覽器沒有 Ed25519 或 X25519 時不交、不發起，畫面上的「終端」變灰並說明要更新瀏覽器。
  - 被看的電腦撈請求（`term_view_pending`）時，網頁來的那筆帶平台 `web`、瀏覽器名稱（`from_name`，就是網頁節點名）與這把公鑰，`from_signed` 照設備金鑰的擔保判斷（`_shared/device_trust.ts`）；網頁沒交公鑰的請求撈不到。
  - 舊版電腦：被看的電腦最近一次在線回報（`relay.asn_presence`，雲端代理那種不算）的版本比 0.4.24（第一個會認網頁來源的電腦版本）舊、或還沒回報過，網頁發起回 409 `unsupported`，撈請求也不交網頁來的那筆，免得舊版把網頁記成認得的設備。電腦更新、回報新版本後再按一次就好。電腦與手機看畫面不看版本。
- 網頁的帳本密碼（#9425，擁有者 2026-12-31 定）：網頁把對話帳本加密存在瀏覽器裡，密碼由後台給。`web_ledger_key`（沒有本文）回 `{ id, key }`：`key` 是 32 個隨機位元組，`id` 是這把的代號。一筆登入一把，第一次來要時產生，同一筆登入再要拿回同一把。
  - 記在哪一筆只看閘道驗過的這筆網頁登入，不看本文；已登出、帳號停用、被 PIN 鎖住都不給。只走 HTTPS，不走常駐連線。
  - 存在 `relay.web_ledger_keys`。登入失效（上面每一種）時由 `relay.web_sessions` 上的觸發器在同一個交易裡刪掉，帳號停用時由 `relay.tenants` 上的觸發器刪掉。用 PIN 鎖住時留著，打開後拿回同一把。
  - 網頁這一端（`app/ui/lib/web/web-vault.mjs`）：密碼只留在分頁的記憶體；登出、換帳號、登入到期就連同存的密文一起清掉。存什麼、存多久見 [帳本設計](design/INBOX-LEDGER-5162.md) 第 9.5 節。
  - 順序：先套 migration，再部署 Edge，網頁最後上。後台還沒有這個動作時，網頁照舊只用記憶體。
- 網頁的 PIN（#7891）：登入網頁版之後要有一組 6 位數字的 PIN 才能用。Edge 設定 `ASN_WEB_PIN=1` 才打開，見 [BACKEND.md](BACKEND.md)；沒打開時跟原本一樣，下面的動作回 403 `web_forbidden`（設備頁那個回 400）。
  - 每筆登入一開始都是鎖著的（`relay.web_sessions.opened_at` 是空的）。鎖著時除了 `web_pin_set`、`web_pin_open`、`web_lock`、`web_logout`，其他動作一律回 403 `web_pin`，本文的 `pin` 說要做什麼：`create`（這個帳號還沒有 PIN，要建立）、`enter`（要輸入）、`wait`（錯太多次，`seconds` 秒後再試）。打開前就登入的網頁，下一個請求也一樣要先建立。
  - `web_pin_set`（本文 `{ pin, old? }`，忘記時改帶 `forgot: true`，見下）：第一次建立不用 `old`；已經有 PIN 要帶對的 `old` 才能改，改完其他網頁都鎖住。第一次建立、改、忘記後重設都可以多帶 `client_id`（UUID，#8492）：回應沒收到時照同樣內容重送，回原本的成功，不扣次數、不再寄通知、不會打開鎖著的網頁；只認同一個帳號最後一次設的那個，十分鐘內有效，新的 PIN 不一樣就照一般流程、那個編號也作廢，格式不對當作沒帶。六位全一樣或照順序的回 400 `pin_weak`。`web_pin_open`（本文 `{ pin }`）：輸入對了，這筆登入就能用。`web_lock`：把這筆登入鎖住，不登出，常駐層的連線一起關掉，回 `pin`（同上三種）；不用 PIN 的帳號沒有這個欄位。
  - 錯了回 403 `pin_wrong`，`left` 是還剩幾次；連錯 5 次（`relay.web_pin_tries()`）要等 15 分鐘（`relay.web_pin_wait()`），回 429 `pin_wait`。次數照帳號算，換瀏覽器或重新登入都不會重算。
  - 有 PIN 的帳號，閒置只鎖住、不登出；總時長 14 天照舊要重新登入，登入後再輸入 PIN。網頁登入滿 10 個時，先收掉閒置的。
  - 從 LINE 進來的帳號（`relay.line_identities` 裡有的）不用 PIN，也不能設：`web_pin_set`、`device_web_pin_set` 回 409 `pin_free`；閒置照原本的規則登出。先設了 PIN 才連上 LINE 的帳號也一樣。
  - 把 `ASN_WEB_PIN` 拿掉以後，閒置的網頁下一次用到就登出，跟原本一樣；但設過 PIN 又沒再打開的那幾筆，設備頁與排程清理要到總時長 14 天才算登出。要馬上照舊就清空 `relay.web_pins`。
  - 忘記 PIN（網頁自己重設）：PIN 畫面按「忘記 PIN」會登出這個瀏覽器，重新登入後直接設新的（`web_pin_set` 帶 `{ pin, forgot: true }`）。只收 10 分鐘內（`relay.web_pin_fresh()`）才登入、而且還沒打開過的那一筆（`relay.web_sessions.opened_before` 是否），不然回 409 `pin_stale`，要再登入一次。設完錯誤次數重算，其他網頁都鎖住，並發一則通知給本人的其他設備，`account_events` 記 `web_pin_reset`。要先套 migration `20261225320000_web_pin_forgot.sql` 再部署 Edge。
  - 忘記 PIN（用設備重設）：到手機或電腦的設備頁設一組新的（`device_web_pin_set`，本文 `{ pin }`，跟其他設備頁動作同一條路線），設完所有網頁都鎖住，用新的 PIN 打開。`device_web_sessions` 與 `web_sessions_list` 帶 `pin: true` 表示後台有打開。
  - 後台只存雜湊（`_shared/web_pin.ts` 的 `pinHash`），不存、不記 PIN。
- 電腦與手機的設備頁（一般路線：節點金鑰加本人簽章 `x-asn-user`）：`device_web_sessions`（清單）、`device_web_logout`（本文 `{ node }`，登出一筆）、`device_web_logout_all`（登出全部，不看本文）。後台函式 `asn_relay_device_web_logout(使用者, 送請求的節點, 節點, 是否全部)`：登出一筆要給節點、是否全部為否；登出全部不給節點、是否全部為是，兩者對不上回 bad_request，不會把登出一筆當成登出全部。送請求的節點必須是本人的、不是網頁節點，不然回 403 `not_owner`；網頁打設備頁的動作一律 403，網頁的憑證拿來當一般路線的簽章也一律 403。
- 這筆網頁登入還有效嗎：`asn_relay_web_session_valid(session_id)`（沒登出、網頁節點沒撤銷、沒閒置才算有效），常駐連線往下送信時（`asn_relay_link_take`）用它挑還有效的網頁登入，失效的不送（丁版不做手機允許）；`ASN_WEB_PIN` 打開時，鎖住的網頁也不送（帶 `p_pin`，用 `relay.web_pin_state` 判斷）。它只看 session_id，不看是誰的；呼叫端要自己確認這筆登入屬於那個使用者。
- 收信：網頁走獨立路線，不進「在線 ASN」的分送名單；開著網頁不改變手機與電腦的收信與推播。網頁不收登入（含夥伴要重新登入）、等待確認、換班接手在等、轉交被擋、設備金鑰、看畫面、新設備這幾類通知（清單以後台的 `relay.web_denied_notice` 為準）。

### 主控動作四級（#4377，規格在 #4373 第 2.3、2.4 節）

網頁版的後台動作照「預設拒絕、放行清單」一張一張開。每個動作先定級，再決定網頁能不能做。擁有者 2026-12-21 定丁版：網頁像 Claude 的網頁一樣能直接下令，不經手機允許；A、B、C 級登入就能做，D 級與待定不放行（#4391、#4397）。

級別照**動作名**定，一個動作一個級別，不分讀寫、不分是誰打的。完整的對照以程式 `supabase/functions/_shared/web_session.ts` 的 `WEB_ACTION_LEVELS` 為準；下面三張表是說明，改級別時四處一起改；表跟程式對不上，`app/test/tools/auth-doc-levels-6875.test.mjs` 會紅。

分級原則（依據 #1751 附錄 A 與定案 5～8）：

- 讀自己的東西、寄自己的信、管理自己的群組而不授予別人信任，是 A 級。
- 會控制別台設備、發出憑證、授予信任、或讓 AI 做危險事的，是 B 或 C 級；同一個流程裡的列表與查狀態，跟著流程定級（例如換帳號的 `acct_list` 跟 `acct_switch` 一樣是 B）。
- 一個動作有多種用途時，取最嚴的那一種。`term_view_start` 帶 `scope=view` 是看畫面（C），帶 `scope=input` 是遠端打字（B），所以整個動作定 B。網頁看畫面與打字不用代碼：網頁交本次登入的公鑰（`web_key_publish`），後台替本人擔保，被看的電腦照後台擔保接受（#8538）。
- 只能在實體設備上做的，或是電腦用節點金鑰打的取件、回報、通知，是 D 級；網頁不是節點，永遠不提供。
- 還要等擁有者決定、第一版先不放行的，標「待定」。

| 級 | 意思 | 動作 |
|---|---|---|
| A 可放行 | 登入就能做，等對應子單搬進放行清單 | 讀：`list`、`whoami`、`inbox`、`inbox_peek`、`resume`、`chat_history`、`read_sync`、`avatar`、`partner_avatar`、`partner_note`、`doing_watch`、`quota_read`、`room_list`、`room_read`、`room_pin_get`、`group_confirm_list`、`group_invite_preview`、`group_card_empty_list`、`group_card_find`、`group_note_list`。寫自己的：`web_pin_set`、`web_pin_open`、`web_lock`、`ack`、`send`、`sent_status`、`pair_open`、`room_delivered`、`room_ack`（兩人對話的開、收下、處理完，和 `send`、`ack` 同級；兩人聊天室的開關沒開就用不了，#3069）、`attach_init`、`attach_commit`、`attach_url`、`room_post`、`asn_presence`、`tts`、`tts_voices`、`group_create`、`group_rename`、`group_leave`、`group_invite_accept`、`group_invite_revoke`、`group_ai_remove`、`account_chat_pins`、`account_projects`、`account_device_prefs`、`account_settings`（網頁路線只放行讀取，見下）、`account_name`（自己的名字，讀改同一個動作；擁有者 2026-12-22 定網頁第一次沒名字問一次、之後隨時可改，#5711）。網頁自己的：`web_sessions_list`、`web_logout`、`web_logout_node`、`web_logout_all` |
| B 控制或授予信任 | 丁版：網頁登入就能做（原本要每次手機允許） | 終端送字或代答（`term_req_list`、`term_req_decide`）；看畫面與遠端打字（`term_view_start`）；遠端開夥伴（`launch`、`launchers`、`launch_cancel`）；管理夥伴（`partner_op`、`partner_ops`、`partner_archive`、`partner_usage_since`）；遠端換 Claude 帳號（`acct_list`、`acct_switch`、`acct_switch_status`、`acct_switch_cancel`）；主持人確認（`group_confirm_decide`）；群組授予信任（`group_ai_add`、`group_allow_others`、`group_card_grant`、`group_card_default_set`）；受邀者送出執行卡讓 AI 動手（`group_card_submit`）；領常駐層連線用的短效憑證（`link_token`，#6214）；網頁交本次登入看畫面用的公鑰（`web_key_publish`，#8538）；領本次登入的帳本密碼（`web_ledger_key`，#9425） |
| C 看畫面與帶歷史給外人 | 丁版：網頁登入就能做（原本每次登入要手機允許一次） | 看畫面時回報狀態（`term_view_report`，看畫面的人那端）；建立邀請並帶最近 N 則給外人（`group_invite_create`） |
| D 網頁不提供 | 只能在手機或電腦本機做 | 節點金鑰類（`register`、`reissue`、`node_*`）、雲端代理（`cloud_node_*`、`cloud_channel*`）、設備汰換與記住設備（`device_replace*`、`device_key_*`）、遠端密碼代填（`secret_*`）、權限請求代答（`perm_req_*`）、遠端安裝與更新（`asn_setup_*`、`asn_update_result`）、額度分享（`acct_share_*`）、推播註冊（`push_*`）、設備碼（`device_code_*`）、官網寫入（`site_*`）、請電腦顯示指紋（`fp_show_*`）、電腦端的取件與回報、各種 `*_notice`；設備頁管理網頁登入（`device_web_sessions`、`device_web_logout`、`device_web_logout_all`、`device_web_pin_set`，只走節點金鑰加本人簽章）。母單沒點名、照「沒列到就算 D」定的，見下一段 |
| 待定 | 第一版不放行 | 見本節最後一張「還沒定的」：`set_name`、`window_rename`、`set_avatar`、`device_rename`、`group_member_remove`、`group_member_update` |

- 母單沒點名、依預設歸 D 的動作：`account_bootstrap`、`account_notice_prefs`（通知偏好，讀寫同一個動作）、`account_flags`、`partner_status`（夥伴自己回報狀態）、`partner_note_set`（夥伴自己改固定提醒，#2040）、`doing_tell`（夥伴所在那台把正在做的步驟送給正在看的裝置，#9256）、`status_nudge`（要不要提醒夥伴更新狀態）、`set_partner_avatar`（電腦用節點金鑰改夥伴頭像）、`acct_roster`、`cloud_node_list`、`cloud_channel_list`、`usage_list`、`usage_report`、`chat_note`、`invite`、`leave`、`jev_pair`、`presence_token`、`report`、`report_get`、`roster`、`attach_sweep`（清理過期附件的運維動作）、`group_upgrade`、`room_create`、`room_add`、`room_remove`、`room_pin_set`、`room_confirm_request`、`room_confirm_status`、`room_card_use`（AI 扣問話的人對它的卡，問的人不是這個 AI 的主人就扣，#5897）、`room_card_request`（AI 請受邀者送出執行卡，#5905）。之後要開放其中一個，先改級別。
- `account_settings` 一個動作讀寫都做，讀取算 A，寫入待定（第 9 項）。#4384 的做法：動作列 A 級放行，網頁路線帶 `ai_wake_limit`、`other_account_auto`、`web_idle_minutes` 任一寫入欄位，就在進帳號處理之前回 403 `web_forbidden`（欄位清單是 `_shared/web_session.ts` 的 `WEB_READ_ONLY_FIELDS`）；第 9 項決定開寫入時，刪掉那一關。`account_chat_pins`、`account_projects`、`account_device_prefs` 寫入的只是自己的釘選、專案與排序，別人看不到，所以整個動作照第 9 項建議定 A；改頭像、視窗名、設備名別人看得到，才待定（帳號名稱 `account_name` 已於 #5711 放行為 A 級）。
- `link_token`（常駐層連線用的短效憑證，#6787）原本歸 D，#6214 網頁接上常駐層時改成 B：照「發出憑證」那條分級原則，不列 A。網頁路線多一道旗標：後台環境變數 `ASN_LINK_WEB` 恰好是 `1`、而且簽憑證的機密有設、這個帳號的 `link_push` 也開了（#6216）、推下行的機密與網址也都設好（#6187），才發給網頁；沒開照舊回 403 `web_forbidden`。憑證裡的帳號與節點只取自這筆網頁登入查到的節點，不看請求本文；登出、閒置、滿 14 天的登入在閘道就回 401，領不到。同類的 `presence_token` 沒有一起開。
- 丁版沒有手機允許。被偷的網頁登入靠閒置鎖住畫面（本人選）、總時長 14 天上限、手機與電腦的設備頁看得到並一鍵登出來收（#4391、#5665、#4396）。B、C 級仍分開標，方便之後要對哪一類加限制時找得到。
- 守門（`supabase/functions/_shared/web_session_test.ts`）：
  - 分派的動作從 `relay/index.ts`、`_shared/rooms.ts`、`_shared/web_session.ts` 自動收集，認得三種寫法：`大寫集合.has(action)`、`action === 常數`（或 `!==`）、`action === "字面"`（或 `!==`）；`rooms.ts` 是靠 `room_` 前綴分派，裡面所有 `"room_…"` 字面都算。
  - 其他寫法（`switch (action)`、`"x" === action`、`.includes(action)`、`==`、`room_` 以外的 `startsWith`、小寫變數的 `.has(action)`）守門直接紅，免得新動作漏掉級別。`index.ts` 寫到的每個 `*_ACTIONS` 集合，成員都要被收到。
  - 每個分派的動作都要列在放行或禁止清單之一，而且只能有一個級別；清單與對照表裡不能有不存在的動作。
  - 放行清單（`WEB_ALLOWED_ACTIONS`）只准 A、B、C 級；B、C 級每一個都要在放行清單，D、待定每一個都要在禁止清單（#4397 丁版）。
  - 母單點名的類別另外照名字擋：例如 `node_*`、`secret_*`、`push_*`、`*_notice` 一定是 D；`term_req_*`、`term_view_*`、`launch*`、`acct_*`、`device_code_approve` 等不能是 A。只改級別、不改名字規則，守門照樣紅。

#### 新增一個後台動作

1. 在上面三個檔之一，用認得的寫法分派；在別的檔分派，要把那個檔加進守門的 `DISPATCH_FILES`。
2. 動作名放進 `WEB_DENIED_ACTIONS`（預設拒絕）。
3. 在 `WEB_ACTION_LEVELS` 標一個級別，並同步改本節的表。

#### 把動作開放給網頁

- A 級：從禁止清單搬到放行清單就好，不用改守門。哪張子單放行哪些，見下表。
- B、C 級：丁版直接放行，跟 A 級一樣搬進放行清單；新增的 B、C 級動作也要放進放行清單，守門會檢查。
- 擁有者的答案出來要改級別時，改 `WEB_ACTION_LEVELS`、守門「關鍵動作」那支測試裡的預期值，再改本節三張表。

| 動作 | 級 | 哪張子單放行 |
|---|---|---|
| `asn_presence`、`send`、`sent_status`、`attach_init`、`attach_commit`、`attach_url`、`inbox_peek`、`quota_read`、`account_settings`（網頁路線只放行讀取）、`account_device_prefs`、`account_chat_pins` | A | #4384 |
| `tts`、`tts_voices` | A | #4384 |
| `room_list`、`room_read`、`room_post`、`room_pin_get`、`group_confirm_list`、`group_invite_preview`、`group_create`、`group_rename`、`group_leave`、`group_invite_accept`、`group_invite_revoke`、`group_ai_remove` | A | #4390 |
| `term_req_list`、`term_req_decide`、`launch`、`launchers`、`launch_cancel`、`partner_op`、`partner_ops`、`partner_archive`、`partner_usage_since`、`acct_list`、`acct_switch`、`acct_switch_status`、`acct_switch_cancel`、`group_confirm_decide`、`group_ai_add`、`group_allow_others` | B | #4397 丁版直接放行 |
| `device_code_approve` | D | #4161；網頁不能核准新設備登入（擁有者 2026-12-21 定案）|
| `device_code_peek` | D | #4161；8 碼只能在已登入的手機或電腦核准，網頁連查碼都不提供（擁有者 2026-12-24 定案）|
| `term_view_start`（看畫面與打字） | B | #4397 丁版直接放行；網頁不用代碼，交本次登入的公鑰由後台替本人擔保，被看的電腦照後台擔保接受（#8538）；網頁那端怎麼簽握手、被看的電腦怎麼收在 #4402、#4406 |
| `web_key_publish`（網頁交本次登入看畫面用的公鑰） | B | #8538：照「授予信任」定 B；名字不用 `device_key_` 開頭，那類照名字一律 D |
| `web_ledger_key`（網頁領本次登入的帳本密碼） | B | #9425：照「授予信任」定 B，拿到就能解開這個瀏覽器存的對話；被 PIN 鎖住時不給 |
| `term_view_report` | C | 同上 |
| `group_invite_create` | C | #4397 丁版直接放行；邀請帶的舊權限欄位在網頁路線另外有上限（#4392），不影響級別 |
| `group_card_grant`（AI 主人幫別人補自己 AI 的詢問卡、執行卡，或改成某個張數，#5907） | B | #5907 丁版直接放行：補卡是授予別人使用自己 AI 的次數，算授予信任 |
| `group_card_submit`（受邀者本人送出或取消 AI 開給自己的執行卡請求，#5905） | B | 丁版直接放行：送出就是讓 AI 動手，照母單 2.3「讓 AI 做危險事算 B」，跟主持人確認同一級；只能由請求上的那位受邀者本人送出 |
| `group_card_default_set`（AI 主人設自己的預設可用額度：別人第一次問自己的 AI 時從幾張詢問卡、執行卡開始，#5959） | B | #5959 跟補卡同級：預設張數是授予別人使用自己 AI 的次數，算授予信任 |
| `group_card_empty_list`、`group_card_find`（AI 主人讀「誰對自己的 AI 用完了」、用名字找同群組的人看剩幾張，#5960） | A | #5960 只讀自己 AI 的張數，找人只找跟自己同群組的人 |
| `group_note_list`（成員與設定讀每位真人對自己 AI 還剩幾張，#6060） | A | #6737 只讀自己 AI 的張數；成員鍵是成員清單那把（#5999），不回帳號編號；身分備註與級別只回給邀請人（#6226）。#4392 當時回對方帳號編號才先擋 |
| `resume`（斷線補漏一次取回：一次 `inbox` 加各群組的 `room_read`，#6215） | A | #6215 跟 `inbox`、`room_read` 同一級：只讀自己節點的信與自己是成員的群組，看得到的範圍與這兩個動作相同 |
| `group_member_remove`、`group_member_update`（#4403 新增的動作） | 待定 | 第一版網頁不提供，明列進禁止清單 |
| 待定與 D 級全部 | 待定、D | 不放行 |

還沒定的只剩下面這幾個，網頁先不放行；其他動作的級別都已經定了（擁有者 2026-12-21 定 A、B、C 級直接放行，8 碼核准是 D，#4397）：

| 動作 | 級 | 還沒定的是什麼 |
|---|---|---|
| `set_avatar`、`device_rename`、`set_name`、`window_rename` | 待定 | 網頁能不能改頭像、設備名、視窗名；別人看得到，等 #4373 第 7.2 節第 9 項 |
| `group_member_remove`、`group_member_update` | 待定 | 第一版網頁不提供（#4403）；之後要不要開還沒定 |

## 手機版登入現況（#6365）

2026-12-30 照主線 543e769a0c 重新核對過。「讀程式」是照程式碼確認的，「推測」是由程式推論、沒有在手機上試過。行號是當時的位置，之後會移動，找的時候以括號裡的名字為準；`app/test/ui/auth-doc-login.test.mjs` 會核對檔案與名字還在。

手機版（目前只有安卓）登入 ASN 帳號跟電腦版走同一條路：App 自己不處理帳號密碼，開手機的瀏覽器到 Supabase 登入，瀏覽器再連回 App 開在本機的小伺服器。只有「開瀏覽器」「回到 App」「重新開啟」「存檔」四處是安卓自己的做法。

`app/src-tauri/src/shell/login_phone.rs` 與它的資料夾不是這條路：那是「從手機替沒有視窗的主機授權 Claude」，只編進電腦版（`app/src-tauri/src/lib.rs:161`（`login_phone`）），加 LINE 登入不用動它。

### 從按下登入到拿到登入憑證

| 步驟 | 做什麼 | 在哪裡 | 寫死 Google／GitHub |
|---|---|---|---|
| 1 | 還沒登入，名單頁轉到登入頁 | `app/ui/pages/list/startup-prefs.mjs:77`（`needs_login`） | 沒有 |
| 2 | 登入頁照清單畫按鈕，按下後送出登入方式的代號 | `app/ui/pages/login/login.html:56`（`PROVIDERS`）、`app/ui/pages/login/login.js:81`（`start`）、`app/ui/lib/core/tauri.mjs:184`（`auth_login`） | 有：按鈕來自 `app/ui/lib/account/login.mjs:3`（`PROVIDERS`） |
| 3 | Rust 檢查登入方式、產生驗證碼與 state、在本機開只收一次回呼的小伺服器 | `app/src-tauri/src/accounts/account.rs:301`（`auth_login`）、`app/src-tauri/src/accounts/auth.rs:503`（`login`）、`app/src-tauri/src/accounts/auth/pkce_loopback.rs:205`（`bind_loopback`） | 有：`app/src-tauri/src/accounts/auth/pkce_loopback.rs:13`（`PROVIDERS`） |
| 4 | 組 Supabase 的授權網址 | `app/src-tauri/src/accounts/auth/pkce_loopback.rs:67`（`authorize_url`） | 有：先查同一份清單；網址也固定是 Supabase 的授權頁 |
| 5 | 用系統的瀏覽器開網址（安卓走 Intent） | `app/src-tauri/src/lib/system_cmds.rs:225`（`open_in_browser`）、`app/src-tauri/src/android/android.rs:19`（`open_url`） | 沒有 |
| 6 | 瀏覽器登入完連回本機，核對 state、收授權碼；最多等 5 分鐘 | `app/src-tauri/src/accounts/auth/pkce_loopback.rs:215`（`wait_for_code`）、`app/src-tauri/src/accounts/auth/pkce_loopback.rs:136`（`classify_request`） | 沒有 |
| 7 | 完成頁把使用者帶回 App，網址不帶憑證 | `app/src-tauri/src/accounts/auth/pkce_loopback.rs:178`（`PAGE_OK_ANDROID`）、`app/src-tauri/gen/android/app/src/main/AndroidManifest.xml:52`（`login-done`） | 沒有 |
| 8 | 用授權碼向 Supabase 換存取憑證與更新憑證 | `app/src-tauri/src/accounts/auth.rs:226`（`exchange_code`） | 沒寫登入方式，但固定向 Supabase 換 |
| 9 | 存取憑證留在記憶體，更新憑證存檔（安卓經金鑰庫加密） | `app/src-tauri/src/accounts/auth.rs:364`（`set_session`）、`app/src-tauri/src/accounts/auth/token_store.rs:234`（`default_store`） | 沒有 |
| 10 | 記下這次用哪種登入，下次在按鈕標「上次使用」 | `app/src-tauri/src/accounts/lastlogin.rs:60`（`save_login`） | 有：讀與寫都查步驟 3 那份清單 |

拿到憑證之後不分登入方式：`app/src-tauri/src/accounts/account.rs:570`（`bind_this`）建帳號的租戶、替這支手機建節點，再由 `app/ui/lib/mobile/mobile.mjs:107`（`afterBind`）請外殼重新開啟（`app/src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/AsnBridge.kt:327`（`relaunch`））。

以上都是讀程式確認的。

### 加一種登入方式要改哪幾處

| 位置 | 要改什麼 | 哪一端用 |
|---|---|---|
| `app/ui/lib/account/login.mjs:3`（`PROVIDERS`） | 加代號、按鈕的字、名字 | 手機、電腦、網頁共用 |
| `app/ui/lib/account/login-panel.mjs:51`（`Google／GitHub`） | 「登入狀態」標題旁的小字是直接寫的，不讀清單 | 手機、電腦、網頁共用 |
| `app/src-tauri/src/accounts/auth/pkce_loopback.rs:13`（`PROVIDERS`） | 加代號；`provider_ok` 管步驟 3、4、10 | 手機、電腦 |
| `app/ui/lib/account/browser-login.mjs:1`（`BROWSER_LOGIN_PROVIDERS`） | 加代號 | 網頁 |
| `app/ui/lib/i18n/catalog.mjs:135`（`login.failed_email`） | 拿不到驗證過的信箱時的那句話，直接點名 GitHub 與 Google | 手機、電腦、網頁共用 |
| `app/ui/lib/settings/guides/begin.mjs:11`（`用 GitHub 登入`） | 使用指引「開始」寫了兩顆按鈕的字，搜尋用的關鍵字也有 | 手機、電腦、網頁共用 |
| `app/ui/lib/settings/guides/account.mjs:141`（`用 GitHub 登入`） | 使用指引「帳號」寫了兩顆按鈕的字，另一條教人換 Google 或 GitHub 的密碼 | 手機、電腦、網頁共用 |
| `site_official/public/privacy.html:45`（`Google 或 GitHub`） | 隱私權頁寫明登入資料從哪裡來，同一頁提到 Google、GitHub 的段落要一起改 | 官網 |
| `site_webapp/check.mjs:74`（`loginButtons`） | 登入按鈕寫死要剛好 2 顆，多一種登入網頁版檢查就會失敗，數字與那句說明一起改 | 網頁（部署前檢查） |

`app/test/ui/login.test.mjs:20`（`登入方式只有 Google 與 GitHub`）釘住前端與 Rust 兩份清單，加的時候要一起改。

另外要看一眼 `app/ui/lib/web/in-app-browser.mjs:64`（`providers`）：在別的 App 內建的瀏覽器裡，它只拿掉 Google，新加的登入方式會自動出現，要確認在那裡用得了。

### 加 LINE 要接在哪

如果新的登入方式是 Supabase 認得的，改上表再加主控台的設定就夠。LINE 不是 Supabase 內建的登入方式，現行的 LINE 登入是 ASN 後台自己驗、自己發憑證（見下一節），所以要在兩個地方分開走：

1. **步驟 4 的網址**：選 LINE 時開的不是 Supabase 的授權頁，要由 `login` 依登入方式決定開哪個網址。
2. **步驟 8 的換憑證**：選 LINE 時拿到的不是 Supabase 的授權碼，要改向 ASN 後台換。後台回的欄位只要有 `access_token`、`refresh_token`、`expires_in`，`app/src-tauri/src/accounts/auth.rs:68`（`session_from_json`）就收得下（讀程式）。

中間的本機小伺服器、state 核對、回到 App、存檔、建節點都可以沿用；前提是最後連回本機的網址照樣帶 `state` 與 `code`，因為 `classify_request` 只認這個形狀（讀程式）。手機與電腦是同一份 Rust，改一次兩邊都有。

### 現在做不到的地方

- **不能直接打 `liff_login`**（讀程式）。它只收 LIFF 網域來的請求（`supabase/functions/_shared/liff_login.ts:84`（`origins`）），發出的憑證也會登記成網頁登入（`supabase/functions/relay/index.ts:295`（`registerWebLogin`））；網頁登入的憑證不能走手機用的一般路線（`supabase/functions/relay/index.ts:331`（`WEB_FORBIDDEN`）），所以拿到了也建不了手機的節點。
- **不能只靠 App 完成 LINE 登入**。LINE 用授權碼換憑證要帶 channel 密鑰（[LINE Login API](https://developers.line.biz/en/reference/line-login/)），密鑰不能放進 App，這一步要由後台做；後台目前只設了 channel 的代號，沒有放密鑰的設定（`docs/BACKEND.md:184`（`ASN_LINE_LOGIN_CHANNEL_ID`））。
- **LINE 能不能把 `http://127.0.0.1:<埠>` 登記成回呼網址：待查**，官方文件沒寫。改由後台或 ASN 的網頁接 LINE 的回呼、再導回本機，就不受這點影響。
- **信箱會顯示成內部代號**（推測）。LINE 建的帳號在 Supabase 裡是一個不收信的假信箱，憑證更新一次之後，`app/src-tauri/src/accounts/auth.rs:301`（`status`）就會把它交給畫面，`app/ui/lib/account/login.mjs:45`（`accountView`）照原樣顯示「已登入：…」。畫面要另外處理。
- **LINE App 會不會中途接手：沒在手機上試過**。LINE 的說明寫登入時會自動打開 LINE App（[LINE Login 網頁整合](https://developers.line.biz/en/docs/line-login/integrate-line-login/)），之後能不能回到原來的瀏覽器、再連回本機，要真機確認。
- **iPhone 沒有這條路**（讀程式）。倉庫裡只有安卓的外殼專案，完成頁帶回 App 的按鈕也只有安卓的寫法（`app/src-tauri/src/accounts/auth/pkce_loopback.rs:181`（`page_ok`））。

## 用 LINE 登入怎麼接到 LIFF 的帳號（#6366）

2026-12-30 照主線 543e769a0c 重新核對過，官方文件是 2026-12-23 查的，只整理現況與可行的接法，沒有選定做法。標法與行號的規則同上一節；「官方文件」是查文件得到的，沒有在 ASN 的 Supabase 專案或 LINE 後台試過。

### LIFF 現在怎麼做

採用的是母單的**乙**：後台自己驗 LINE 身分，再用 Supabase 管理端代發一般的登入憑證（#4386 領隊核可，#5645 合併）。以下都是讀程式確認的：

1. **取得身分**：LIFF 頁面用 LINE SDK 拿到身分憑證（ID token），送到後台的 `liff_login`（`app/ui/lib/liff/liff-login.mjs:128`（`exchange`））。
2. **驗身分**：後台把它送到 LINE 的驗證端點，核對 channel、發行者、到期，取出 LINE 使用者代號（`supabase/functions/_shared/liff_login.ts:58`（`verifyLineIdToken`））。只取代號和名字，不取信箱。
3. **對帳號**：用 LINE 使用者代號查 `relay.line_identities`（`supabase/migrations/20261221610000_line_identities.sql:3`（`line_identities`））。一個 LINE 帳號只對一個 ASN 帳號，反過來也一樣。
4. **沒有就先要同意，同意了才建**（#4409，擁有者 2026-12-24 定）：第一次用這個 LINE 登入、請求沒有帶現在的同意版本時，後台不建帳號，回 409 `signup_consent_required`（`supabase/functions/_shared/liff_login.ts:123`（`SIGNUP_CONSENT_REQUIRED`））；LIFF 頁面看到就畫同意畫面，按了同意再帶版本送一次（`app/ui/lib/liff/liff-login.mjs:167`（`signup`））。帶了才用隨機的假信箱建一個 Supabase 帳號，再把對照連同同意的版本與時間寫進表裡（`supabase/functions/_shared/liff_login.ts:124`（`LIFF_EMAIL_DOMAIN`）、`supabase/functions/_shared/liff_login.ts:127`（`asn_relay_line_identity_bind`）、`supabase/migrations/20261224140900_liff_signup_consent.sql:4`（`consent_version`））。已經有對照的人不再問。
5. **發憑證**：後台替表裡記的那個信箱產生一次性登入連結，自己換成存取憑證與更新憑證回給頁面（`supabase/functions/relay/index.ts:265`（`generateTokenHash`）、`supabase/functions/relay/index.ts:270`（`exchange`））。
6. **登記成網頁登入**：這筆登入記進網頁登入清單，之後只能走網頁路線（`supabase/functions/relay/index.ts:295`（`registerWebLogin`））。

### 兩個入口各缺什麼

官網原本的 8 碼核准頁已經拿掉（#4161），現在只能在已登入的手機或電腦核准，所以要接 LINE 的只剩兩個入口。步驟 2 到 5 兩個入口都能沿用（步驟 4 的同意畫面除外，那是 LIFF 頁面自己畫的），查的是同一張表，所以會進 LIFF 建的同一個帳號。條件是用同一個 LINE Login channel：LINE 使用者代號在同一個 provider 底下才相同（[官方文件](https://developers.line.biz/en/docs/messaging-api/getting-user-ids/)），而且後台只收設定的那一個 channel（`supabase/functions/_shared/liff_login.ts:73`（`channelId`））。缺的是前面「怎麼拿到 LINE 身分」和後面「憑證怎麼交回去」：

| 入口 | 現在怎麼登入 | 可以沿用 | 還缺 |
|---|---|---|---|
| 電腦版（手機同一份） | `app/src-tauri/src/accounts/auth.rs:503`（`login`）開瀏覽器到 Supabase，連回本機 | 本機小伺服器、state 核對、存檔、綁定這台 | 接 LINE 回呼的地方；把憑證安全交回本機的一次性換證；一個不登記成網頁登入的後台動作；同意畫面，以及收到 409 時畫出來、同意後再送一次 |
| 網頁版 | `app/ui/lib/account/browser-login.mjs:57`（`startBrowserLogin`）整頁轉到 Supabase 再回來 | 憑證的存放與續期（`app/ui/lib/account/browser-credential.mjs:32`（`createCredentialStore`））；登記成網頁登入正好合用 | 取得 LINE 身分的一段；後台要收網頁版的網域；同意畫面與處理 409 |

`handleLiffLogin` 把「登記成網頁登入」留給呼叫端傳入（`supabase/functions/_shared/liff_login.ts:81`（`register`）），所以電腦版要的「不登記」不用重寫驗身分與發憑證那幾步。但傳入的那一步沒有回「這是網頁登入」就算失敗（`supabase/functions/_shared/liff_login.ts:146`（`gate.kind`）），這個判斷要一起改。

### 在 LIFF 以外取得 LINE 身分的兩種接法

**接法一：頁面用 LINE SDK**

- SDK 可以在一般瀏覽器登入並取得 ID token（[官方文件](https://developers.line.biz/en/reference/liff/)）；程式已有 `app/ui/lib/liff/liff-login.mjs:47`（`createLiffLogin`），打包也有了（`build/liff-entry.mjs:1`（`@line/liff`））。
- 登入後回來的網址必須在 LIFF app 登記的網址底下，所以網頁版要在同一個 channel 裡加一個 LIFF app。
- 頁面的安全政策要放行 LINE 的主機；現在只有 LIFF 站台放行（`site_liff/firebase.json:11`（`liffsdk`））。
- 後台的來源清單要另外放行；現在網頁版的網域不能打 `liff_login`（`supabase/functions/_shared/liff_login.ts:84`（`origins`））。
- 電腦版與手機版沒有自己的網頁網域，要先開一個 ASN 的網頁登入，再把結果交回本機。

**接法二：LINE 的網頁登入，由後台收回呼**

- 瀏覽器到 LINE 的授權頁，LINE 帶授權碼回到後台，後台換到 ID token 後接上面的步驟 2。兩個入口可以共用一套。
- 後台要多一個收回呼的動作，並多存一個 channel 密鑰，因為換 ID token 要用（[官方文件](https://developers.line.biz/en/reference/line-login/)）。
- 後台要記住這次登入是誰發起的，再用一次性的代碼把憑證交回發起的那一端。憑證本身不放進網址。
- 現在的驗證方式不用改：後台是把 ID token 交給 LINE 驗，不是自己驗簽章（讀程式）。

### 能不能改由 Supabase 直接接 LINE

Supabase 現在可以加自訂的登入方式（[官方文件](https://supabase.com/docs/guides/auth/custom-oauth-providers)），也就是母單的甲。查到兩個問題：

- **簽章對不上**。Supabase 用對方公布的公鑰驗 ID token，LINE 的網頁登入給的是用 channel 密鑰簽的 HS256，沒有公鑰可驗（[LINE 官方文件](https://developers.line.biz/en/docs/line-login/verify-id-token/)）。所以用 OIDC 設定應該會失敗（推測）。改用 OAuth2 設定、由 LINE 的使用者資料端點取得代號，會不會通：待查。
- **進不了 LIFF 建的帳號**（推測）。LIFF 建的帳號在 Supabase 裡沒有 LINE 這個身分，對照只在 `relay.line_identities`。直接走 Supabase 會另建一個帳號，要先把既有的對照補進 Supabase。

### 互綁能不能用 Supabase 內建的身分綁定

**Google 與 GitHub 可以，LINE 不行。** 內建的綁定是把 Supabase 認得的登入方式掛到同一個帳號（[官方文件](https://supabase.com/docs/guides/auth/auth-identity-linking)），現在的 LINE 登入不經過它。

| 要做的事 | 內建能不能用 | 依據 |
|---|---|---|
| 在 LINE 建的帳號上加綁 Google 或 GitHub | 能，要先在主控台打開手動綁定 | 官方文件。這個專案有沒有打開：待查；ASN 的程式還沒有呼叫它的地方（讀程式） |
| 在 Google 或 GitHub 帳號上加綁 LINE | 不能，要寫進 `relay.line_identities` | 可以用現成的 `supabase/migrations/20261224140900_liff_signup_consent.sql:12`（`asn_relay_line_identity_bind`），同意版本是必填的參數，沒帶就回 `bad_request`；原本就有帳號的人加綁 LINE 時，要不要再同意一次：待查。`auth_email` 要填那個帳號在 Supabase 的信箱，因為發憑證是照它找帳號（讀程式） |
| 這個 LINE 已經對到另一個帳號 | 不能 | 綁定函式會回原本的帳號，不會改掛（`supabase/migrations/20261224140900_liff_signup_consent.sql:27`（`on conflict`））。擁有者 2026-12-24 定了（#5197、#6367）：LINE 帳號只有群組、沒有電腦時，整個歸到 Google 或 GitHub 那個帳號；兩邊都有電腦的先不給合併。改掛並搬群組的動作還沒有 |
| 解除 Google 或 GitHub | 能，但帳號至少要有兩種身分 | 官方文件。Supabase 不知道 LINE 的存在，「是不是最後一種」要 ASN 自己連同 LINE 一起算。擁有者 2026-12-24 定了（#6368）：重新登入一次才能解除，最後一種不能解除 |
| 解除 LINE | 不能，要刪 `relay.line_identities` 那一筆 | 現成的 `supabase/migrations/20261221610000_line_identities.sql:97`（`asn_relay_line_identity_unbind`），目前沒有呼叫端（讀程式） |
| 同信箱自動連結 | Google 與 GitHub 照舊 | 擁有者 2026-12-23 定案（#6370）：LINE 不看信箱，一律手動綁定 |

### 還要查清楚的

- 帳號的信箱改了以後，`relay.line_identities` 的 `auth_email` 沒有跟著改，用 LINE 登入會怎樣：待查。加綁 Google 或 GitHub 會不會改掉 LINE 帳號的假信箱：待查。
- LINE 帳號沒有真的信箱，兩個入口顯示「已登入：…」的地方都要改成別的字，否則會看到內部代號（推測，見上一節）。
- 已經定了、程式還沒有的：綁定與解除都不用手機允許，生效後通知他的其他設備（擁有者 2026-12-24，#6369）；在正式的 ASN 按「用 LINE 登入」之後，要再用 Google 或 GitHub 登入一次，或驗證一個信箱，兩個才綁在一起（擁有者 2026-12-24，#5197）。「驗證一個信箱」現在沒有這一步，要新做。
