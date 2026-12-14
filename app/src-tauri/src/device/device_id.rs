//! 設備金鑰與認得的電腦（#597 別台看畫面，0.2.8 改版：不再手動配對）。之後的電腦互按、別台打字也用這一份。
//!
//! - 每台一把 Ed25519，私鑰經 DPAPI（Windows）或系統金鑰庫（Linux）保護、存在機器資料夾，只在 Rust。
//!   看的那台（D）和被看的那台（T）都用它簽握手；發起時不再確認本人（11-08 拿掉 Windows Hello）。
//! - **認得的電腦（TOFU，像 SSH 的 known_hosts）：** 兩台第一次連線時各自記住對方的設備公鑰，之後公鑰不同就拒絕並通知本人。
//!   後台只轉交公鑰，**信任只看本機記的**；本人可以在設定頁「重新認這台」重來。
//! - 誰能看誰：兩台都要是同一個本人的（後台擋），T 本機要開「允許其他設備替這台開新視窗」，而且這台的金鑰有保護（無視窗橋改走檔案權限檢查，見 headless_view::headless_view_gate）。
//!
//! 同一個 Windows 使用者的程式仍然讀得到這些檔案，這點 DPAPI 擋不住，見私有設計。
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use base64::Engine;
use ring::rand::SystemRandom;
use ring::signature::{Ed25519KeyPair, KeyPair, UnparsedPublicKey, ED25519};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use crate::private_fs::{write_private, write_private_new};
use std::path::{Path, PathBuf};

pub(crate) const KEY_FILE: &str = "device_key.bin";
const KNOWN_FILE: &str = "device_known.json";
pub const SCOPE_VIEW: &str = "view";
/// 別台打字（0.2.10）：和看畫面分開簽、分開開
pub const SCOPE_INPUT: &str = "input";
/// 這台目前不能讓別台看畫面（設定沒開，或金鑰只靠檔案權限保護）
pub const NOT_VIEWABLE_HERE: &str = "這台目前不能讓別台看畫面";
pub const KEY_CHANGED: &str = "這台電腦的設備金鑰變了，已拒絕連線。如果是你重裝了那台，請到「設定 → 設備」那台的「詳情」按「重新認這台」再連一次";

/// 有畫面的電腦與手機：Windows（DPAPI）或設備私鑰已由系統金鑰庫保護才可被看；無視窗版走 headless_view::headless_view_gate
pub fn can_be_viewed_here(dir: &Path) -> bool {
    !cfg!(target_os = "android") && (cfg!(windows) || crate::keystore::device_key_sealed(dir))
}

/// 上傳公鑰的內文：公鑰＋這台是手機還是電腦（後台用來分辨）
pub fn publish_body(sign_pub: &str, platform: &str) -> serde_json::Value {
    serde_json::json!({ "sign_pub": sign_pub, "platform": platform })
}

/// 上報公鑰時一起帶的平台（android／desktop）
pub fn platform() -> &'static str {
    if cfg!(target_os = "android") {
        "android"
    } else {
        "desktop"
    }
}

pub struct DeviceKey {
    pair: Ed25519KeyPair,
}

impl DeviceKey {
    fn from_pkcs8(bytes: &[u8]) -> Result<Self, String> {
        Ed25519KeyPair::from_pkcs8(bytes).map(|pair| DeviceKey { pair }).map_err(|_| "設備金鑰壞了".to_string())
    }

    pub fn public_b64(&self) -> String {
        B64.encode(self.pair.public_key().as_ref())
    }

    pub fn sign_b64(&self, msg: &[u8]) -> String {
        B64.encode(self.pair.sign(msg).as_ref())
    }
}

/// 讀這台的設備金鑰；沒有才新建。**讀到了卻解不開時回錯誤，不蓋掉：** 蓋掉等於換一個身分。
/// 唯一例外：保護層明說包裝金鑰確定不在了（手機金鑰庫被重置）——檔案永遠解不開，重產一把新的（公鑰會換，別台會拒絕並通知本人）
pub fn load_or_create(dir: &Path, prot: &dyn crate::auth::Protector) -> Result<DeviceKey, String> {
    let path = dir.join(KEY_FILE);
    match std::fs::read_to_string(&path) {
        Ok(text) => {
            let sealed = B64.decode(text.trim()).map_err(|_| "設備金鑰壞了".to_string())?;
            let plain = match prot.unprotect(&sealed) {
                Ok(p) => zeroize::Zeroizing::new(p),
                Err(e) if prot.key_lost(&e) => {
                    elog!("設備金鑰的包裝金鑰不見了，重產新的設備金鑰：{e}");
                    return create_new(&path, prot, true);
                }
                Err(e) => return Err(e),
            };
            let key = DeviceKey::from_pkcs8(&plain)?;
            // 舊的明文檔、這次有系統金鑰庫：順手升級成包過的，舊檔先覆寫再換掉（失敗就維持原樣）
            if prot.seals() && !prot.wrapped(&sealed) {
                if let Err(e) = prot.protect(&plain).and_then(|s| replace_scrubbed(&path, B64.encode(s).as_bytes()).map_err(|e| e.to_string())) {
                    elog!("設備金鑰升級失敗（照舊可用）：{e}");
                }
            }
            Ok(key)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => create_new(&path, prot, false),
        Err(e) => Err(format!("讀設備金鑰失敗：{e}")),
    }
}

/// 產一把新的設備金鑰並存檔；`scrub` 為真時原本的檔案先覆寫
fn create_new(path: &Path, prot: &dyn crate::auth::Protector, scrub: bool) -> Result<DeviceKey, String> {
    let doc = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).map_err(|_| "產生設備金鑰失敗".to_string())?;
    let sealed = prot.protect(doc.as_ref())?;
    let text = B64.encode(sealed);
    if scrub {
        replace_scrubbed(path, text.as_bytes()).map_err(|e| format!("存設備金鑰失敗：{e}"))?;
    } else if !write_private_new(path, text.as_bytes()).map_err(|e| format!("存設備金鑰失敗：{e}"))? {
        return load_or_create(path.parent().unwrap_or(Path::new("")), prot);
    }
    DeviceKey::from_pkcs8(doc.as_ref())
}

