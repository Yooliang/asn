//! 讀「沒有檔就用預設值」的 JSON 狀態檔（認得的電腦、用過的觀看編號…）。三種結果分得清楚：
//! 沒有檔＝預設值；檔案讀不了＝錯誤；檔案壞了＝錯誤。**壞了與讀不了都不當成空的**：當成空的，下一次存檔就把原檔蓋掉。
use serde::de::DeserializeOwned;
use std::path::Path;

/// 讀 `path` 並解析成 `T`。`corrupt`＝內容解析不了時的整句訊息；`read_fail`＝檔案讀不了時訊息的開頭（後面接「：」與系統回的原因）
pub(crate) fn load_or_default<T: DeserializeOwned + Default>(path: &Path, corrupt: &str, read_fail: &str) -> Result<T, String> {
    match std::fs::read_to_string(path) {
        Ok(t) => serde_json::from_str(&t).map_err(|_| corrupt.to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(T::default()),
        Err(e) => Err(format!("{read_fail}：{e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Debug, Default, PartialEq, serde::Deserialize)]
    struct Doc {
        #[serde(default)]
        n: Vec<u32>,
    }

    #[test]
    fn 沒有檔是預設值_有檔照解析() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("a.json");
        assert_eq!(load_or_default::<Doc>(&f, "壞", "讀失敗").unwrap(), Doc::default());
        std::fs::write(&f, r#"{"n":[1,2]}"#).unwrap();
        assert_eq!(load_or_default::<Doc>(&f, "壞", "讀失敗").unwrap(), Doc { n: vec![1, 2] });
    }

    #[test]
    fn 壞掉的檔回整句訊息_不當成空的_也不動原檔() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("a.json");
        std::fs::write(&f, "{壞").unwrap();
        assert_eq!(load_or_default::<Doc>(&f, "壞", "讀失敗").unwrap_err(), "壞");
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "{壞");
    }

    #[test]
    fn 讀不了的檔回開頭加系統原因() {
        let d = tempfile::tempdir().unwrap();
        // 路徑其實是資料夾：讀得到「有東西」但讀不了，不是「沒有檔」
        let e = load_or_default::<Doc>(d.path(), "壞", "讀失敗").unwrap_err();
        assert!(e.starts_with("讀失敗：") && e.len() > "讀失敗：".len(), "{e}");
    }
}
