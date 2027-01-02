use super::acp_login::{last_told, Told};
use std::sync::Mutex;
use std::time::Instant;

pub fn muse_login_told() -> &'static str {
    static TOLD: Mutex<Told> = Mutex::new(Told { asked: None, state: "", same: 0 });
    last_told(&TOLD, Instant::now(), || super::status::login_for("muse", false).0, &|job| {
        std::thread::spawn(job);
    })
}
