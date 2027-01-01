use super::acp_config::{WorkerCfg, WorkerKey};
use super::acp_worker::admin::LoadState;
use super::acp_worker::handoff::NoHandoff;
use super::acp_worker::{Store, WorkerHandle};
use super::{EngineEvent, EventTx, KeylessList};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

pub const ADOPT_WAIT_MS: u64 = 60_000;

const NEW_TALK_WAIT: std::time::Duration = std::time::Duration::from_secs(60);

pub trait AcpAdmin: Send + Sync {
    fn has_worker(&self, key: &WorkerKey) -> bool;
    fn name_in_use(&self, name: &str) -> bool;
    #[cfg(test)]
    fn key_of(&self, shown: &str) -> Option<WorkerKey>;
    fn info(&self, key: &WorkerKey) -> Option<Value>;
    fn restart(&self, key: &WorkerKey) -> Result<Value, String>;
    fn wait_started(&self, _key: &WorkerKey, _max: std::time::Duration) -> Result<(), String> {
        Ok(())
    }
    fn stop(&self, key: &WorkerKey) -> Result<Value, String>;
    fn halt_turn(&self, _key: &WorkerKey) -> Result<Value, String> {
        Err(crate::i18n::text("zh-Hant", "partner.interrupt_cannot", &[]))
    }
    fn set_effort(&self, _key: &WorkerKey, _level: &str) -> Result<Value, String> {
        Err(super::acp_effort::no_effort())
    }
    fn set_model(&self, _key: &WorkerKey, _model: &str) -> Result<Value, String> {
        Err("這台電腦的 ASN 還不能切換這類工作者的模型".into())
    }
    /// 移除這個夥伴：結束程序，從名冊與記下的模型刪掉；中途失敗就回報做到哪一步
    fn remove(&self, _key: &WorkerKey) -> Result<Value, String> {
        Err("這台電腦的 ASN 還不能移除這類工作者".into())
    }
    /// 改名：對話與工作資料夾不變，用新名字重開；中途失敗就恢復原名
    fn rename(&self, _key: &WorkerKey, _new_name: &str) -> Result<Value, String> {
        Err("這台電腦的 ASN 還不能替這類工作者改名".into())
    }
    fn ready_to_hand_over(&self, _key: &WorkerKey) -> Result<(), String> {
        Err(crate::i18n::text("zh-Hant", "handoff.cannot", &[]))
    }
    fn hold_mail(&self, _key: &WorkerKey, _hold: bool) {}
    fn write_handoff(&self, _key: &WorkerKey, _ask: &str) -> Result<String, NoHandoff> {
        Err(NoHandoff { why: crate::i18n::text("zh-Hant", "handoff.cannot", &[]), try_new_chat: false })
    }
    fn take_over(&self, _key: &WorkerKey, _first_words: &str) -> Result<Value, String> {
        Err(crate::i18n::text("zh-Hant", "handoff.cannot", &[]))
    }
    fn new_chat(&self, key: &WorkerKey, note: &str) -> Result<Value, String>;
    fn adopt(&self, _session_id: &str, _cwd: &str) -> Result<Value, String> { Err(crate::i18n::text("zh-Hant", "partner.adopt_no_config", &[])) }
    fn adopt_plan(&self, _session_id: &str, _cwd: &str) -> Result<Option<Value>, String> { Err(crate::i18n::text("zh-Hant", "partner.adopt_no_config", &[])) }
}

pub struct Slot {
    pub key: WorkerKey,
    pub name: String,
    pub handle: WorkerHandle,
}

impl Slot {
    /// 缺固定編號鍵的進不了清單
    pub fn of(handle: WorkerHandle) -> Option<Slot> {
        let (key, name) = (handle.cfg().key()?, handle.cfg().name.clone());
        Some(Slot { key, name, handle })
    }
}

/// 清單裡顯示名是這個的那一位：只給收件地址（寄信、舊名轉寄）與擋撞名用
pub fn holding<'a>(ws: &'a [Slot], name: &str) -> Option<&'a Slot> {
    ws.iter().find(|s| s.name == name)
}

pub fn names_clash(a: &str, b: &str) -> bool {
    a.eq_ignore_ascii_case(b)
}

/// 固定編號鍵是這一把的那一位在清單裡的位置。恰好一位才回：手寫設定裡兩位填了同一個值就不猜
fn position(ws: &[Slot], key: &WorkerKey) -> Option<usize> {
    let mut hits = ws.iter().enumerate().filter(|(_, s)| s.key == *key).map(|(i, _)| i);
    let first = hits.next()?;
    hits.next().is_none().then_some(first)
}

/// 固定編號鍵是這一把的那一位（恰好一位才回）
pub fn keyed<'a>(ws: &'a [Slot], key: &WorkerKey) -> Option<&'a Slot> {
    position(ws, key).map(|i| &ws[i])
}

pub const NOT_FOUND: &str = "找不到這個工作者";
pub const KEY_SHARED: &str = "有兩位工作者的設定重複了，ASN 分不清是哪一位，請到那台電腦的設定裡改掉其中一位";
pub const ROSTER_UNREADABLE: &str = "這台電腦暫時讀不到夥伴的記錄，什麼都沒動，請稍後再試";

const RENAME_OUTSIDE_CONFIG: &str = "這位是另外設定的，請到那台電腦改名";
const REMOVE_OUTSIDE_CONFIG: &str = "這位是另外設定的，不能從這裡移除，請到那台電腦的設定裡移除";
const REMOVE_HALF_PARTNERS: &str = "這位已經停掉了，但「開新夥伴」的記錄沒清乾淨";
const REMOVE_HALF_ADOPTED: &str = "這位已經停掉了，但接手夥伴的記錄沒清乾淨";
const REMOVE_HALF_MODEL: &str = "這位已經停掉了，但記下的模型沒清乾淨";

