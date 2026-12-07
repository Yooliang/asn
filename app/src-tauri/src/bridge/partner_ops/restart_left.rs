//! 遠端下的換班做到一半時 ASN 被重啟（#2284）：後台那筆停在處理中，手機要等三個多小時才放棄。
//! 換班一取走就記一筆（操作編號、開始時間、有沒有動手關舊開新），回報完就刪；開機後第一次收信時把上一次留下的回報掉。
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
}

#[derive(Default)]
pub(super) struct Record {
    loaded: bool,
    /// 回報失敗的 log 只記一次（收信很頻繁）
    warned: bool,
    /// 上一次啟動留下、還沒回報掉的
    stale: Vec<Left>,
    /// 這次啟動正在做的
    live: Vec<Left>,
}

fn load(file: &Path) -> Vec<Left> {
    std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

impl PartnerOps {
    /// 動記錄的唯一入口：第一次用到時先把上一次留下的讀進來；`change` 回 true 才存檔
    fn with_record(&self, change: impl FnOnce(&mut Record) -> bool) {
        let Some(file) = self.env.handover_record() else { return };
        let mut r = self.record_left.lock().unwrap_or_else(|e| e.into_inner());
        if !r.loaded {
            r.stale = load(&file);
            r.loaded = true;
        }
        if !change(&mut *r) {
            return;
        }
        let all: Vec<&Left> = r.stale.iter().chain(r.live.iter()).collect();
        let text = serde_json::to_string(&all).unwrap_or_else(|_| "[]".to_string());
        if let Err(e) = crate::settings::atomic::write(&file, text.as_bytes(), crate::settings::atomic::QUEUE) {
            self.log.line(&format!("handover record save failed: {e}"));
        }
    }

    /// 取走一筆換班
    pub(super) fn handover_started(&self, id: &str) {
        let started_ms = self.env.now_ms();
        self.with_record(|r| {
            r.live.push(Left { id: id.to_string(), started_ms, acting: false });
            true
        });
    }

    /// 進到關舊或開新：之後被重啟就不能說舊視窗沒被動過
    pub(super) fn handover_stage(&self, id: &str, stage: &str) {
        if stage != "closing" && stage != "opening" {
            return;
        }
        self.with_record(|r| match r.live.iter_mut().find(|x| x.id == id && !x.acting) {
            Some(x) => {
                x.acting = true;
                true
            }
            None => false,
        });
    }

    /// 這一筆做完了（回報送沒送到都算：重啟後不能拿「沒做成」去蓋掉已經做完的事）
    pub(super) fn handover_done(&self, id: &str) {
        self.with_record(|r| {
            let before = r.live.len();
            r.live.retain(|x| x.id != id);
            r.live.len() != before
        });
    }

    /// 把上一次留下的回報掉。後台收下、或說那筆已經結了／不認得（400、404）就刪；連不上或其他狀態碼留著下次再試
    pub(super) async fn report_left(&self) {
        let mut stale: Vec<Left> = Vec::new();
        self.with_record(|r| {
            stale = r.stale.clone();
            false
        });
        for left in stale {
            let (status, detail) = if left.acting { ("unconfirmed", RESTARTED_MIDWAY) } else { ("failed", RESTARTED) };
            let body = json!({ "id": left.id, "status": status, "detail": detail });
            let answer = self.relay.api_status("partner_op_result", body).await;
            match answer {
                Ok((code @ (200 | 400 | 404), _)) => {
                    self.log.line(&format!("partner_op {} left over from before restart (started {}) -> {status}, backend {code}", clean(&left.id, 40), left.started_ms));
                    self.with_record(|r| {
                        r.stale.retain(|x| x.id != left.id);
                        true
                    });
                }
                other => {
                    let why = match other {
                        Ok((code, _)) => format!("backend {code}"),
                        Err(e) => e,
                    };
                    let mut first = false;
                    self.with_record(|r| {
                        first = !r.warned;
                        r.warned = true;
                        false
                    });
                    if first {
                        self.log.line(&format!("partner_op {} left over, report failed: {why} (will keep trying quietly)", clean(&left.id, 40)));
                    }
                }
            }
        }
    }
}