/// 換掉金鑰檔：新內容先寫成暫存檔，握住舊檔、換名，再透過握把把舊內容蓋成零（盡力而為）。
/// 順序不能反：任何一步被中斷，金鑰檔不是完整的舊內容就是完整的新內容，不會留下一檔零
fn replace_scrubbed(path: &Path, text: &[u8]) -> std::io::Result<()> {
    let Ok(old) = std::fs::metadata(path) else { return write_private(path, text) };
    let len = old.len() as usize;
    let tmp = PathBuf::from(format!("{}.{}.new", path.display(), std::process::id()));
    write_private(&tmp, text)?;
    let held = std::fs::OpenOptions::new().write(true).open(path);
    if let Err(e) = std::fs::rename(&tmp, path) {
        // Windows：開著的檔不能被換名蓋掉。放掉握把再換一次，這時就不蓋零了
        drop(held);
        if let Err(e2) = std::fs::rename(&tmp, path) {
            let _ = std::fs::remove_file(&tmp);
            return Err(e2);
        }
        elog!("舊金鑰檔沒有蓋零（換名時檔案被占用）：{e}");
        return Ok(());
    }
    if let Ok(mut f) = held {
        use std::io::Write;
        if let Err(e) = f.write_all(&vec![0u8; len]).and_then(|_| f.sync_all()) {
            elog!("舊金鑰檔蓋零失敗（已換成新的）：{e}");
        }
    }
    Ok(())
}

/// 這個系統用哪種方式保護金鑰（和登入憑證相同）
pub fn protector(dir: &Path) -> Box<dyn crate::auth::Protector> {
    #[cfg(windows)]
    {
        let _ = dir;
        Box::new(crate::auth::Dpapi)
    }
    #[cfg(not(windows))]
    {
        // Linux：有系統金鑰庫（或用過）就用它包；完全沒有才只靠檔案權限（0.2.9）
        #[cfg(target_os = "linux")]
        if let Some(w) = crate::keystore::wrap_for(dir, crate::keystore::Purpose::DeviceKey, KEY_FILE) {
            return Box::new(w);
        }
        #[cfg(target_os = "android")]
        {
            let _ = dir;
            crate::android_keywrap::android_protector()
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = dir;
            Box::new(crate::auth::PlainFile)
        }
    }
}

pub fn verify(pub_b64: &str, msg: &[u8], sig_b64: &str) -> bool {
    let (Ok(public), Ok(sig)) = (B64.decode(pub_b64), B64.decode(sig_b64)) else { return false };
    UnparsedPublicKey::new(&ED25519, public).verify(msg, &sig).is_ok()
}

/// 設備公鑰的格式：合法的 base64（和 `public_b64` 同一種編法）、解碼後剛好 32 位元組
pub fn valid_sign_pub(sign_pub: &str) -> bool {
    B64.decode(sign_pub).is_ok_and(|b| b.len() == 32)
}

/// 指紋：公鑰的 SHA-256 前 8 位元組，16 個小寫十六進位字元（設定頁顯示、通知信裡帶，給本人比對）
pub fn fingerprint(sign_pub: &str) -> String {
    crate::hex_lower::hex_of(&Sha256::digest(format!("asn-device-fp-v1\n{sign_pub}").as_bytes())[..8])
}

