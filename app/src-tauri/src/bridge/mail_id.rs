//! 信件編號（群組訊息用算出來的同格式編號）：以它當鍵的表用這個型別，和拿字串認人分得開（#2479）。
use std::borrow::Borrow;
use std::fmt;
use std::ops::Deref;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct MailId(String);

impl MailId {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl Deref for MailId {
    type Target = str;
    fn deref(&self) -> &str {
        &self.0
    }
}

// 雜湊與相等都和裡面的字串一樣，所以表可以直接用 `&str`、`&String` 查
impl Borrow<str> for MailId {
    fn borrow(&self) -> &str {
        &self.0
    }
}

impl Borrow<String> for MailId {
    fn borrow(&self) -> &String {
        &self.0
    }
}

impl From<String> for MailId {
    fn from(id: String) -> MailId {
        MailId(id)
    }
}

impl From<&String> for MailId {
    fn from(id: &String) -> MailId {
        MailId(id.clone())
    }
}

impl From<&str> for MailId {
    fn from(id: &str) -> MailId {
        MailId(id.to_string())
    }
}

impl fmt::Display for MailId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}
