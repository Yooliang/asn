//! 同名的多個 Claude 視窗（#584）：列出是哪幾個、本人按「關掉」時只關指定的那一個 pid。
//! 守門與一般「關閉」相同（遠端管理開關、保護名單、可結束清單，見 guard／close）；
//! 另外要求「現在仍然同名的活視窗有兩個以上、而且這個 pid 是其中之一」，不是同名的視窗一律不動。
use super::*;
use crate::bridge::dup_session::{self, DupWin};

impl PartnerOps {
    /// 同名的那幾位目前活著的互動式 Claude 視窗（殘檔、pid 被重用的不算），依開啟時間排序
    pub(crate) fn dup_windows(&self, same_name: &[PartnerId]) -> Vec<DupWin> {
        let os = self.env.os();
        let table = os.processes();
        let live = self.partner_windows(same_name);
        if live.len() < 2 {
            return live.into_iter().map(|w| DupWin { pid: w.pid, session_id: w.session_id, started_ms: w.started_ms, by_asn: false, remote: false }).collect();
        }
        let mut out: Vec<DupWin> = live
            .into_iter()
            .map(|w| DupWin {
                by_asn: switch::opened_by_asn(os, &table, w.pid),
                remote: os.cmdline(w.pid).map(|l| dup_session::has_remote_control(&switch::parse_cmdline(&l))).unwrap_or(false),
                pid: w.pid,
                session_id: w.session_id,
                started_ms: w.started_ms,
            })
            .collect();
        out.sort_by_key(|w| (w.started_ms, w.pid));
        out
    }

    /// 關掉同名視窗中指定的那一個。回（成功與否, 給寄件人看的短句）
    pub(crate) fn close_dup(&self, same_name: &[PartnerId], name: &str, pid: u32) -> (bool, String) {
        // 與一般操作、斜線指令同一把鎖（鍵是夥伴代號）：同名的那幾位一起佔，任何一位正在忙就不做
        let keys: Vec<String> = same_name.iter().map(PartnerId::to_string).collect();
        if !self.claim(&keys) {
            return (false, "這個視窗正在處理上一個操作，請稍後再試".into());
        }
        let r = self.close_dup_turn(same_name, name, pid);
        self.release(&keys);
        r
    }

    fn close_dup_turn(&self, same_name: &[PartnerId], name: &str, pid: u32) -> (bool, String) {
        let wins = self.dup_windows(same_name);
        if wins.len() < 2 {
            return (false, "已經只剩一個視窗了".into());
        }
        let Some(w) = wins.iter().find(|w| w.pid == pid) else {
            return (false, "找不到這個視窗，可能已經關了".into());
        };
        // 交給保護名單與 resolve 的是視窗現名（sessions 檔裡的值）；`name` 可能是 ASN 用的名字
        let raw = self.session_rec(pid).and_then(|s| s.get("name").and_then(Value::as_str).map(str::to_string)).unwrap_or_else(|| name.to_string());
        if (self.protect)(&raw, pid) || (self.protect)(name, pid) {
            return (false, PROTECTED.into());
        }
        let t = match switch::resolve(self.env.os(), &self.dirs.sessions, &raw, Some((pid, &w.session_id))) {
            Ok(t) => t,
            Err(e) => return (false, format!("沒關掉：{e}")),
        };
        let r = self.close(&t);
        if r.status == "ok" {
            (true, "已關掉，剛才的信會自動重送".into())
        } else {
            (false, format!("沒關掉：{}", r.detail))
        }
    }

    /// 本人按了「關掉」：背景關（不擋收信），做完回信、寫往來記錄與 log、ack 原信
    pub(crate) fn start_close_dup(self: &Arc<Self>, job: CommandJob, same_name: Vec<PartnerId>, pid: u32) {
        self.mark_job_started(&job.mail_id);
        let me = self.clone();
        tokio::spawn(async move {
            let (m2, name) = (me.clone(), job.window.clone());
            let (good, text) = tokio::task::spawn_blocking(move || m2.close_dup(&same_name, &name, pid)).await.unwrap_or_else(|e| (false, format!("沒關掉：背景工作失敗：{e}")));
            me.finish_job(&job, good, &text).await;
        });
    }
}