fn missing_in(ws: &[Slot], key: &WorkerKey) -> &'static str {
    if ws.iter().filter(|s| s.key == *key).count() > 1 { KEY_SHARED } else { NOT_FOUND }
}

pub type AdoptSource = Arc<dyn Fn() -> Option<AdoptEnv> + Send + Sync>;

pub struct AcpAdminImpl {
    pub workers: Arc<Mutex<Vec<Slot>>>,
    pub adopt: AdoptSource,
    pub models_file: PathBuf,
    pub partners_file: PathBuf,
    pub adopted_file: PathBuf,
    pub renames_file: PathBuf,
    pub agents_file: PathBuf,
    pub events: EventTx,
}

#[derive(Clone)]
pub struct AdoptEnv {
    pub make: Arc<dyn Fn(Arc<WorkerCfg>) -> WorkerHandle + Send + Sync>,
    pub store: Arc<Store>,
    pub file: PathBuf,
    pub events: EventTx,
    pub wait_ms: u64,
    /// 沒有現成的 Grok 工作者時，用「開新夥伴」的 grok 啟動設定（授權、白名單、執行檔檢查都照開新夥伴那條路）做接手的底；參數是要接手的資料夾
    pub base: Arc<dyn Fn(&str) -> Result<WorkerCfg, String> + Send + Sync>,
}

/// 接手名冊（重啟後把專屬工作者建回來）：[(name, session_id, cwd, worker_id)]。舊的那一筆沒有 worker_id 就是空字串，不補。
/// 沒有檔案＝空名冊；檔在但讀不到（被占用、權限）或讀不懂回錯，讓呼叫端記 log、不把「讀不到」當成「沒有人」
pub fn try_read_adopted(file: &Path) -> Result<Vec<(String, String, String, String)>, String> {
    super::partner_queue::try_read_roster(file, "接手夥伴記錄", "adopted", "session_id")
}

/// 同 [`try_read_adopted`]，讀不到就當空。只給沒有地方記 log 的呼叫端（每輪重算的提示清單、測試）用
pub fn read_adopted(file: &Path) -> Vec<(String, String, String, String)> {
    try_read_adopted(file).unwrap_or_default()
}

/// 改接手名冊的唯一寫入點：只動 `edit` 指到的那幾筆，其他筆原樣保留（含沒有 worker_id 的舊筆、讀不出欄位的筆）。
/// 沒有檔案＝空名冊；檔在但讀不到或讀不懂時不寫，免得把舊內容整份洗掉
fn edit_adopted(file: &Path, edit: impl FnOnce(&mut Vec<Value>) -> Result<(), String>) -> Result<(), String> {
    let mut v = match std::fs::read_to_string(file) {
        Ok(t) => serde_json::from_str::<Value>(&t).map_err(|e| format!("接手夥伴記錄讀不懂：{e}"))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => json!({ "version": 1, "adopted": [] }),
        Err(e) => return Err(format!("接手夥伴記錄讀不到：{e}")),
    };
    let arr = v.get_mut("adopted").and_then(Value::as_array_mut).ok_or("接手夥伴記錄格式不對")?;
    edit(arr)?;
    crate::settings::atomic::write(file, v.to_string().as_bytes(), crate::settings::atomic::SETTINGS).map_err(|e| format!("接手夥伴記錄寫不進去：{e}"))
}

/// 接手名冊裡 `key` 那一位改名（對話編號、資料夾、固定編號鍵不變）
fn rename_adopted(file: &Path, key: &WorkerKey, to: &str) -> Result<(), String> {
    edit_adopted(file, |arr| {
        let e = arr.iter_mut().find(|e| key.is_row(e)).ok_or("接手夥伴記錄裡沒有這一筆")?;
        e["name"] = json!(to);
        Ok(())
    })
}

fn mark_handed_over(file: &Path, key: &WorkerKey) -> Result<(), String> {
    edit_adopted(file, |arr| {
        arr.iter_mut().filter(|e| key.is_row(e)).for_each(|e| e["handed_over"] = json!(true));
        Ok(())
    })
}

pub fn is_handed_over(file: &Path, key: &WorkerKey) -> bool {
    let rows = std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok());
    rows.as_ref().and_then(|v| v["adopted"].as_array()).is_some_and(|a| a.iter().any(|e| key.is_row(e) && e["handed_over"] == true))
}

fn remember_adopted(file: &Path, row: Value) -> Result<(), String> {
    edit_adopted(file, |arr| {
        let key = WorkerKey::of_row(&row);
        arr.retain(|e| match WorkerKey::of_row(e) {
            Some(old) => key.as_ref() != Some(&old),
            None => e.get("name") != row.get("name"),
        });
        arr.push(row);
        Ok(())
    })
}

/// 從接手名冊的內容拿掉 `key` 那一位的各筆
fn drop_rows(rows: &mut Vec<Value>, key: &WorkerKey) {
    rows.retain(|e| !key.is_row(e));
}