/// 認得的一台電腦
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KnownPeer {
    pub node: String,
    pub name: String,
    pub sign_pub: String,
    /// 第一次記住的時間（毫秒）
    pub first_seen_ms: u64,
    /// 允許這支手機替這台登入別家 CLI（#933）。**只有這台的設定頁能改**（守門測試）；不送後台、不同步。
    /// 舊檔沒有這欄、第一次記住、忘記後重新記住，一律是不允許：記住了公鑰不等於允許登入
    #[serde(default)]
    pub login_ok: bool,
    /// 本人在手機上對照過這台電腦的指紋、按了「記住這台」的時間（毫秒）。沒有＝還沒確認；舊檔沒有這欄＝還沒確認。
    /// 只記在這支手機，不送後台、不同步；只對記住的那把公鑰有效（公鑰換了會被擋，要忘記才能重來）
    #[serde(default)]
    pub confirmed_at: Option<u64>,
    /// 手機確認指紋用的四個選項與正確的是第幾個：每台電腦（這把公鑰）只出一次、之後每次都是同一組同一個順序；
    /// 忘記再重新記住才會重出。**不進任何給畫面的資料**（守門測試）；舊檔沒有這欄＝第一次出題時才產生
    #[serde(default)]
    pub pick: Option<PickSet>,
    /// 四選一累計答錯幾次（2 次就擋住，只有忘記才清掉；確認成功歸零）。**只有答題、確認、忘記三條路能改**（守門測試）
    #[serde(default)]
    pub pick_wrong: u8,
    /// 第一次答錯、鎖住那一刻的牆上時間（毫秒）。時鐘被往回撥時，比這個還早也算還在鎖
    #[serde(default)]
    pub pick_lock_set_ms: Option<u64>,
    /// 鎖到什麼時候（毫秒）
    #[serde(default)]
    pub pick_lock_until_ms: Option<u64>,
    /// 0.2.17 以前：名字是本人在這台本機取的小名。0.2.18 起（#1388）設備只有一個名字、存在後台，本機不再取小名，
    /// 這欄不再設、也不再讀；留著只為了讀舊檔、照原樣寫回（降版不壞）。**沒有程式會寫它**（守門測試）
    #[serde(default)]
    pub named_by_owner: bool,
    /// 這台用了和記住的不一樣的公鑰來連、被拒絕時，記下那把公鑰的指紋（#1860 C，不存原始公鑰）：只讓畫面標「已擋下」並出現「重新認這台」。
    /// 這欄不參與任何比對（`check`／`remember` 仍照 `sign_pub` 拒絕）；只有 `mark_blocked` 會設（寫入前驗證格式）；
    /// 同一把原本的公鑰再連上（`remember` 的 Same）或忘記（整筆刪掉）就清掉。舊檔沒有這欄＝沒被擋
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocked_fp: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paired_at: Option<u64>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub signed: bool,
}

pub const OWNER_NAME_MAX: usize = 40;

pub fn unnamed_clue(node: &str, phone: bool) -> String {
    let kind = if phone { "手機" } else { "電腦" };
    let alnum: Vec<char> = node.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    let tail: String = alnum[alnum.len().saturating_sub(4)..].iter().collect::<String>().to_uppercase();
    if tail.is_empty() { kind.to_string() } else { format!("{kind}（{tail}）") }
}

/// 確認框用的名字：後台的設備名（#1388：每台只有一個名字，本人可以從任一台改，最近一次連線時記下來的）。
/// 名字是後台給的、不可信，所以框上一律緊接指紋；看起來像指紋或含「指紋」的名字當成沒有名字（見 display_name）
pub fn owner_given_name(peer: &KnownPeer) -> &str {
    if display_name_ok(&peer.name) {
        &peer.name
    } else {
        ""
    }
}

/// 名字可以顯示嗎（#1388）：後台改名有擋，但舊版 set_name 沒擋、後台也可能被改，所以顯示前再擋一次：
/// 含「指紋」、連續 8 個十六進位字且其中有數字、「4 碼 空白 4 碼」且其中有數字（和後台 relay.device_name_ok 同一套）。
/// 不能顯示的名字，畫面當成「未命名」，後面接完整指紋
pub fn display_name_ok(name: &str) -> bool {
    if name.contains("指紋") {
        return false;
    }
    let c: Vec<char> = name.chars().collect();
    let hex = |x: char| x.is_ascii_hexdigit();
    let sp = |x: char| x.is_whitespace();
    for i in 0..c.len() {
        if i + 8 <= c.len() && c[i..i + 8].iter().all(|&x| hex(x)) && c[i..i + 8].iter().any(|x| x.is_ascii_digit()) {
            return false;
        }
        if i + 9 <= c.len() && c[i..i + 4].iter().all(|&x| hex(x)) && sp(c[i + 4]) && c[i + 5..i + 9].iter().all(|&x| hex(x)) && c[i..i + 9].iter().any(|x| x.is_ascii_digit()) {
            return false;
        }
    }
    true
}

