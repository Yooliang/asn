const USAGE: &str = "用法：asn-bridge run [--engine-only | --inbox | --respond]\n       asn-bridge login [--url <後端網址>] [--home <資料夾>]\n       asn-bridge remote status | on | off | mobile on|off | perm on|off | handoff on|off | pair | bind | fingerprint | forget-phone <手機>\n\
  login          還沒有金鑰時用：印出短碼，請人在已登入的 ASN 輸入核准，金鑰自動存進資料夾的 <代號>.key（權限 600，不會顯示）\n\
  run            讀資料夾（ASN_HOME，預設 ~/.asn，舊的 ~/.irori-relay 也認）裡的節點金鑰，啟動內建的收發信核心（收信、門鈴、名單回報）\n\
  --engine-only  只有引擎：不啟動 claude -p 的自動回信 worker（也可設環境變數 ASN_BRIDGE_ENGINE_ONLY=1）\n\
  --inbox        收件匣模式：不啟動 worker、不需 Aegis；信先存進 <ASN_HOME>/machine-<節點>/inbox/inbox.jsonl（fsync 後才 ack），代理用 asn-cli inbox 讀、asn-cli send 回信\n\
                 （視窗名取 ASN_INBOX_NAME，預設節點代號；也可設環境變數 ASN_BRIDGE_INBOX=1）\n\
  --respond      自動回信模式：沒有互動視窗的 Linux 主機，讓內建 claude -p 自己當一個可收信的視窗（名單回報、收信、群組叫醒都由它回答並寄回；需已登入 claude）\n\
                 （視窗名取 ASN_INBOX_NAME，預設節點代號；也可設環境變數 ASN_RESPOND=1；與 --inbox、--engine-only 互斥）\n\
  remote         遠端管理開關（這台沒有設定頁，用它看現在的值）：\n\
\x20\x20\x20\x20remote status         列出遠端管理、手機可看、選項框傳到手機、自動交接現在是開還是關、怎麼改，這台的設備金鑰是否已登記為你本人，以及這台已配對的手機\n\
\x20\x20\x20\x20remote on|off         遠端管理改成全帳號，這台不能單獨改（請到手機或電腦版 ASN 的「設定 → 安全性」改）\n\
\x20\x20\x20\x20remote mobile on|off  手機可看改成全帳號，同上\n\
\x20\x20\x20\x20remote perm on|off    選項框傳到手機改成全帳號，同上\n\x20\x20\x20\x20remote handoff on|off 壓縮太多次就自動交接，只管這台；on 後面可以接壓縮次數（2～10）和總額度百分比（50～99），什麼都不接就列出現在的值；--engine-only、--inbox、--respond 不做自動交接\n\
\x20\x20\x20\x20remote pair           印出配對碼，讓手機第一次授權這台（已登記為本人時不用核對指紋；還沒登記時會印指紋請核對。請在 SSH 或本機終端執行，不要在夥伴視窗裡執行）\n\
\x20\x20\x20\x20remote bind           把這台的設備金鑰登記為你本人的設備：印出一組 8 碼短碼，請在已登入 ASN 的手機或電腦輸入核准，核准後你的電腦和手機連這台不用再核對指紋（請在 SSH 或本機終端執行，不要在夥伴視窗裡執行）\n\
\x20\x20\x20\x20remote fingerprint    只印這台的指紋（唯讀）\n\
\x20\x20\x20\x20remote forget-phone <手機>  忘記一支已配對的手機（設備名或節點代號，remote status 列得出來；或指紋前 4 碼以上，已登記為本人的手機 status 不印指紋），它之後要授權這台得重新配對\n\
  selfcheck      檢查這個執行檔在這台讀得到節點設定（更新換檔前試跑用）\n\
  --version      顯示版本\n\
  --help         顯示這段說明";

pub(super) fn base() -> &'static str {
    USAGE
}

pub(super) fn full() -> String {
    format!("{USAGE}\n{}\n{}", crate::i18n::text("zh-Hant", "headless.usage_cloud", &[]), crate::i18n::text("zh-Hant", "headless.usage_once", &[]))
}