/// 缺固定編號鍵、沒載入的內建通道舊筆（#2479）的名字，只讀不改：兩份名冊裡的可以整批移除，寫在手寫設定檔裡的要本人改檔
pub fn keyless_list(agents_file: &Path, partners_file: &Path, adopted_file: &Path) -> KeylessList {
    // 這裡只要名字；工作資料夾的預設位置只影響設定檔條目的完整路徑，用不到
    let work_dir = partners_file.parent().unwrap_or(Path::new(""));
    let config = super::acp_config::load_workers_config(agents_file, work_dir).workers.into_iter().filter(|c| c.worker_id.is_empty()).map(|c| c.name).collect();
    let partners = super::partner_queue::read_partners(partners_file).into_iter().filter(|p| p.3.is_empty()).map(|p| p.0);
    let adopted = read_adopted(adopted_file).into_iter().filter(|a| a.3.is_empty()).map(|a| a.0);
    KeylessList { removable: partners.chain(adopted).collect(), config, same_name: vec![] }
}

/// 把兩份名冊裡缺固定編號鍵的舊筆整批移除（#2479）。只刪欄位齊、缺 `worker_id` 的筆（讀得出來、列在提示裡的那些）；
/// 手寫設定檔與記下的模型都不動。兩份各做各的：一份讀不懂或寫不進去就回錯、那一份原樣，另一份照做
pub fn remove_keyless(partners_file: &Path, adopted_file: &Path) -> Result<(), String> {
    let partners = super::partner_queue::forget_keyless(partners_file).map_err(|e| format!("「開新夥伴」記錄沒清掉（{e}）"));
    let adopted = if adopted_file.exists() {
        edit_adopted(adopted_file, |arr| {
            arr.retain(|e| {
                let filled = |k: &str| e.get(k).and_then(Value::as_str).is_some_and(|s| !s.is_empty());
                !(filled("name") && filled("session_id") && filled("cwd") && !filled("worker_id"))
            });
            Ok(())
        })
    } else {
        Ok(())
    };
    let errors: Vec<String> = [partners.err(), adopted.err()].into_iter().flatten().collect();
    if errors.is_empty() { Ok(()) } else { Err(errors.join("；")) }
}

mod fill;
pub use fill::fill_keyless_config;

#[derive(Clone, Copy, PartialEq)]
enum Roster {
    Partners,
    Adopted,
    Agents,
}

type Undo = (&'static str, Box<dyn FnOnce() -> Result<(), String>>);

pub const BAD_NAME: &str = "名字只能用英數、中文、連字號";
pub const RENAME_FAILED: &str = "改名失敗，已恢復原名";
pub const RENAME_HALF: &str = "改名失敗，有檔案沒改回";

fn roll_back(undo: Vec<Undo>, note: &dyn Fn(String), from: &str, to: &str) -> bool {
    let mut all = true;
    for (what, u) in undo.into_iter().rev() {
        if let Err(e) = u() {
            all = false;
            note(format!("acp: 改名 {from} → {to} 失敗後還原失敗：{what}沒能改回去（{e}）"));
        }
    }
    all
}

impl AcpAdminImpl {
    fn find(&self, key: &WorkerKey) -> Option<WorkerHandle> {
        let ws = self.workers.lock().unwrap();
        position(&ws, key).map(|i| ws[i].handle.clone())
    }

    /// `find` 找不到時回給畫面的原因
    fn missing(&self, key: &WorkerKey) -> &'static str {
        missing_in(&self.workers.lock().unwrap(), key)
    }

    fn unreadable(&self, doing: &str, e: String) -> String {
        if let Some(env) = (self.adopt)() {
            env.store.note(format!("acp: {doing}時名冊讀不到：{e}"));
        }
        ROSTER_UNREADABLE.to_string()
    }

    /// 這一位在不在「開新夥伴」名冊、接手名冊：(在開新夥伴名冊, 在接手名冊)。哪一份讀不到就回錯，呼叫端什麼都還沒動
    fn memberships(&self, key: &WorkerKey, doing: &str) -> Result<(bool, bool), String> {
        let partners = super::partner_queue::try_read_partners(&self.partners_file).map_err(|e| self.unreadable(doing, e))?;
        let adopted = try_read_adopted(&self.adopted_file).map_err(|e| self.unreadable(doing, e))?;
        Ok((partners.iter().any(|(_, _, _, id)| key.is(id)), adopted.iter().any(|(_, _, _, id)| key.is(id))))
    }

    /// 正叫這個名字的那一位（擋撞名用）
    fn holder_of(&self, name: &str) -> Option<WorkerHandle> {
        holding(&self.workers.lock().unwrap(), name).map(|s| s.handle.clone())
    }

    /// 改名前的檢查（握著工作者清單時呼叫，什麼都不動）：回 (在清單裡的位置, 從哪份名冊來)
    fn rename_check(&self, ws: &[Slot], key: &WorkerKey, new_name: &str) -> Result<(usize, Roster), String> {
        if !crate::bridge::name_gate::is_compliant(new_name) {
            return Err(BAD_NAME.into());
        }
        let i = position(ws, key).ok_or_else(|| missing_in(ws, key))?;
        let current = ws[i].name.as_str();
        if names_clash(new_name, current) {
            return Err("新名字和現在的一樣".into());
        }
        let partners = super::partner_queue::try_read_partners(&self.partners_file).map_err(|e| self.unreadable("改名", e))?;
        let adopted = try_read_adopted(&self.adopted_file).map_err(|e| self.unreadable("改名", e))?;
        let config = fill::read_config_rows(&self.agents_file).map_err(|e| self.unreadable("改名", e))?;
        let same = |n: &str| names_clash(n, new_name);
        if ws.iter().any(|s| same(&s.name)) || partners.iter().any(|(n, _, _, _)| same(n)) || adopted.iter().any(|(n, _, _, _)| same(n)) || config.iter().any(|(n, _)| same(n)) {
            return Err("已有同名的夥伴，換個名字".into());
        }
        let in_config = config.iter().filter(|(_, id)| key.is(id)).count();
        let roster = if partners.iter().any(|(_, _, _, id)| key.is(id)) {
            Roster::Partners
        } else if adopted.iter().any(|(_, _, _, id)| key.is(id)) {
            Roster::Adopted
        } else if in_config == 1 {
            Roster::Agents
        } else if in_config > 1 {
            return Err(KEY_SHARED.into());
        } else {
            return Err(RENAME_OUTSIDE_CONFIG.into());
        };
        let w = &ws[i].handle;
        if w.admin_stopped() {
            return Err("已停止，請先重開".into());
        }
        // 沒有對話編號的改名，後台會當成新夥伴（夥伴身分接不上），所以先擋
        if !super::acp::roster_session_ok(&w.session_id()) {
            return Err("還沒有對話，請先寄一封信給它".into());
        }
        Ok((i, roster))
    }

    fn move_files(&self, store: &Arc<Store>, roster: Roster, key: &WorkerKey, name: &str, new_name: &str) -> Result<(), String> {
        let mut undo: Vec<Undo> = vec![];
        let (from, to) = (name.to_string(), new_name.to_string());
        let fail = |what: &str, e: String| {
            store.note(format!("acp: 改名 {from} → {to}：{what}（{e}）"));
            what.to_string()
        };
        let r = (|| -> Result<(), String> {
            let label = match roster {
                Roster::Partners => {
                    super::partner_queue::rename(&self.partners_file, key, &to).map_err(|e| fail("名冊寫不進去", e))?;
                    "名冊"
                }
                Roster::Adopted => {
                    rename_adopted(&self.adopted_file, key, &to).map_err(|e| fail("接手名冊寫不進去", e))?;
                    "接手名冊"
                }
                Roster::Agents => {
                    fill::rename_config_worker(&self.agents_file, key, &to, &|m| store.note(m)).map_err(|e| {
                        store.note(format!("acp: 改名 {from} → {to}：設定檔寫不進去（{e}）"));
                        e
                    })?;
                    "設定檔"
                }
            };
            let (k, back) = (key.clone(), from.clone());
            let (partners_file, adopted_file, agents_file) = (self.partners_file.clone(), self.adopted_file.clone(), self.agents_file.clone());
            let note_store = store.clone();
            undo.push((label, Box::new(move || match roster {
                Roster::Partners => super::partner_queue::rename(&partners_file, &k, &back),
                Roster::Adopted => rename_adopted(&adopted_file, &k, &back),
                Roster::Agents => fill::rename_config_worker(&agents_file, &k, &back, &|m| note_store.note(m)),
            })));
            let written = super::acp_renames::record(&self.renames_file, key, &from, &to, crate::heartbeat::now_ms()).map_err(|e| fail("舊名對照寫不進去", e))?;
            if !written {
                store.note(format!("acp: 改名 {from} → {to}：舊名對照是較新版本寫的，這次不記"));
            }
            Ok(())
        })();
        match r {
            Ok(()) => Ok(()),
            Err(e) if e == fill::RENAME_CONFIG_HALF || e == fill::RENAME_CONFIG_CHANGED => {
                roll_back(undo, &|m| store.note(m), name, new_name);
                Err(e)
            }
            Err(_) if roll_back(undo, &|m| store.note(m), name, new_name) => Err(RENAME_FAILED.into()),
            Err(_) => Err(RENAME_HALF.into()),
        }
    }
}

