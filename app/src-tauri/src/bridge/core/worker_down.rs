use super::*;
use super::fail_notice::ROOM_NOTICE_HEAD;
use crate::bridge::worker::CannotStart;

const TELL_AFTER: u32 = 3;

#[derive(Default)]
pub(super) struct WorkerDown {
    fails: u32,
    why: Option<CannotStart>,
    told: HashSet<SenderKey>,
}

impl WorkerDown {
    pub(super) fn failed(&mut self, why: CannotStart) {
        self.fails += 1;
        self.why = Some(why);
    }

    pub(super) fn works(&mut self) {
        *self = Self::default();
    }

    fn tell_once(&mut self, who: SenderKey) -> Option<CannotStart> {
        let why = self.why.filter(|_| self.fails >= TELL_AFTER)?;
        self.told.insert(who).then_some(why)
    }

    fn not_told(&mut self, who: &SenderKey) {
        self.told.remove(who);
    }
}

impl Core {
    pub(super) async fn tell_worker_down(&mut self, to: Option<&PartnerId>, sender: &Origin) {
        if !self.via_worker(to) {
            return;
        }
        let who = sender.sender();
        let Some(why) = self.worker_down.tell_once(who.clone()) else { return };
        let text = format!("訊息現在送不進那台的 Claude 視窗，先留著，好了會自動補送。原因：{}。", why.why());
        let sent = self.send_back(sender, &text, None, Some(false)).await;
        if !sent {
            self.worker_down.not_told(&who);
        }
        self.log.line(&format!("worker cannot start ({why:?}): told the sender sent={sent}"));
    }

    pub(super) async fn room_worker_down(&mut self, to: Option<&PartnerId>, room: &RoomRef, shown: &DisplayName) {
        if !self.via_worker(to) {
            return;
        }
        let who = SenderKey::new(&room.id, &shown.to_string());
        let Some(why) = self.worker_down.tell_once(who.clone()) else { return };
        let name = shown.to_string().replace('@', "");
        let posted = self.post_room(room, &format!("{ROOM_NOTICE_HEAD}{} 還送不進 {name}，先留著，好了會自動補送，不用重新點名。原因：{}。", room.seq, why.why())).await;
        if !posted {
            self.worker_down.not_told(&who);
        }
        self.log.line(&format!("worker cannot start ({why:?}): told the room posted={posted}"));
    }
}
