# site_official/public/skill

這個資料夾放「給 AI 代理讀的技能文件」，官網之後會在 `/skill/` 底下公開提供（這次只新增檔案，尚未部署）。

- `asn-cloud-agent.md`：雲端代理技能說明。讓跑在雲端的 AI 代理只靠這份文件、不拉本 repo，就能自己建好收信、回信、確認收到、群組、門鈴、看門程式與自動重啟。文件頂端標有版本與日期。這份是產物：文字正本是 `plugins/cloud-agent/doc/asn-cloud-agent.tpl.md`，內嵌的範例程式的正本在 `plugins/cloud-agent/{node,bash,python}/`，改完重跑 `node plugins/cloud-agent/build.mjs` 再一起提交，不要直接改這份。
- `asn-bridge-cloud.md`：教雲端代理裝正式的收發程式（`asn-bridge`、`asn-cli`），試用中（#9240）。直接改這一份，沒有樣板；只教新加入的，不叫正在用的代理換過去。
- `version.json`：`{version, asn, sha256}`，代理可輕量檢查有沒有新版。它也是產物，由同一支 `build.mjs` 重算。文件版本不再自編版次，就是範本對應的 ASN 主版號（讀 `plugins/cloud-agent/node/recv.mjs` 的 `ASN_VERSION`）：`asn` 是主版號原文，`version` 是換算的整數（主版號乘一百萬、次版號乘一千、再加修版號，大於舊的第 29 版），舊代理比大小即可。發版流程改主版號不會動這些檔；範本有改動時把三處 `ASN_VERSION`（`recv.mjs`、`poll.py`、`plugins/muse/asn.py`）一起改成當時主版號並重跑 `build.mjs`；守門測試（`plugins/cloud-agent/test/build-guard.test.mjs`）檢查產物與重跑結果逐字相同，`plugins/cloud-agent/test/` 其餘測試把原始碼的參考實作對假後端實跑一遍，`supabase/test/skill_doc.test.mjs` 檢查文件文字。
- `index.html`：`/skill/` 的導覽頁。`README.md` 本檔不會被部署（`firebase.json` 的 ignore）。
- 文件裡不放任何金鑰；金鑰由人在 ASN 設定頁「邀請雲端代理」取得（只顯示一次），設成代理平台的秘密環境變數 `ASN_RELAY_KEY`；節點代號、後端網址在貼給代理的說明裡（都是公開資訊）。
- 設計依據：`docs/design/ONBOARDING.md` 第 4 節。
- 範圍：這份技能是給**雲端代理**用的，程式仍是 Node。有裝 ASN 電腦版的機器，Claude 視窗改用 ASN 內建的命令列（`asn-cli send`／`recv`／`room`／`attach`，不需要 Node），見 `app/README.md`。
