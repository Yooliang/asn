//! 無視窗版（asn-bridge）被看的那一端（#2863 (4)）：接上和電腦版同一個輪詢主體（`view_poll`）與同一個 port（`live_port`）。
//! 握手驗章、公鑰比對、金鑰變了拒絕、本機開關、通知信全是共用的那一份；這裡只決定：沒有畫面時要讓本人知道的事寫在 bridge.log。
//! 只看得到、打得進 ASN 內建終端裡的夥伴；使用者自己在 tmux 等開的視窗一律拒絕。紀錄不寫打的字與畫面內容。
#![cfg_attr(feature = "gui", allow(dead_code))]
use crate::bridge::core::BridgeLog;
use crate::launch::term::LiveTerms;
use crate::live_port::{LiveTPort, PortShell, Watch};
use crate::relay::Relay;
use crate::{device_id, input_consent, view_poll};
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[path = "../device/headless_view_gate.rs"]
pub mod headless_view_gate;

/// 讀不到設備金鑰時多久再試
const KEY_RETRY: std::time::Duration = std::time::Duration::from_secs(600);

/// 這台目前不能被看的那一行
pub const NOT_VIEWABLE_LINE: &str = "view: 這台目前不能讓別台看畫面或遠端打字：";

/// 拒絕「不是 ASN 內建終端裡的夥伴」的那一行
pub const NO_WINDOW_LINE: &str = "只能看與打 ASN 內建終端裡的夥伴；自己在 tmux 或其他終端開的視窗看不到、也打不進，這次已拒絕";

/// 現在別台能不能看這台的畫面（給「去看畫面」這類說明句用）
pub fn screen_viewable(data_dir: &Path) -> bool {
    headless_view_gate::can_be_viewed_headless(data_dir)
}

/// 沒有紅條：誰在看、誰在打字寫進 bridge.log
pub struct HeadlessShell {
    log: Arc<BridgeLog>,
    rt: tokio::runtime::Handle,
}

impl PortShell for HeadlessShell {
    fn block_on<F: std::future::Future>(&self, f: F) -> F::Output {
        self.rt.block_on(f)
    }
    fn set_watching(&self, on: bool, id: &str, (who, window, _stop, typing, _partner): Watch) {
        let what = if typing { "看畫面並打字" } else { "看畫面" };
        self.log.line(&if on {
            format!("view {id}: 「{who}」開始在「{window}」{what}；要停止，到手機或電腦版 ASN 的「設定 → 安全性」關掉「允許我的其他設備」開頭的那一項，這台約一分鐘內跟上")
        } else {
            format!("view {id}: 「{who}」在「{window}」的{what}結束了")
        });
    }
    fn log(&self, line: &str) {
        self.log.line(line);
    }
}

pub struct HeadlessPollHost {
    pub log: Arc<BridgeLog>,
    pub rt: tokio::runtime::Handle,
    pub relay: Arc<Relay>,
    pub terms: Arc<LiveTerms>,
    pub data_dir: PathBuf,
    /// 即時頻道網址（含 anon 金鑰，不寫紀錄）
    pub net: Option<String>,
    /// 取設備金鑰；正式是 `device_id::live::key`（系統金鑰庫），測試換成不碰金鑰庫的
    pub key: fn(&Path) -> Result<device_id::DeviceKey, String>,
    pub gate_note: std::sync::Mutex<Option<String>>,
}

