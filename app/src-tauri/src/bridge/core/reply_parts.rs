const PART_MAX: usize = 18_000;
const PARTS_MAX: usize = 6;
const MORE: &str = "\n…（還有，接下一則）";
const CUT: &str = "\n…（太長，後面沒有寄）";

fn take(text: &str, max: usize) -> usize {
    let (mut units, mut end) = (0, text.len());
    for (i, c) in text.char_indices() {
        units += c.len_utf16();
        if units > max {
            end = i;
            break;
        }
    }
    if end == text.len() {
        return end;
    }
    let head = &text[..end];
    ["\n\n", "\n"].iter().find_map(|s| head.rfind(s).filter(|i| *i > end / 2)).unwrap_or(end)
}

pub(super) fn reply_parts(text: &str) -> Vec<String> {
    let (mut rest, mut out) = (text, Vec::new());
    loop {
        let n = take(rest, PART_MAX);
        if n == rest.len() {
            out.push(rest.to_string());
            return out;
        }
        let last = out.len() + 1 == PARTS_MAX;
        out.push(format!("{}{}", &rest[..n], if last { CUT } else { MORE }));
        if last {
            return out;
        }
        rest = rest[n..].trim_start_matches('\n');
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn units(s: &str) -> usize {
        s.encode_utf16().count()
    }

    #[test]
    fn 不超過上限_原樣一則() {
        for t in ["", "好", &"字".repeat(PART_MAX)] {
            assert_eq!(reply_parts(t), [t]);
        }
    }

    #[test]
    fn 超過上限_在換行處切開_接起來一字不少() {
        let t: String = (0..4000).map(|i| format!("第 {i} 行的內容\n")).collect();
        let got = reply_parts(&t);
        assert_eq!(got.len(), 3, "{}", t.chars().count());
        assert!(got.iter().all(|p| units(p) < 20_000));
        assert!(got[..2].iter().all(|p| p.ends_with(&format!("行的內容{MORE}"))) && !got[2].contains("接下一則"));
        let joined: Vec<&str> = got.iter().map(|p| p.trim_end_matches(MORE).trim_end()).collect();
        assert_eq!(joined.join("\n"), t.trim_end());
    }

    #[test]
    fn 表情符號算兩格_每一則都收得下_不會切壞字() {
        let t = "😀".repeat(15_000);
        let got = reply_parts(&t);
        assert_eq!(got.len(), 2);
        assert!(got.iter().all(|p| units(p) < 20_000));
        assert_eq!(got.iter().map(|p| p.matches('😀').count()).sum::<usize>(), 15_000);
    }

    #[test]
    fn 長到離譜_最多六則_最後一則說後面沒有寄() {
        let got = reply_parts(&"字".repeat(PART_MAX * 9));
        assert_eq!(got.len(), PARTS_MAX);
        assert!(got.last().unwrap().ends_with(CUT) && got.iter().all(|p| units(p) < 20_000));
    }
}