pub fn clean_owner_name(s: &str) -> String {
    let bad = |c: char| {
        c.is_control()
            || matches!(
                c,
                '\u{200b}'..='\u{200f}' | '\u{2028}' | '\u{2029}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}'
                    | '\u{061c}' | '\u{00ad}' | '\u{034f}' | '\u{115f}' | '\u{1160}' | '\u{3164}' | '\u{ffa0}' | '\u{180e}'
                    | '\u{2060}'..='\u{2064}' | '\u{206a}'..='\u{206f}' | '\u{fe00}'..='\u{fe0f}' | '\u{e0000}'..='\u{e007f}'
                    | '\u{2800}' | '\u{fff9}'..='\u{fffb}'
            )
    };
    s.chars().map(|c| if bad(c) { ' ' } else { c }).collect::<String>().trim().chars().take(OWNER_NAME_MAX).collect::<String>().trim().to_string()
}

/// 答錯一次之後鎖多久（毫秒）：10 分鐘
pub const PICK_LOCK_MS: u64 = 10 * 60 * 1000;
/// 答錯幾次就擋住
pub const PICK_WRONG_LIMIT: u8 = 2;

/// 四選一的固定選項
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PickSet {
    /// 四組分組指紋（含一組正確的）
    pub options: Vec<String>,
    /// 正確的是第幾個（從 0 起）
    pub answer: usize,
}

/// 現在能不能對這台出四選一
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PickGate {
    Open,
    /// 鎖住中，還要等幾分鐘（進位到整分鐘）
    Locked { minutes: u64 },
    /// 答錯兩次或回答「都不一樣」：要忘記那台才能重來
    Blocked,
}

impl KnownPeer {
    /// 時鐘被往回撥（現在比鎖住那刻還早）也算還在鎖
    #[allow(dead_code)]
    fn pick_gate(&self, now_ms: u64) -> PickGate {
        if self.pick_wrong >= PICK_WRONG_LIMIT {
            return PickGate::Blocked;
        }
        // 鎖到期前都算鎖住；時鐘倒退到上鎖之前，也一定早於到期時間（到期＝上鎖＋10 分鐘），所以照樣鎖住
        if !self.pick_lock_until_ms.is_some_and(|u| now_ms < u) {
            return PickGate::Open;
        }
        let left = self.pick_lock_until_ms.unwrap_or(now_ms).saturating_sub(now_ms);
        PickGate::Locked { minutes: left.div_ceil(60_000).max(1) }
    }

    /// 選項是這把公鑰的、四個、答案位置對的才算有效（檔案被改壞就重出）
    #[allow(dead_code)]
    fn pick_valid(&self) -> bool {
        let want = fp_grouped(&self.sign_pub);
        self.pick.as_ref().is_some_and(|s| s.options.len() == 4 && s.options.get(s.answer) == Some(&want))
    }
}

/// 手機上要不要讓這台電腦接受打字：只有本人確認過指紋的才行（沒記住、沒確認都不行）
pub fn phone_input_allowed(peer: Option<&KnownPeer>) -> bool {
    peer.is_some_and(|p| p.confirmed_at.is_some())
}

/// 指紋前 8 個字元（畫面上顯示、給本人比對的那一段）
pub fn fp8(sign_pub: &str) -> String {
    fingerprint(sign_pub).chars().take(8).collect()
}

/// 給人核對用的完整指紋：16 個字元，每 4 個一組用空格隔開（例如「a93c c519 1f2e 3b4d」）。前 8 碼只拿來辨認，核對一律用這個
pub fn fp_grouped(sign_pub: &str) -> String {
    let fp: Vec<char> = fingerprint(sign_pub).chars().collect();
    fp.chunks(4).map(|c| c.iter().collect::<String>()).collect::<Vec<_>>().join(" ")
}

