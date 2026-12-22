use super::name_notice::{told_before, ToldKey};
use super::*;
use crate::bridge::name_gate::claude_only_same;

pub(super) const ROSTER_FRESH_MS: u64 = 5_000;

impl Core {
    pub(super) fn tell_claude_same_names(&mut self) {
        let wins: Vec<(u32, String, ToldKey, Option<String>)> = self.claude_roster.iter().filter(|w| w.engine == "claude").map(|w| (w.pid, w.name.clone(), self.key_of(w), w.session_id.clone())).collect();
        let mut still = HashSet::new();
        for (pid, name, key, session) in &wins {
            let Some((_, other, _, _)) = wins.iter().find(|(p, n, _, _)| p != pid && claude_only_same(n, name)) else { continue };
            still.insert(key.clone());
            if self.socket_address(*pid, session.as_deref()).is_none() {
                self.log.line(&format!("pid={pid} name {name}: Claude treats it as the same name as {other}, but its session file has no messaging socket; will try again next round"));
                continue;
            }
            if told_before(&mut self.claude_same_told, key.clone(), *pid, (name.clone(), other.clone())) {
                continue;
            }
            self.log.line(&format!("pid={pid} name {name}: Claude treats it as the same name as {other}, window told"));
            self.window_tells.push((*pid, format!("（收發室）你的名字「{name}」會被 Claude 當成和這台電腦上另一個視窗「{other}」同名（只差空格、連字號或大小寫的算同名），寄給你的信，收發室會直接送進這個視窗；但群組訊息，以及兩個視窗直接互相傳話時，Claude 會分不出是哪一個而退回。想避免的話，可以在這個視窗用 /rename 改成不同的名字；改好之後就不會再提醒。")));
        }
        self.claude_same_told.retain(|k, _| still.contains(k));
    }

    pub(super) async fn refresh_roster_if_stale(&mut self, label: &str) {
        if self.now.saturating_sub(self.roster_at) < ROSTER_FRESH_MS || self.claude_same_ids(label).is_empty() {
            return;
        }
        self.watch_local(self.now).await;
    }
}