enum AdoptPlan {
    Already(Value),
    Ready { env: AdoptEnv, base: WorkerCfg, name: String },
}

impl AcpAdminImpl {
    fn adopt_plan_inner(&self, session_id: &str, cwd: &str) -> Result<AdoptPlan, String> {
        let env = (self.adopt)().ok_or_else(|| crate::i18n::text("zh-Hant", "partner.adopt_no_config", &[]))?;
        let already = |shown: String| Ok(AdoptPlan::Already(json!({ "kind": "adopt", "name": shown, "already": true })));
        let using = self.workers.lock().unwrap().iter().find(|s| !session_id.is_empty() && env.store.get(s.handle.cfg()) == session_id).map(|s| s.name.clone());
        if let Some(name) = using { return already(name); }
        let existing = self.workers.lock().unwrap().iter().map(|s| s.handle.cfg().clone()).find(|c| c.roster_engine == "grok" && c.protocol == "acp" && !c.adopted);
        let base = match existing { Some(c) => c, None => (env.base)(cwd)? };
        let mut name = super::grok_adopt::worker_name(cwd, "");
        if let Some(w) = self.holder_of(&name) {
            if env.store.get(w.cfg()) == session_id { return already(name); }
            name = super::grok_adopt::worker_name(cwd, session_id);
            if let Some(w) = self.holder_of(&name) {
                if env.store.get(w.cfg()) == session_id { return already(name); }
                return Err("已經有同名的專屬背景夥伴在用別的對話，沒辦法再開".into());
            }
        }
        Ok(AdoptPlan::Ready { env, base, name })
    }

    fn left_old_talk(&self, key: &WorkerKey, w: &WorkerHandle) {
        if !w.cfg().adopted {
            return;
        }
        if let Err(e) = mark_handed_over(&self.adopted_file, key) {
            if let Some(env) = (self.adopt)() {
                env.store.note(format!("acp: takeover book not updated after the new session; a restart may resume the old one: {e}"));
            }
        }
    }
}

impl AcpAdmin for AcpAdminImpl {
    fn has_worker(&self, key: &WorkerKey) -> bool {
        self.find(key).is_some()
    }

    fn name_in_use(&self, name: &str) -> bool {
        self.holder_of(name).is_some()
    }

    #[cfg(test)]
    fn key_of(&self, shown: &str) -> Option<WorkerKey> {
        self.holder_of(shown).and_then(|w| w.cfg().key())
    }