pub fn phone_known_view(k: &KnownPeers) -> serde_json::Value {
    let mut view = serde_json::json!({ "peers": k.peers.iter().map(|p| {
        let mut v = serde_json::json!({ "node": p.node, "name": p.name, "confirmed": p.confirmed_at.is_some(), "first_seen_ms": p.first_seen_ms });
        if p.signed {
            v["signed"] = serde_json::json!(true);
        } else if p.confirmed_at.is_some() {
            v["fp"] = serde_json::json!(fingerprint(&p.sign_pub));
        }
        if p.blocked_fp.is_some() || p.pick_wrong >= PICK_WRONG_LIMIT {
            v["blocked"] = serde_json::json!(true);
        }
        v
    }).collect::<Vec<_>>() });
    if !k.no_auto.is_empty() {
        view["forgotten"] = serde_json::json!(k.no_auto);
    }
    view
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tofu {
    New,
    Same,
    Changed,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct KnownPeers {
    #[serde(default)]
    pub peers: Vec<KnownPeer>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub no_auto: Vec<String>,
}

impl KnownPeers {
    /// 讀不到檔案就是一台都不認得；**檔案壞了回錯誤，不當成空的：** 當成空的就等於全部重新信任
    pub fn load(dir: &Path) -> Result<Self, String> {
        crate::json_state::load_or_default(&dir.join(KNOWN_FILE), "記住的設備紀錄壞了", "讀記住的設備失敗")
    }

    pub fn save(&self, dir: &Path) -> Result<(), String> {
        let text = serde_json::to_string_pretty(self).map_err(|e| e.to_string())?;
        write_private(&dir.join(KNOWN_FILE), text.as_bytes()).map_err(|e| format!("存記住的設備失敗：{e}"))
    }

    pub fn peer(&self, node: &str) -> Option<&KnownPeer> {
        self.peers.iter().find(|p| p.node == node)
    }

    pub fn check(&self, node: &str, sign_pub: &str) -> Tofu {
        match self.peer(node) {
            None => Tofu::New,
            Some(p) if p.sign_pub == sign_pub => Tofu::Same,
            Some(_) => Tofu::Changed,
        }
    }

    /// 這台用另一把公鑰來連、已被拒絕：記下那把公鑰的指紋，畫面才知道要標「已擋下」。回有沒有改到。
    /// 寫入前驗證格式（合法的 base64、解碼後剛好 32 位元組），不合格不記；只在「有記住這台、而且公鑰真的和記住的不同」時才記；
    /// 不動 `sign_pub`、不動任何確認與答題紀錄，也不放行任何連線
    pub fn mark_blocked(&mut self, node: &str, new_pub: &str) -> bool {
        if !valid_sign_pub(new_pub) {
            return false;
        }
        let fp = fingerprint(new_pub);
        match self.peers.iter_mut().find(|p| p.node == node) {
            Some(p) if p.sign_pub != new_pub && p.blocked_fp.as_deref() != Some(fp.as_str()) => {
                p.blocked_fp = Some(fp);
                true
            }
            _ => false,
        }
    }

    /// 後台改名成功後，把本機記下的名字換成新的（#1388；不動公鑰、確認、四選一的紀錄），框與紅條立刻一致、不用等下次連線。名字先整理過。**只有 rename_peer 的兩個命令能叫**（守門測試）。回有沒有這台
    pub fn rename_peer(&mut self, node: &str, name: &str) -> bool {
        self.edit_peer(node, |p| p.name = clean_owner_name(name))
    }

    /// 找到這台就交給 `f` 改，回有沒有這台（沒有就什麼都不做）
    fn edit_peer(&mut self, node: &str, f: impl FnOnce(&mut KnownPeer)) -> bool {
        match self.peers.iter_mut().find(|p| p.node == node) {
            Some(p) => {
                f(p);
                true
            }
            None => false,
        }
    }

    /// 記住一台。已經記過同一把就只更新名字（後台的設備名，#1388：本人在任一台改名後，下次連線就跟著換）；記過不同的一把是錯誤（要本人先忘記）
    pub fn remember(&mut self, node: &str, name: &str, sign_pub: &str, now_ms: u64) -> Result<(), String> {
        match self.check(node, sign_pub) {
            Tofu::Changed => Err(KEY_CHANGED.to_string()),
            Tofu::Same => {
                if let Some(p) = self.peers.iter_mut().find(|p| p.node == node) {
                    p.name = name.to_string();
                    p.blocked_fp = None;   // 原本那把又連上了：不再是被擋下的狀態
                }
                Ok(())
            }
            Tofu::New => {
                self.peers.push(KnownPeer { node: node.to_string(), name: name.to_string(), sign_pub: sign_pub.to_string(), first_seen_ms: now_ms, login_ok: false, confirmed_at: None, pick: None, pick_wrong: 0, pick_lock_set_ms: None, pick_lock_until_ms: None, named_by_owner: false, blocked_fp: None, paired_at: None, signed: false });
                Ok(())
            }
        }
    }

    /// 允不允許這支手機替這台登入（本機設定頁才能改）。回有沒有改到。
    /// 打開時要帶確認框上給本人看的那把公鑰：框開著時這台被忘記、又用別把金鑰重新記住，就不改
    pub fn set_login_ok(&mut self, node: &str, on: bool, shown_pub: Option<&str>) -> bool {
        match self.peers.iter_mut().find(|p| p.node == node) {
            Some(p) if on && shown_pub != Some(p.sign_pub.as_str()) => false,
            Some(p) => {
                p.login_ok = on;
                true
            }
            None => false,
        }
    }

    /// 本人在手機上對照過指紋、按了「記住這台」：只有這台記住的公鑰算出來的指紋（16 個字元）完全一樣才記。回有沒有記到
    /// 還鎖著或已經擋住的不記（答錯之後不能靠之前選對留著的題目繞過去）；記成功就把答錯次數與鎖清掉
    pub fn confirm(&mut self, node: &str, fp16: &str, now_ms: u64) -> bool {
        match self.peers.iter_mut().find(|p| p.node == node) {
            Some(p) if fingerprint(&p.sign_pub) == fp16 && p.pick_gate(now_ms) == PickGate::Open => {
                p.confirmed_at = Some(now_ms);
                p.pick_wrong = 0;
                p.pick_lock_set_ms = None;
                p.pick_lock_until_ms = None;
                true
            }
            _ => false,
        }
    }

    /// 現在能不能對這台出四選一；沒記住這台回 None
    #[allow(dead_code)]
    pub fn pick_gate(&self, node: &str, now_ms: u64) -> Option<PickGate> {
        self.peer(node).map(|p| p.pick_gate(now_ms))
    }

    /// 這台的固定選項：沒有（或壞了）就用 make 產生一次存進紀錄。回（選項、是不是剛產生的＝呼叫端要存檔）；沒記住這台回 None
    #[allow(dead_code)]
    pub fn ensure_pick(&mut self, node: &str, make: impl FnOnce(&str) -> Result<(Vec<String>, usize), String>) -> Result<Option<(PickSet, bool)>, String> {
        let Some(p) = self.peers.iter_mut().find(|p| p.node == node) else { return Ok(None) };
        if p.pick_valid() {
            return Ok(p.pick.clone().map(|s| (s, false)));
        }
        let (options, answer) = make(&fingerprint(&p.sign_pub))?;
        let set = PickSet { options, answer };
        p.pick = Some(set.clone());
        Ok(Some((set, true)))
    }

    /// 答錯一次：第一次鎖 10 分鐘、第二次擋住。**只有 android_known_answer 能叫**（守門測試）。回有沒有這台
    #[allow(dead_code)]
    pub fn pick_record_wrong(&mut self, node: &str, now_ms: u64) -> bool {
        self.edit_peer(node, |p| {
            p.pick_wrong = p.pick_wrong.saturating_add(1).min(PICK_WRONG_LIMIT);
            if p.pick_wrong < PICK_WRONG_LIMIT {
                p.pick_lock_set_ms = Some(now_ms);
                p.pick_lock_until_ms = Some(now_ms.saturating_add(PICK_LOCK_MS));
            }
        })
    }

    /// 回答「都不一樣」：直接擋住。**只有 android_known_answer 能叫**（守門測試）。回有沒有這台
    #[allow(dead_code)]
    pub fn pick_block(&mut self, node: &str) -> bool {
        self.edit_peer(node, |p| p.pick_wrong = PICK_WRONG_LIMIT)
    }

    /// 這支手機能不能替這台登入：只有認得、而且本人在這台勾過才可以
    pub fn login_ok(&self, node: &str) -> bool {
        self.peer(node).is_some_and(|p| p.login_ok)
    }

    pub fn pair_phone(&mut self, node: &str, label: &str, sign_pub: &str, now_ms: u64) -> Result<(), String> {
        if self.check(node, sign_pub) == Tofu::Changed {
            self.forget(node);
        }
        self.remember(node, label, sign_pub, now_ms)?;
        self.edit_peer(node, |p| p.paired_at = Some(now_ms));
        Ok(())
    }

    pub fn paired(&self, node: &str) -> bool {
        self.peer(node).is_some_and(|p| p.paired_at.is_some())
    }

    pub fn set_node_paired(&mut self, node: &str, on: bool, now_ms: u64) -> bool {
        self.edit_peer(node, |p| p.paired_at = on.then_some(now_ms))
    }

    /// 忘記一台（本機設定頁才能做）。回有沒有這台
    pub fn forget(&mut self, node: &str) -> bool {
        let before = self.peers.len();
        self.peers.retain(|p| p.node != node);
        before != self.peers.len()
    }
}

pub mod live {
    //! 讀寫本機檔案都在這把鎖裡，不跨 await
    use super::*;
    use crate::relay::Relay;
    use serde_json::{json, Value};
    use std::sync::Mutex;

    static LOCK: Mutex<()> = Mutex::new(());

    /// 出題前的準備結果（只在 Rust 內部傳，不序列化給畫面）
    #[allow(dead_code)]
    pub struct PickPrep {
        pub gate: PickGate,
        pub sign_pub: String,
        pub answer: usize,
        pub options: Vec<String>,
    }

    /// async 裡用這個：取金鑰可能要問系統金鑰庫（最多等幾秒），不佔用 async 的執行緒
    pub async fn key_async(dir: &Path) -> Result<DeviceKey, String> {
        let d = dir.to_path_buf();
        tokio::task::spawn_blocking(move || key(&d)).await.map_err(|e| e.to_string())?
    }

    pub fn key(dir: &Path) -> Result<DeviceKey, String> {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        load_or_create(dir, protector(dir).as_ref())
    }

    pub fn known(dir: &Path) -> Result<KnownPeers, String> {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        KnownPeers::load(dir)
    }

    /// 上鎖→載入→改→存，一次做完。`f` 回（結果、要不要存檔）；載入失敗直接回錯，不呼叫 `f`、不存檔
    fn with_known<R>(dir: &Path, f: impl FnOnce(&mut KnownPeers) -> (R, bool)) -> Result<R, String> {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut k = KnownPeers::load(dir)?;
        let (out, save) = f(&mut k);
        if save {
            k.save(dir)?;
        }
        Ok(out)
    }

    /// `with_known` 的常見形：`f` 回「有沒有改到」，改到才存檔，並把這個布林當結果回
    fn with_known_if(dir: &Path, f: impl FnOnce(&mut KnownPeers) -> bool) -> Result<bool, String> {
        with_known(dir, |k| {
            let changed = f(k);
            (changed, changed)
        })
    }

    /// 收到對方的公鑰：比對；第一次就記住。回比對結果（Changed 什麼都不寫）
    pub fn see(dir: &Path, node: &str, name: &str, sign_pub: &str, now_ms: u64) -> Result<Tofu, String> {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut k = KnownPeers::load(dir)?;
        let t = k.check(node, sign_pub);
        if t != Tofu::Changed {
            k.remember(node, name, sign_pub, now_ms)?;
            k.save(dir)?;
        }
        Ok(t)
    }

    pub fn forget(dir: &Path, node: &str) -> Result<bool, String> {
        with_known(dir, |k| (k.forget_by_owner(node), true))
    }

    pub fn allow_again(dir: &Path, node: &str) -> Result<bool, String> {
        with_known_if(dir, |k| k.allow_again(node))
    }

    pub fn trust_signed(dir: &Path, node: &str, label: &str, sign_pub: &str, now_ms: u64) -> Result<Accept, String> {
        let out = with_known(dir, |k| {
            let out = k.accept_signed(node, &clean_owner_name(label), sign_pub, now_ms);
            (out, out != Accept::Declined)
        })?;
        if out == Accept::Replaced {
            elog!("{}", super::signed_peer::replaced_line(node, sign_pub));
            #[cfg(any(target_os = "android", feature = "gui", test))]
            crate::known_pick::drop_node(node);
            #[cfg(any(target_os = "android", test))]
            crate::consent::drop_node(node);
        }
        Ok(out)
    }

    pub fn rename_peer(dir: &Path, node: &str, name: &str) -> Result<bool, String> {
        with_known_if(dir, |k| k.rename_peer(node, name))
    }

    /// 這台在本機記的名字（可能是空的）；沒記住這台回 None
    pub fn local_name(dir: &Path, node: &str) -> Result<Option<String>, String> {
        Ok(known(dir)?.peer(node).map(|p| p.name.clone()))
    }

    /// 本人在手機上按了「記住這台」：**只有手機的 android_known_confirm 能叫**（守門測試）
    pub fn confirm(dir: &Path, node: &str, fp16: &str, now_ms: u64) -> Result<bool, String> {
        with_known_if(dir, |k| k.confirm(node, fp16, now_ms))
    }

    /// 出題前的準備（手機）：現在能不能出；能的話回這台固定的四個選項與答案位置（沒有就用 make 產生一次、存檔）。
    /// 全程在同一把鎖裡。沒記住這台回 None。**答案只給呼叫的 Rust 命令，不進任何畫面資料**
    #[allow(dead_code)]
    pub fn pick_prepare(dir: &Path, node: &str, now_ms: u64, make: impl FnOnce(&str) -> Result<(Vec<String>, usize), String>) -> Result<Option<PickPrep>, String> {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut k = KnownPeers::load(dir)?;
        let Some(gate) = k.pick_gate(node, now_ms) else { return Ok(None) };
        let sign_pub = k.peer(node).map(|p| p.sign_pub.clone()).unwrap_or_default();
        if gate != PickGate::Open {
            return Ok(Some(PickPrep { gate, sign_pub, answer: 0, options: Vec::new() }));
        }
        let Some((set, created)) = k.ensure_pick(node, make)? else { return Ok(None) };
        if created {
            k.save(dir)?;
        }
        Ok(Some(PickPrep { gate, sign_pub, answer: set.answer, options: set.options }))
    }

    /// 現在能不能回答這台的題目；沒記住這台回 None
    #[allow(dead_code)]
    pub fn pick_gate(dir: &Path, node: &str, now_ms: u64) -> Result<Option<PickGate>, String> {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        Ok(KnownPeers::load(dir)?.pick_gate(node, now_ms))
    }

    /// 答錯一次（鎖 10 分鐘或擋住）：**只有 android_known_answer 能叫**（守門測試）
    #[allow(dead_code)]
    pub fn pick_record_wrong(dir: &Path, node: &str, now_ms: u64) -> Result<bool, String> {
        with_known_if(dir, |k| k.pick_record_wrong(node, now_ms))
    }

    /// 回答「都不一樣」：直接擋住。**只有 android_known_answer 能叫**（守門測試）
    #[allow(dead_code)]
    pub fn pick_block(dir: &Path, node: &str) -> Result<bool, String> {
        with_known_if(dir, |k| k.pick_block(node))
    }

    /// 手機設定頁的列表（不含完整公鑰）
    pub fn phone_view(dir: &Path) -> Result<Value, String> {
        Ok(phone_known_view(&known(dir)?))
    }

    /// 允不允許這支手機替這台登入：**只有本機設定頁的命令能叫**（守門測試）
    pub fn set_login_ok(dir: &Path, node: &str, on: bool, shown_pub: Option<&str>) -> Result<bool, String> {
        with_known_if(dir, |k| k.set_login_ok(node, on, shown_pub))
    }

    pub fn view(dir: &Path) -> Result<Value, String> {
        let k = known(dir)?;
        let mut view = json!({ "peers": k.peers.iter().map(|p| {
            let mut v = json!({ "node": p.node, "name": p.name, "first_seen_ms": p.first_seen_ms, "login_ok": p.login_ok });
            if p.signed {
                v["signed"] = json!(true);
            } else {
                v["fingerprint"] = json!(fingerprint(&p.sign_pub));
            }
            if p.blocked_fp.is_some() {
                v["blocked"] = json!(true);
            }
            v
        }).collect::<Vec<_>>() });
        if !k.no_auto.is_empty() {
            view["forgotten"] = json!(k.no_auto);
        }
        Ok(view)
    }

    pub fn mark_blocked(dir: &Path, node: &str, new_pub: &str) -> Result<bool, String> {
        if !valid_sign_pub(new_pub) {
            elog!("[ASN] 公鑰格式不對，沒有記下已擋下的標記");
            return Ok(false);
        }
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut k = KnownPeers::load(dir)?;
        let changed = k.mark_blocked(node, new_pub);
        if changed {
            k.save(dir)?;
        }
        Ok(changed)
    }

    pub async fn publish(relay: &Relay, dir: &Path) -> Result<(), String> {
        publish_reply(relay, dir, std::sync::Arc::new(key)).await.map(|_| ())
    }

    pub type KeyLoader = std::sync::Arc<dyn Fn(&Path) -> Result<DeviceKey, String> + Send + Sync>;

    pub async fn publish_reply(relay: &Relay, dir: &Path, load: KeyLoader) -> Result<Value, String> {
        let d = dir.to_path_buf();
        let k = tokio::task::spawn_blocking(move || load(&d)).await.map_err(|e| e.to_string())??;
        relay.api("device_key_publish", Some(publish_body(&k.public_b64(), platform()))).await
    }

    pub fn adopt(dir: &Path, pending: &PendingKey, prot: &dyn crate::auth::Protector) -> Result<Adopted, String> {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        super::adopt::adopt(dir, pending, prot)
    }

    pub async fn publish_until_ok(relay: &Relay, dir: &Path) {
        while let Err(e) = publish(relay, dir).await {
            elog!("上傳設備公鑰失敗：{e}");
            tokio::time::sleep(std::time::Duration::from_secs(600)).await;
        }
    }

    pub const SIGNED_PUBLISH_CHECK: std::time::Duration = std::time::Duration::from_secs(60);
    pub const SIGNED_PUBLISH_RETRY: std::time::Duration = std::time::Duration::from_secs(600);

    pub fn needs_signed_publish(done: Option<&str>, account: Option<&str>) -> bool {
        account.is_some() && done != account
    }

    pub async fn publish_signed(relay: &Relay, dir: &Path, token: &str) -> Result<(), String> {
        let k = key_async(dir).await?;
        relay.api_signed("device_key_publish", Some(publish_body(&k.public_b64(), platform())), Some(token)).await.map(|_| ())
    }

    pub fn pair_phone(dir: &Path, node: &str, label: &str, sign_pub: &str, now_ms: u64) -> Result<(), String> {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut k = KnownPeers::load(dir)?;
        k.pair_phone(node, label, sign_pub, now_ms)?;
        k.save(dir)
    }

    pub fn set_node_paired(dir: &Path, node: &str, on: bool, now_ms: u64) -> Result<bool, String> {
        with_known_if(dir, |k| k.set_node_paired(node, on, now_ms))
    }

    pub fn key_exists(dir: &Path) -> bool {
        dir.join(KEY_FILE).is_file()
    }

    /// 通知本人：第一次記住（只有 T 寄）或公鑰換了（兩邊都寄）。送不出去只記 log
    pub async fn alert(relay: &Relay, peer: &str, kind: &str, sign_pub: &str) {
        let body = json!({ "peer": peer, "kind": kind, "fp": fingerprint(sign_pub) });
        if let Err(e) = relay.api("device_key_alert", Some(body)).await {
            elog!("[ASN] 設備金鑰通知送不出去：{e}");
        }
    }
}
#[path = "device_id/adopt.rs"]
mod adopt;
pub use adopt::{generate_pending, Adopted, PendingKey};
#[path = "device_id/signed_peer.rs"]
mod signed_peer;
pub use signed_peer::{trust_signed_request, Accept};
#[path = "device_id/tests.rs"]
#[cfg(test)]
mod tests;
#[path = "device_id/signed_peer_tests.rs"]
#[cfg(test)]
mod signed_peer_tests;
#[path = "device_id/auth_pick_tests.rs"]
#[cfg(test)]
mod auth_pick_tests;
#[path = "device_id/signed_publish_tests.rs"]
#[cfg(test)]
mod signed_publish_tests;