impl view_poll::ViewPollHost for HeadlessPollHost {
    type Port = LiveTPort<HeadlessShell>;
    fn log_line(&self, line: &str) {
        self.log.line(line);
    }
    fn view_net_url(&self) -> Option<String> {
        self.net.clone()
    }
    fn who_label(&self, known: &device_id::KnownPeers, d_node: &str, dev_label: &str, from_pub: &str, tofu: device_id::Tofu) -> String {
        input_consent::bar_label(&input_consent::who_of(known, d_node, dev_label, from_pub, tofu))
    }
    fn make_port(&self, a: view_poll::PortArgs) -> Self::Port {
        LiveTPort::new(HeadlessShell { log: self.log.clone(), rt: self.rt.clone() }, self.relay.clone(), self.terms.clone(), self.data_dir.clone(), a)
    }
    fn load_key(&self, dir: &Path) -> Result<device_id::DeviceKey, String> {
        (self.key)(dir)
    }
    fn gate_result(&self, _dir: &Path, verdict: &Result<(), String>) {
        let now = verdict.as_ref().err().cloned();
        let mut last = self.gate_note.lock().unwrap_or_else(|e| e.into_inner());
        if *last == now {
            return;
        }
        match &now {
            Some(why) => self.log.line(&format!("{NOT_VIEWABLE_LINE}{why}。開信、開夥伴照常；改好後不用重啟，下一輪檢查會自動放行")),
            None => self.log.line("view: 這台現在可以讓同一個本人的別台看畫面與打字了"),
        }
        *last = now;
    }
    fn can_show(&self, title: &str) -> bool {
        match self.terms.partner_term_id(title) {
            Ok(_) => true,
            // 原因是終端服務給的固定白話句
            Err(e) => {
                self.log.line(&format!("view: 「{title}」{e}。{NO_WINDOW_LINE}"));
                false
            }
        }
    }
    fn key_changed(&self, _node: &str, sign_pub: &str) {
        self.log.line(&format!(
            "view: 有一台設備的金鑰和這台記住的不一樣（指紋 {}），已拒絕它看畫面與打字，也通知了你的其他設備。無視窗版沒有「重新認這台」的操作；如果是你重裝了那台，把它的 ASN 更新到最新版、登入同一個帳號再連一次，就會自動認得；不是的話，請檢查登入帳號的安全",
            device_id::fp_grouped(sign_pub)
        ));
    }
}

/// 準備好設備金鑰、等到這台能被看，才開始輪詢。`can_view` 正式執行時是 `can_be_viewed_headless`（測試才換掉）
pub async fn serve<H: view_poll::ViewPollHost>(host: Arc<H>, relay: Arc<Relay>, data_dir: PathBuf, me_node: String, wake: Arc<tokio::sync::Notify>, can_view: fn(&Path) -> Result<(), String>) {
    // 第一次啟動要先建金鑰（有系統金鑰庫就在這一步包起來），之後的「能不能被看」才判得準
    loop {
        let (h, d) = (host.clone(), data_dir.clone());
        match tokio::task::spawn_blocking(move || h.load_key(&d).map(|_| ())).await.map_err(|e| e.to_string()).and_then(|r| r) {
            Ok(()) => break,
            Err(e) => {
                host.log_line(&format!("view: 讀不到這台的設備金鑰，現在不能讓別台看畫面，10 分鐘後再試：{e}"));
                tokio::time::sleep(KEY_RETRY).await;
            }
        }
    }
    loop {
        let verdict = can_view(&data_dir);
        host.gate_result(&data_dir, &verdict);
        if verdict.is_ok() {
            break;
        }
        crate::view_wake::wait_next(crate::poll_pace::Poll::Command, std::time::Duration::from_secs(crate::view_wake::POLL_INTERVAL_SECS), &wake, &mut crate::poll_pace::PollWatch::still()).await;
    }
    let (r, d, h) = (relay.clone(), data_dir.clone(), host.clone());
    let publish = tokio::spawn(async move {
        let load: crate::device_id::live::KeyLoader = {
            let h = h.clone();
            std::sync::Arc::new(move |dir: &Path| h.load_key(dir))
        };
        let say = move |line: &str| h.log_line(&format!("{}{line}", crate::key_bind::LOG_PREFIX));
        crate::key_bind::publish_until_known(&r, &d, load, &say, crate::key_bind::RETRY).await;
    });
    struct Abort(tokio::task::AbortHandle);
    impl Drop for Abort {
        fn drop(&mut self) {
            self.0.abort();
        }
    }
    let _publish = Abort(publish.abort_handle());
    view_poll::run_view_poller(host, relay, data_dir, me_node, wake, can_view).await;
}

#[cfg(test)]
#[path = "headless_view_tests.rs"]
mod tests;
