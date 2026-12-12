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
    pub list: Mutex<Option<KeylessList>>,
    /// 「補上編號」（#2702）：畫面立要求、橋在下一次定時檢查做完放結果（回補了幾位或白話原因）
    pub fill: Mutex<FillSlot>,
}

/// 補編號的要求與結果。`seq` 每次要求加一，結果帶著它屬於哪一次要求，等待者只取自己那一次的
#[derive(Default)]
pub struct FillSlot {
    /// 畫面已要求、橋還沒取走
    pub asked: bool,
    /// 橋已取走、正在做（asked 與 running 任一為真都不收新要求）
    pub running: bool,
    pub seq: u64,
    pub done: Option<(u64, Result<usize, String>)>,
}

impl KeylessState {
    pub(in crate::bridge) fn snapshot(&self) -> (KeylessList, bool) {
        match &*self.list.lock().unwrap() {
            Some(list) => (list.clone(), true),
            None => (KeylessList::default(), false),
        }
    }

    /// 畫面要求補編號並等結果：最多等 `ticks` 個 100 毫秒；已在要求或進行中就回「請稍候」，不多觸發
    pub(in crate::bridge) async fn ask_fill(&self, ticks: u32) -> Result<usize, String> {
        let my = {
            let mut f = self.fill.lock().unwrap();
            if f.asked || f.running {
                return Err("正在補設定，請稍候".into());
            }
            f.seq += 1;
            f.asked = true;
            f.done = None;
            f.seq
        };
        for _ in 0..ticks {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            let mut f = self.fill.lock().unwrap();
            // 只取自己這一次要求的結果；別次留下的不動
            if f.done.as_ref().is_some_and(|(s, _)| *s == my) {
                if let Some((_, r)) = f.done.take() {
                    return r;
                }
            }
        }
        let mut f = self.fill.lock().unwrap();
        // 橋已經取走在做（running）就不能清 asked：asked 早已是 false，結果之後才會放，不讓下一次要求搶在前面
        if !f.running {
            f.asked = false;
        }
        Err("補設定還沒有做完，請稍後再看名單".into())
    }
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
            let ticket = self.take_fill_ticket();
            let result = ticket.map(|_| {
                self.log.line("keyless partners: fill requested from the screen");
                let r = engines.fill_keyless();
                if let Err(e) = &r {
                    self.log.line(&format!("keyless partners: fill failed: {e}"));
                }
                r
            });
            *self.keyless.list.lock().unwrap() = Some(engines.keyless());
            // 清單先更新、結果後放：畫面拿到結果時清單已經是新的
            if let (Some(seq), Some(r)) = (ticket, result) {
                self.put_fill_result(seq, r);
            }
        } else if let Some(seq) = self.take_fill_ticket() {
            self.put_fill_result(seq, Err("收發信功能目前沒有引擎在運作，沒辦法補設定".into()));
        }
        if asked {
            self.keyless.act.finish_retry();
        }
    }

    /// 橋取走畫面的補編號要求：回這一次要求的序號，並標成進行中
    fn take_fill_ticket(&self) -> Option<u64> {
        let mut f = self.keyless.fill.lock().unwrap();
        if !f.asked {
            return None;
        }
        f.asked = false;
        f.running = true;
        Some(f.seq)
    }

    /// 做完放結果（帶著序號）並解除進行中
    fn put_fill_result(&self, seq: u64, r: Result<usize, String>) {
        let mut f = self.keyless.fill.lock().unwrap();
        f.running = false;
        f.done = Some((seq, r));
    }
}