    fn info(&self, key: &WorkerKey) -> Option<Value> {
        let found = self.find(key)?;
        let mut told = found.snapshot().told();
        told["not_running_why"] = json!(found.down_reply());
        Some(told)
    }

    fn restart(&self, key: &WorkerKey) -> Result<Value, String> {
        let w = self.find(key).ok_or_else(|| self.missing(key))?;
        let pid = w.admin_restart()?;
        Ok(json!({ "kind": "acp", "pid": pid, "kept_session": w.snapshot().has_session }))
    }

    fn wait_started(&self, key: &WorkerKey, max: std::time::Duration) -> Result<(), String> {
        self.find(key).ok_or_else(|| self.missing(key))?.wait_started(max)
    }

    fn stop(&self, key: &WorkerKey) -> Result<Value, String> {
        let w = self.find(key).ok_or_else(|| self.missing(key))?;
        let pid = w.admin_stop()?;
        Ok(json!({ "kind": "acp", "pid": pid, "stopped": true }))
    }

    fn halt_turn(&self, key: &WorkerKey) -> Result<Value, String> {
        let halted = self.find(key).ok_or_else(|| self.missing(key))?.halt_turn()?;
        Ok(json!({ "kind": "acp", "halted": halted }))
    }

    fn set_model(&self, key: &WorkerKey, model: &str) -> Result<Value, String> {
        let w = self.find(key).ok_or_else(|| self.missing(key))?;
        let (pid, restarted, saved) = w.admin_set_model(model, &self.models_file)?;
        Ok(json!({ "kind": "acp", "pid": pid, "model": model, "restarted": restarted, "saved": saved }))
    }

    fn set_effort(&self, key: &WorkerKey, level: &str) -> Result<Value, String> {
        let w = self.find(key).ok_or_else(|| self.missing(key))?;
        let (pid, saved) = w.admin_set_effort(level)?;
        Ok(json!({ "kind": "acp", "pid": pid, "effort": level, "restarted": false, "effort_saved": saved }))
    }

    fn remove(&self, key: &WorkerKey) -> Result<Value, String> {
        let w = self.find(key).ok_or_else(|| self.missing(key))?;
        let (in_partners, in_adopted) = self.memberships(key, "移除")?;
        if !in_partners && !in_adopted {
            return Err(REMOVE_OUTSIDE_CONFIG.into());
        }
        let pid = w.admin_remove()?;
        self.workers.lock().unwrap().retain(|s| s.key != *key);
        let _ = self.events.send(EngineEvent::RosterChanged("acp"));
        let half = |screen: &'static str, left: &'static str, e: String| {
            if let Some(env) = (self.adopt)() {
                env.store.note(format!("acp: 移除只做到一半，程序已結束；{left}：{e}"));
            }
            screen.to_string()
        };
        if in_partners {
            super::partner_queue::forget(&self.partners_file, key).map_err(|e| half(REMOVE_HALF_PARTNERS, "「開新夥伴」的記錄沒清掉，重啟 ASN 後它會回來", e))?;
        }
        if in_adopted {
            edit_adopted(&self.adopted_file, |arr| {
                drop_rows(arr, key);
                Ok(())
            })
            .map_err(|e| half(REMOVE_HALF_ADOPTED, "接手夥伴的記錄沒清掉，重啟 ASN 後它會回來", e))?;
        }
        let efforts = self.models_file.with_file_name(super::acp_effort::EFFORTS_FILE);
        if let Some(dir) = self.models_file.parent() {
            super::acp_missed::clear(dir, key.as_str()).map_err(|e| half(REMOVE_HALF_MODEL, "missed model note left behind", e))?;
        }
        super::acp_models::remove(&self.models_file, key).map_err(|e| half(REMOVE_HALF_MODEL, "記下的模型沒清掉（工作者不會再回來）", e))?;
        super::acp_models::remove(&efforts, key).map_err(|e| half(REMOVE_HALF_MODEL, "acp-effort-choices.json not cleaned", e))?;
        Ok(json!({ "kind": "acp", "pid": pid, "removed": true }))
    }

    fn rename(&self, key: &WorkerKey, new_name: &str) -> Result<Value, String> {
        let env = (self.adopt)().ok_or("工作者管理還沒啟動")?;
        let mut ws = self.workers.lock().unwrap();
        let current = position(&ws, key).map(|i| ws[i].name.clone()).unwrap_or_default();
        let (i, roster) = self.rename_check(&ws, key, new_name).inspect_err(|e| env.store.note(format!("acp: 工作者 {current} 改名為 {new_name} 擋下：{e}")))?;
        let old = ws[i].handle.clone();
        let pid = old.admin_detach()?;
        if let Err(e) = self.move_files(&env.store, roster, key, &current, new_name) {
            old.start();
            return Err(e);
        }
        let w = (env.make)(Arc::new(old.renamed_cfg(new_name)));
        w.mark_renamed(&crate::partner::id::DisplayName::new(&current), old.pending_intro());
        ws[i] = Slot { key: key.clone(), name: new_name.to_string(), handle: w.clone() };
        drop(ws);
        w.start();
        env.store.note(format!("acp: 工作者 {current} 改名為 {new_name}（結束程序 pid={pid}，帶原本的對話重開）"));
        let _ = self.events.send(EngineEvent::RosterChanged("acp"));
        Ok(json!({ "kind": "acp", "pid": pid, "old_name": current, "new_name": new_name }))
    }

    fn ready_to_hand_over(&self, key: &WorkerKey) -> Result<(), String> {
        self.find(key).ok_or_else(|| self.missing(key))?.ready_to_hand_over()
    }

