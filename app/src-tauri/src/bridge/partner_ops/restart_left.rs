//! 遠端下的換班做到一半時 ASN 被重啟（#2284）：後台那筆停在處理中，手機要等三個多小時才放棄。
//! 換班一取走就記一筆（操作編號、開始時間、有沒有動手關舊開新、哪一次程序記的），回報完就刪；開機後把以前的程序留下的回報掉。
//! 只認「不是這一次程序記的」：收發室在同一個程序裡重開時，舊的換班可能還在跑，當成遺留會回「舊視窗沒被關」而它之後照關。
//! 本機發起的交接後台沒有那筆，環境不給記錄檔（`OpsEnv::handover_record` 回 None），整套不作用。
use super::*;

/// 記錄檔的檔名（放在 ASN 的資料夾）
pub(super) const RECORD_FILE: &str = "remote-handovers.json";
/// 還沒動手關舊視窗就被重啟時回給手機的話
pub(super) const RESTARTED: &str = "ASN 重新啟動，換班沒做成；舊視窗沒有被 ASN 關掉";
/// 關舊或開新做到一半被重啟時的說明（手機對「未確認」顯示自己的固定句，這句只留在後台）
const RESTARTED_MIDWAY: &str = "ASN 重新啟動時正在關舊視窗或開新視窗，結果不確定";

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(super) struct Left {
    id: String,
    started_ms: u64,
    acting: bool,
    /// 記它的那一次程序（`this_run`）
    #[serde(default)]
    run: String,
    /// Claude 換班才記（#3066）：重啟後補一行系統小字用的夥伴代號；寄出後清掉、`noted` 立起來
    #[serde(default)]
    partner_id: String,
    #[serde(default)]
    noted: bool,
}

#[derive(Default)]
pub(super) struct Record {
    /// 以前的程序留下的都處理完了：之後不用再讀檔（這一次程序只會寫自己的）
    clear: bool,
    /// 回報失敗的 log 只記一次（收信很頻繁）
    warned: bool,
}

/// 這一次程序的記號（程序編號加第一次用到的時刻；重開機後編號重複也分得開）
fn this_run() -> &'static str {
    static RUN: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    RUN.get_or_init(|| {
        let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        format!("{}-{at}", std::process::id())
    })
}

fn load(file: &Path) -> Vec<Left> {
    std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

impl PartnerOps {
    /// 動記錄檔的唯一入口：整個程序一把鎖，每次讀檔、改、寫回（收發室重開後新舊兩份操作器會同時動它）。`change` 回 true 才存
    fn with_record(&self, change: impl FnOnce(&mut Vec<Left>) -> bool) {
        static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
        let Some(file) = self.env.handover_record() else { return };
        let _held = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let mut all = load(&file);
        if !change(&mut all) {
            return;
        }
        let text = serde_json::to_string(&all).unwrap_or_else(|_| "[]".to_string());
        if let Err(e) = crate::settings::atomic::write(&file, text.as_bytes(), crate::settings::atomic::QUEUE) {
            self.log.line(&format!("handover record save failed: {e}"));
        }
    }

    pub(super) fn none_left(&self) -> bool {
        self.left_state().clear
    }

    fn left_state(&self) -> std::sync::MutexGuard<'_, Record> {
        self.record_left.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 取走一筆換班
    pub(super) fn handover_started(&self, id: &str) {
        let left = Left { id: id.to_string(), started_ms: self.env.now_ms(), acting: false, run: this_run().to_string(), partner_id: String::new(), noted: false };
        self.with_record(|all| {
            all.push(left);
            true
        });
    }

    /// 這一筆是 Claude 換班，是哪一位夥伴
    pub(super) fn handover_claude(&self, id: &str, partner_id: &str) {
        self.with_record(|all| match all.iter_mut().find(|x| x.id == id) {
            Some(x) => {
                x.partner_id = partner_id.to_string();
                true
            }
            None => false,
        });
    }

    /// 進到關舊或開新：之後被重啟就不能說舊視窗沒被動過
    pub(super) fn handover_stage(&self, id: &str, stage: &str) {
        if stage != "closing" && stage != "opening" {
            return;
        }
        self.with_record(|all| match all.iter_mut().find(|x| x.id == id && !x.acting) {
            Some(x) => {
                x.acting = true;
                true
            }
            None => false,
        });
    }

    pub(super) fn left_behind(&self, id: &str) -> bool {
        let mut found = false;
        self.with_record(|all| {
            found = all.iter().any(|x| x.id == id);
            false
        });
        found
    }

    pub(super) fn handover_done(&self, id: &str) {
        self.with_record(|all| {
            let before = all.len();
            all.retain(|x| x.id != id);
            all.len() != before
        });
    }

    /// 把以前的程序留下的回報掉。後台收下、或說那筆已經結了／不認得（400、404）就刪；連不上或其他狀態碼留著下次再試
    pub(super) async fn report_left(&self) {
        if self.left_state().clear {
            return;
        }
        let mut stale: Vec<Left> = Vec::new();
        self.with_record(|all| {
            stale = all.iter().filter(|x| x.run != this_run()).cloned().collect();
            false
        });
        if stale.is_empty() {
            self.left_state().clear = true;
            return;
        }
        for left in stale {
            let (status, detail) = if left.acting { ("unconfirmed", RESTARTED_MIDWAY) } else { ("failed", RESTARTED) };
            let mut body = json!({ "id": left.id, "status": status, "detail": detail });
            // #3066：還沒動手就被重啟的 Claude 換班，舊視窗沒被動過，補一行「沒有換班」；動手做到一半的結果不確定，不寫
            let mut noted = left.noted;
            if !left.acting && self.chat_note(&left.partner_id, "handover_kept").await.is_some() {
                noted = true;
                // 先記下已經寄過：結果回報失敗、下次再試時不重寄
                self.with_record(|all| {
                    all.iter_mut().filter(|x| x.id == left.id).for_each(|x| (x.partner_id, x.noted) = (String::new(), true));
                    true
                });
            }
            if noted {
                body["result"] = json!({ "noted": true });
            }
            let answer = self.relay.api_status("partner_op_result", body).await;
            match answer {
                Ok((code @ (200 | 400 | 404), _)) => {
                    self.log.line(&format!("partner_op {} left over from before restart (started {}) -> {status}, backend {code}", clean(&left.id, 40), left.started_ms));
                    self.handover_done(&left.id);
                }
                other => {
                    let why = match other {
                        Ok((code, _)) => format!("backend {code}"),
                        Err(e) => e,
                    };
                    let first = !std::mem::replace(&mut self.left_state().warned, true);
                    if first {
                        self.log.line(&format!("partner_op {} left over, report failed: {why} (will keep trying quietly)", clean(&left.id, 40)));
                    }
                }
            }
        }
    }
}
