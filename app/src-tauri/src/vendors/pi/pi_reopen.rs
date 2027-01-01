pub(crate) struct Steps<'a> {
    pub claim: &'a dyn Fn() -> bool,
    pub open: &'a dyn Fn() -> Result<u32, String>,
    pub parked: &'a dyn Fn() -> bool,
    pub release: &'a dyn Fn(),
}

#[derive(Debug, PartialEq)]
pub(crate) enum Opened {
    Window(u32),
    Parked(String),
}

#[derive(Debug, PartialEq)]
pub(crate) enum NotOpened {
    Busy,
    Failed(String),
}

pub(crate) fn open_once(s: &Steps) -> Result<Opened, NotOpened> {
    if !(s.claim)() {
        return Err(NotOpened::Busy);
    }
    match (s.open)() {
        Ok(pid) => Ok(Opened::Window(pid)),
        Err(e) if (s.parked)() => Ok(Opened::Parked(e)),
        Err(e) => {
            (s.release)();
            Err(NotOpened::Failed(e))
        }
    }
}