    fn hold_mail(&self, key: &WorkerKey, hold: bool) {
        if let Some(w) = self.find(key) {
            w.hold_mail(hold);
        }
    }

    fn write_handoff(&self, key: &WorkerKey, ask: &str) -> Result<String, NoHandoff> {
        let w = self.find(key).ok_or_else(|| NoHandoff { why: self.missing(key).to_string(), try_new_chat: false })?;
        w.write_handoff(ask)
    }

    fn take_over(&self, key: &WorkerKey, first_words: &str) -> Result<Value, String> {
        let w = self.find(key).ok_or_else(|| self.missing(key))?;
        let pid = w.take_over(first_words, NEW_TALK_WAIT)?;
        self.left_old_talk(key, &w);
        Ok(json!({ "kind": "acp", "pid": pid }))
    }

    fn new_chat(&self, key: &WorkerKey, note: &str) -> Result<Value, String> {
        let w = self.find(key).ok_or_else(|| self.missing(key))?;
        let pid = w.admin_new_chat(note, NEW_TALK_WAIT)?;
        self.left_old_talk(key, &w);
        Ok(json!({ "kind": "acp", "pid": pid }))
    }

    fn adopt_plan(&self, session_id: &str, cwd: &str) -> Result<Option<Value>, String> {
        match self.adopt_plan_inner(session_id, cwd)? {
            AdoptPlan::Already(v) => Ok(Some(v)),
            AdoptPlan::Ready { .. } => Ok(None),
        }
    }

    fn adopt(&self, session_id: &str, cwd: &str) -> Result<Value, String> {
        let (env, base, name) = match self.adopt_plan_inner(session_id, cwd)? {
            AdoptPlan::Already(v) => return Ok(v),
            AdoptPlan::Ready { env, base, name } => (env, base, name),
        };
        let cfg = Arc::new(super::grok_adopt::adopted_cfg(&base, &name, cwd, session_id));
        env.store.set(&cfg, session_id);
        let w = (env.make)(cfg.clone());
        let slot = Slot::of(w.clone()).ok_or("這個工作者的設定不完整，沒辦法開起來")?;
        let key = slot.key.clone();
        w.mark_adopted();
        self.workers.lock().unwrap().push(slot);
        w.start();
        let t0 = std::time::Instant::now();
        let outcome = loop {
            match w.load_state(session_id) {
                LoadState::Ready => break Ok(()),
                LoadState::Failed(e) => break Err(e),
                LoadState::Loading => {}
            }
            if t0.elapsed().as_millis() as u64 > env.wait_ms {
                break Err("等了太久，對話還沒載入完".to_string());
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        };
        if let Err(e) = outcome {
            w.stop();
            self.workers.lock().unwrap().retain(|s| s.key != key);
            env.store.clear(&cfg);
            return Err(format!("專屬工作者沒能載入那段對話，已撤掉：{e}"));
        }
        // 成功才寫進接手名冊。寫不進去時工作者照跑，只是重啟後不會回來：記一行
        if let Err(e) = remember_adopted(&env.file, json!({ "name": name, "session_id": session_id, "cwd": cwd, "worker_id": cfg.worker_id })) {
            env.store.note(format!("acp: adopted roster not saved, this worker will not survive a restart: {e}"));
        }
        let _ = env.events.send(EngineEvent::RosterChanged("acp"));
        Ok(json!({ "kind": "adopt", "name": name, "already": false }))
    }
}

/// 測試用：照畫面上的名字找到那一位的固定編號鍵，再叫管理入口
#[cfg(test)]
pub mod by_shown {
    use super::{AcpAdmin, WorkerKey};
    use serde_json::Value;
    use std::sync::Arc;

    #[derive(Clone)]
    pub struct ByShown(pub Arc<dyn AcpAdmin>);

    impl ByShown {
        /// 沒有叫這個名字的就交一把不存在的鍵，回覆是管理入口自己的「找不到」
        fn key(&self, shown: &str) -> WorkerKey {
            self.0.key_of(shown).unwrap_or_else(|| WorkerKey::new("test-no-such-worker").unwrap())
        }
        pub fn has_worker(&self, shown: &str) -> bool {
            self.0.has_worker(&self.key(shown))
        }
        pub fn info(&self, shown: &str) -> Option<Value> {
            self.0.info(&self.key(shown))
        }
        pub fn restart(&self, shown: &str) -> Result<Value, String> {
            self.0.restart(&self.key(shown))
        }
        pub fn stop(&self, shown: &str) -> Result<Value, String> {
            self.0.stop(&self.key(shown))
        }
        pub fn halt_turn(&self, shown: &str) -> Result<Value, String> {
            self.0.halt_turn(&self.key(shown))
        }
        pub fn set_model(&self, shown: &str, model: &str) -> Result<Value, String> {
            self.0.set_model(&self.key(shown), model)
        }
        pub fn set_effort(&self, shown: &str, level: &str) -> Result<Value, String> {
            self.0.set_effort(&self.key(shown), level)
        }
        pub fn remove(&self, shown: &str) -> Result<Value, String> {
            self.0.remove(&self.key(shown))
        }
        pub fn rename(&self, shown: &str, to: &str) -> Result<Value, String> {
            self.0.rename(&self.key(shown), to)
        }
        pub fn new_chat(&self, shown: &str, note: &str) -> Result<Value, String> {
            self.0.new_chat(&self.key(shown), note)
        }
        pub fn adopt(&self, session_id: &str, cwd: &str) -> Result<Value, String> {
            self.0.adopt(session_id, cwd)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 改名還原_倒著做_改回去失敗的每一步都記一筆_不吞掉() {
        let order = Arc::new(Mutex::new(Vec::<&str>::new()));
        let step = |what: &'static str, res: Result<(), String>| -> Undo {
            let o = order.clone();
            (what, Box::new(move || {
                o.lock().unwrap().push(what);
                res
            }))
        };
        let undo = vec![step("對話帳本", Ok(())), step("接手名冊", Err("磁碟滿了".into())), step("記下的模型", Err("檔案被鎖住".into()))];
        let logs = Mutex::new(Vec::<String>::new());
        assert!(!roll_back(undo, &|m| logs.lock().unwrap().push(m), "甲", "乙"), "有一步沒改回去");
        assert_eq!(*order.lock().unwrap(), vec!["記下的模型", "接手名冊", "對話帳本"], "倒著改回去，失敗了也繼續做完");
        let logs = logs.into_inner().unwrap();
        assert_eq!(logs.len(), 2, "{logs:?}");
        assert!(logs[0].contains("還原失敗") && logs[0].contains("記下的模型") && logs[0].contains("檔案被鎖住") && logs[0].contains("甲 → 乙"), "{logs:?}");
        assert!(logs[1].contains("還原失敗") && logs[1].contains("接手名冊") && logs[1].contains("磁碟滿了"), "{logs:?}");
        // 全部改回去：不記
        let logs = Mutex::new(Vec::<String>::new());
        assert!(roll_back(vec![step("對話帳本", Ok(()))], &|m| logs.lock().unwrap().push(m), "甲", "乙"));
        assert!(logs.into_inner().unwrap().is_empty());
    }

