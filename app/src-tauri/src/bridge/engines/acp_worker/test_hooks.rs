use std::collections::HashMap;
use std::sync::Mutex;
static FAIL_SPAWN_IN: Mutex<Option<HashMap<String, u32>>> = Mutex::new(None);
static NET_WAIT: Mutex<Option<HashMap<String, u64>>> = Mutex::new(None);
/// 讓某個工作者網路重試前等久一點（全域那個值會被別的測試改掉，等待期間要做事的測試不能靠它）
pub fn net_wait_for(name: &str, ms: u64) {
    NET_WAIT.lock().unwrap().get_or_insert_with(HashMap::new).insert(name.to_string(), ms);
}
pub fn net_wait_override(name: &str) -> Option<u64> {
    NET_WAIT.lock().unwrap().as_ref().and_then(|m| m.get(name).copied())
}
pub fn fail_spawn_in(name: &str, n: u32) {
    FAIL_SPAWN_IN.lock().unwrap().get_or_insert_with(HashMap::new).insert(name.to_string(), n);
}
pub fn should_fail_spawn(name: &str) -> bool {
    let mut g = FAIL_SPAWN_IN.lock().unwrap();
    let Some(m) = g.as_mut() else { return false };
    let Some(v) = m.get_mut(name) else { return false };
    if *v == 0 {
        return false;
    }
    *v -= 1;
    *v == 0
}
