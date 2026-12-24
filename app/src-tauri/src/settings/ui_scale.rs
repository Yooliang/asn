use super::{peek_in, MeDoc};
use serde_json::Value;
use std::path::Path;

pub const UI_SCALE_STEPS: [u32; 4] = [100, 110, 125, 150];
pub const UI_SCALE_DEFAULT: u32 = 100;

pub fn normalize(v: u32) -> u32 {
    if UI_SCALE_STEPS.contains(&v) { v } else { UI_SCALE_DEFAULT }
}

pub fn stepped(cur: u32, delta: i32) -> u32 {
    if delta == 0 {
        return UI_SCALE_DEFAULT;
    }
    let i = UI_SCALE_STEPS.iter().position(|s| *s == normalize(cur)).unwrap_or(0) as i32;
    UI_SCALE_STEPS[(i + delta.signum()).clamp(0, UI_SCALE_STEPS.len() as i32 - 1) as usize]
}

pub const LIST_MIN: (f64, f64) = (280.0, 420.0);
pub const MERGED_MIN: (f64, f64) = (360.0, 480.0);
pub const CHAT_MIN: (f64, f64) = (520.0, 440.0);
pub const FP_SHOW_MIN: (f64, f64) = (360.0, 460.0);
pub const PANEL_MIN: (f64, f64) = (360.0, 320.0);

pub fn design_min(label: &str) -> Option<(f64, f64)> {
    match label {
        "list" => Some(LIST_MIN),
        l if l.starts_with("chat-") => Some(CHAT_MIN),
        l if l.starts_with("panel-fpshow") => Some(FP_SHOW_MIN),
        l if l.starts_with("panel-") => Some(PANEL_MIN),
        _ => None,
    }
}

fn scaled((w, h): (f64, f64), pct: u32) -> (f64, f64) {
    let f = f64::from(normalize(pct)) / 100.0;
    ((w * f).round(), (h * f).round())
}

pub fn scaled_min(label: &str, pct: u32) -> Option<(f64, f64)> {
    design_min(label).map(|m| scaled(m, pct))
}

pub fn main_min(merged: bool, pct: u32) -> (f64, f64) {
    scaled(if merged { MERGED_MIN } else { LIST_MIN }, pct)
}

pub fn saved(dir: &Path) -> u32 {
    let d = peek_in::<MeDoc>(dir).value;
    d.extra.get("uiScale").and_then(Value::as_u64).map(|n| normalize(n.min(u32::MAX as u64) as u32)).unwrap_or(UI_SCALE_DEFAULT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 只認四檔_其他一律回一百() {
        for ok in UI_SCALE_STEPS {
            assert_eq!(normalize(ok), ok);
        }
        for bad in [0, 99, 111, 130, 175, 200, 1000, u32::MAX] {
            assert_eq!(normalize(bad), 100, "{bad}");
        }
    }

    #[test]
    fn 主視窗最小尺寸_兩種模式都跟著介面大小() {
        assert_eq!(main_min(false, 100), LIST_MIN);
        assert_eq!(main_min(true, 100), MERGED_MIN);
        assert_eq!(main_min(false, 150), (420.0, 630.0));
        assert_eq!(main_min(true, 150), (540.0, 720.0));
        assert_eq!(main_min(true, 133), MERGED_MIN, "壞值當一百");
    }

    #[test]
    fn 加減一格_到頭不動_零回一百() {
        assert_eq!(stepped(100, 1), 110);
        assert_eq!(stepped(110, 1), 125);
        assert_eq!(stepped(125, 1), 150);
        assert_eq!(stepped(150, 1), 150);
        assert_eq!(stepped(150, -1), 125);
        assert_eq!(stepped(100, -1), 100);
        assert_eq!(stepped(150, 0), 100);
        assert_eq!(stepped(133, 1), 110, "壞值先當一百再走一格");
    }

    #[test]
    fn 視窗最小尺寸隨介面大小放大_讓版面看到的寬度不低於設計下限() {
        assert_eq!(scaled_min("list", 100), Some((280.0, 420.0)));
        assert_eq!(scaled_min("list", 150), Some((420.0, 630.0)));
        assert_eq!(scaled_min("chat-616263", 125), Some((650.0, 550.0)));
        assert_eq!(scaled_min("panel-fpshow-2", 110), Some((396.0, 506.0)));
        assert_eq!(scaled_min("panel-settings", 150), Some((540.0, 480.0)));
        assert_eq!(scaled_min("toast", 150), None);
        assert_eq!(scaled_min("list", 133), Some((280.0, 420.0)), "壞值當 100");
    }

    #[test]
    fn 名單視窗的設計下限跟_tauri_conf_一致() {
        let conf: Value = serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        let list = conf.pointer("/app/windows").and_then(Value::as_array).and_then(|w| w.iter().find(|x| x["label"] == "list")).expect("tauri.conf.json 要有 list 視窗");
        assert_eq!((list["minWidth"].as_f64(), list["minHeight"].as_f64()), (Some(LIST_MIN.0), Some(LIST_MIN.1)));
    }

    #[test]
    fn 讀存檔_沒有欄位或壞值是一百() {
        let d = tempfile::tempdir().unwrap();
        assert_eq!(saved(d.path()), 100);
        for (text, want) in [
            (r#"{"uiScale":125}"#, 125),
            (r#"{"uiScale":150,"frame":"native"}"#, 150),
            (r#"{"uiScale":130}"#, 100),
            (r#"{"uiScale":"125"}"#, 100),
            (r#"{"uiScale":-110}"#, 100),
            (r#"{"uiScale":1.5}"#, 100),
            (r#"{"uiScale":null}"#, 100),
            (r#"{"uiScale":99999999999999}"#, 100),
            ("{壞掉", 100),
        ] {
            std::fs::write(d.path().join("asn-me.json"), text).unwrap();
            assert_eq!(saved(d.path()), want, "{text}");
        }
    }
}