    #[test]
    fn _2479_c2_接手名冊只動指到的那筆_固定編號保留_讀不懂不覆寫() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("acp-adopted.json");
        let old = json!({ "name": "舊的", "session_id": "sess-old", "cwd": "C:/old", "extra": 1 });
        let odd = json!({ "note": "讀不出名字的一筆" });
        std::fs::write(&f, json!({ "version": 1, "adopted": [old, odd] }).to_string()).unwrap();
        assert_eq!(read_adopted(&f), vec![("舊的".to_string(), "sess-old".to_string(), "C:/old".to_string(), String::new())], "舊筆沒有編號就是空的");
        let raw = || serde_json::from_str::<Value>(&std::fs::read_to_string(&f).unwrap()).unwrap()["adopted"].clone();
        let row = |n: &str, s: &str, c: &str, k: &str| json!({ "name": n, "session_id": s, "cwd": c, "worker_id": k });
        let key = |k: &str| WorkerKey::new(k).unwrap();
        remember_adopted(&f, row("甲", "sess-a", "C:/a", "k1")).unwrap();
        assert_eq!(raw(), json!([old, odd, row("甲", "sess-a", "C:/a", "k1")]));
        rename_adopted(&f, &key("k1"), "乙").unwrap();
        assert_eq!(raw(), json!([old, odd, row("乙", "sess-a", "C:/a", "k1")]));
        assert!(rename_adopted(&f, &key("k9"), "丁").is_err(), "沒有這一把鍵");
        // 同名而鍵不同是兩位，都留著；同一把鍵才取代
        remember_adopted(&f, row("乙", "sess-b", "C:/b", "k2")).unwrap();
        assert_eq!(raw(), json!([old, odd, row("乙", "sess-a", "C:/a", "k1"), row("乙", "sess-b", "C:/b", "k2")]));
        remember_adopted(&f, row("乙二", "sess-b2", "C:/b2", "k2")).unwrap();
        assert_eq!(raw(), json!([old, odd, row("乙", "sess-a", "C:/a", "k1"), row("乙二", "sess-b2", "C:/b2", "k2")]), "同一把鍵＝新值");
        let gone = || edit_adopted(&f, |arr| {
            drop_rows(arr, &key("k2"));
            Ok(())
        });
        gone().unwrap();
        assert_eq!(raw(), json!([old, odd, row("乙", "sess-a", "C:/a", "k1")]), "只刪指到的那一位");
        // 同名而沒有固定編號鍵的舊筆清掉
        remember_adopted(&f, row("舊的", "sess-n", "C:/n", "k4")).unwrap();
        assert_eq!(raw(), json!([odd, row("乙", "sess-a", "C:/a", "k1"), row("舊的", "sess-n", "C:/n", "k4")]));
        std::fs::write(&f, "{壞").unwrap();
        assert!(remember_adopted(&f, row("丙", "sess-c", "C:/c", "k3")).is_err());
        assert!(rename_adopted(&f, &key("k1"), "丙").is_err());
        assert!(gone().is_err());
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "{壞", "舊內容不能被洗掉");
    }

