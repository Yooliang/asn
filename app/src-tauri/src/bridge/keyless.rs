//! 缺固定編號鍵、沒載入的內建通道舊筆（#2479）：橋寫、主畫面橫幅經 `Status` 讀。
//! - 清單：橋每次定時檢查向引擎現讀一次，放進共享狀態
//! - 「移除全部舊筆」：畫面按了只立要求旗標，橋在下一次定時檢查執行；沒做完前再按不多觸發，有沒成功的就亮失敗旗標、原因寫 log
use super::core::Core;
use super::engines::KeylessList;
use super::roster_health::RosterHealth;
use std::sync::{Arc, Mutex};

/// 一個 `Arc` 同時交給橋與管理端
#[derive(Default)]
pub struct KeylessState {
    /// 移除這個動作：要求、進行中、上一次有沒成功（和名單橫幅同一套旗標）
    pub act: RosterHealth,
    pub list: Mutex<KeylessList>,
    /// 「補上編號」（#2702）：畫面立要求、橋在下一次定時檢查做完放結果（回補了幾位或白話原因）
    pub fill: Mutex<FillSlot>,
}

/// 補編號的要求與結果
#[derive(Default)]
pub struct FillSlot {
    pub asked: bool,
    pub done: Option<Result<usize, String>>,
}

impl Core {
    /// 給管理端／畫面共用的舊筆狀態
    pub fn keyless_state(&self) -> Arc<KeylessState> {
        self.keyless.clone()
    }

    /// 定時檢查：畫面按過就移除一次，再把清單現讀一次。清單先更新、最後才放開按鈕，畫面看到做完時清單已經是新的
    pub(in crate::bridge) fn keyless_tick(&self) {
        let asked = self.keyless.act.take_retry();
        if let Some(engines) = &self.engines {
            if asked {
                self.log.line("keyless partners: removal requested from the screen");
                let done = engines.remove_keyless();
                if let Err(e) = &done {
                    self.log.line(&format!("keyless partners: removal incomplete: {e}"));
                }
                self.keyless.act.set_failing(done.is_err());
            }
            let fill = std::mem::take(&mut self.keyless.fill.lock().unwrap().asked);
            let result = fill.then(|| {
                self.log.line("keyless partners: fill requested from the screen");
                let r = engines.fill_keyless();
                if let Err(e) = &r {
                    self.log.line(&format!("keyless partners: fill failed: {e}"));
                }
                r
            });
            *self.keyless.list.lock().unwrap() = engines.keyless();
            // 清單先更新、結果後放：畫面拿到結果時清單已經是新的
            if let Some(r) = result {
                self.keyless.fill.lock().unwrap().done = Some(r);
            }
        } else if std::mem::take(&mut self.keyless.fill.lock().unwrap().asked) {
            self.keyless.fill.lock().unwrap().done = Some(Err("收發信功能目前沒有引擎在運作，沒辦法補編號".into()));
        }
        if asked {
            self.keyless.act.finish_retry();
        }
    }
}