    #[test]
    fn _2479_c2_整批移除只刪名冊裡欄位齊缺固定編號的筆_按兩次無害() {
        let d = tempfile::tempdir().unwrap();
        let (p, a) = (d.path().join("acp-partners.json"), d.path().join("acp-adopted.json"));
        let partner = |n: &str, k: Option<&str>| {
            let mut v = json!({ "name": n, "profile": "grok", "cwd": "C:/p", "extra": 1 });
            if let Some(k) = k {
                v["worker_id"] = json!(k);
            }
            v
        };
        let adopted = |n: &str, k: Option<&str>| {
            let mut v = json!({ "name": n, "session_id": "sess-1", "cwd": "C:/a" });
            if let Some(k) = k {
                v["worker_id"] = json!(k);
            }
            v
        };
        let odd = json!({ "note": "讀不出欄位的一筆" });
        let half = json!({ "name": "缺欄的" });
        std::fs::write(&p, json!({ "version": 1, "partners": [partner("開的舊", None), partner("開的新", Some("k1")), odd, half, partner("空編號", Some(""))] }).to_string()).unwrap();
        std::fs::write(&a, json!({ "version": 1, "adopted": [adopted("接手舊", None), adopted("接手新", Some("k2")), odd, half] }).to_string()).unwrap();
        let none = d.path().join("agents.json");
        assert_eq!(keyless_list(&none, &p, &a).removable, vec!["開的舊".to_string(), "空編號".to_string(), "接手舊".to_string()], "前提：提示列的就是要刪的這幾筆");
        let rows = |f: &Path, k: &str| serde_json::from_str::<Value>(&std::fs::read_to_string(f).unwrap()).unwrap()[k].clone();
        remove_keyless(&p, &a).unwrap();
        assert_eq!(rows(&p, "partners"), json!([partner("開的新", Some("k1")), odd, half]));
        assert_eq!(rows(&a, "adopted"), json!([adopted("接手新", Some("k2")), odd, half]));
        assert_eq!(keyless_list(&none, &p, &a), KeylessList::default());
        let after = (std::fs::read_to_string(&p).unwrap(), std::fs::read_to_string(&a).unwrap());
        remove_keyless(&p, &a).unwrap();
        assert_eq!((std::fs::read_to_string(&p).unwrap(), std::fs::read_to_string(&a).unwrap()), after, "按兩次無害");
        // 沒有名冊檔：沒有舊筆可刪，也不憑空建檔
        let empty = tempfile::tempdir().unwrap();
        let (p2, a2) = (empty.path().join("acp-partners.json"), empty.path().join("acp-adopted.json"));
        remove_keyless(&p2, &a2).unwrap();
        assert!(!p2.exists() && !a2.exists());
    }

    #[test]
    fn _2479_c2_一份名冊讀不懂不覆寫_另一份照做_修好再按就清掉() {
        let d = tempfile::tempdir().unwrap();
        let (p, a) = (d.path().join("acp-partners.json"), d.path().join("acp-adopted.json"));
        let none = d.path().join("agents.json");
        let good_p = json!({ "version": 1, "partners": [{ "name": "開的舊", "profile": "grok", "cwd": "C:/p" }] }).to_string();
        let good_a = json!({ "version": 1, "adopted": [{ "name": "接手舊", "session_id": "sess-1", "cwd": "C:/a" }] }).to_string();
        for (bad, good, other, other_text, label) in [(&p, &good_p, &a, &good_a, "「開新夥伴」記錄"), (&a, &good_a, &p, &good_p, "接手夥伴記錄")] {
            std::fs::write(bad, "{壞").unwrap();
            std::fs::write(other, other_text).unwrap();
            assert_eq!(keyless_list(&none, &p, &a).removable.len(), 1, "前提：讀得懂的那一份有一筆舊筆");
            let e = remove_keyless(&p, &a).unwrap_err();
            assert!(e.contains(label) && e.contains("讀不懂"), "{e}");
            assert_eq!(std::fs::read_to_string(bad).unwrap(), "{壞", "舊內容不能被洗掉");
            assert!(keyless_list(&none, &p, &a).removable.is_empty(), "另一份照做");
            std::fs::write(bad, good).unwrap();
            remove_keyless(&p, &a).unwrap();
            assert!(keyless_list(&none, &p, &a).removable.is_empty());
        }
    }

    // 還原驗證：把 move_files 改成回 fail 的標籤（例如 `r.map_err(|e| e)`），這支會紅
    #[test]
    fn _2720_改名時記錄寫不進去_內部說法只進記錄_畫面回固定白話句() {
        let d = tempfile::tempdir().unwrap();
        let logs = Arc::new(Mutex::new(Vec::<String>::new()));
        let sink = logs.clone();
        let store = Store::open(d.path().join("sessions.json"), Arc::new(move |m| sink.lock().unwrap().push(m)));
        let (events, _rx) = tokio::sync::mpsc::unbounded_channel();
        let admin = AcpAdminImpl { workers: Default::default(), adopt: Arc::new(|| None), models_file: d.path().join("m.json"), partners_file: d.path().join("p.json"), adopted_file: d.path().join("a.json"), renames_file: d.path().join("r.json"), agents_file: d.path().join("agents.json"), events };
        for (roster, label) in [(Roster::Partners, "名冊寫不進去"), (Roster::Adopted, "接手名冊寫不進去")] {
            logs.lock().unwrap().clear();
            let e = admin.move_files(&store, roster, &WorkerKey::new("k1").unwrap(), "甲", "乙").unwrap_err();
            assert_eq!(e, RENAME_FAILED);
            assert!(logs.lock().unwrap().iter().any(|l| l.contains(label)), "細節記在 log：{:?}", logs.lock().unwrap());
        }
    }

    #[test]
    fn 改名的說明都在_20_字內() {
        for m in [BAD_NAME, RENAME_FAILED, RENAME_HALF] {
            assert!(m.chars().count() <= 20, "{m}");
        }
    }

    #[test]
    fn _2702_移除做到一半的畫面句_白話_不超過_80_字_說已停掉() {
        for m in [REMOVE_HALF_PARTNERS, REMOVE_HALF_ADOPTED, REMOVE_HALF_MODEL] {
            assert!(m.chars().count() <= 80, "超過 80 字會被前端換成「送出失敗」：{m}");
            assert!(m.starts_with("這位已經停掉了") && m.contains("沒清乾淨"), "{m}");
            assert!(!m.replace("ASN", "").chars().any(|c| c.is_ascii_alphabetic() || c == '{' || c == '/' || c == '\\'), "不含英文原文與路徑：{m}");
        }
    }
}
