use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

pub fn into_area(win: Rect, area: Rect) -> Rect {
    let (w, h) = (win.w.min(area.w), win.h.min(area.h));
    Rect { x: win.x.min(area.x + area.w - w).max(area.x), y: win.y.min(area.y + area.h - h).max(area.y), w, h }
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct Corner {
    pub x: i32,
    pub y: i32,
    pub right: bool,
    pub bottom: bool,
}

impl Corner {
    pub fn of(win: Rect, area: Rect) -> Corner {
        let right = 2 * win.x + win.w > 2 * area.x + area.w;
        let bottom = 2 * win.y + win.h > 2 * area.y + area.h;
        Corner { x: win.x + if right { win.w } else { 0 }, y: win.y + if bottom { win.h } else { 0 }, right, bottom }
    }
    pub fn resting(area: Rect) -> Corner {
        Corner { x: area.x + area.w, y: area.y + area.h, right: true, bottom: true }
    }
    pub fn within(&self, area: Rect) -> bool {
        (area.x..=area.x + area.w).contains(&self.x) && (area.y..=area.y + area.h).contains(&self.y)
    }
    pub fn spread(&self, (w, h): (i32, i32), area: Rect) -> Rect {
        into_area(Rect { x: self.x - if self.right { w } else { 0 }, y: self.y - if self.bottom { h } else { 0 }, w, h }, area)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LAPTOP: Rect = Rect { x: 0, y: 0, w: 1366, h: 728 };

    fn r(x: i32, y: i32, w: i32, h: i32) -> Rect {
        Rect { x, y, w, h }
    }

    #[test]
    fn 放得下的不動() {
        assert_eq!(into_area(r(100, 60, 900, 640), LAPTOP), r(100, 60, 900, 640));
    }

    #[test]
    fn 記住的大小比這個螢幕大_縮到放得下_上緣看得到() {
        assert_eq!(into_area(r(-217, -286, 1800, 1300), LAPTOP), r(0, 0, 1366, 728));
        assert_eq!(into_area(r(233, -286, 900, 1300), LAPTOP), r(233, 0, 900, 728));
    }

    #[test]
    fn 名單貼在右邊時變寬_往左移到整個看得到() {
        assert_eq!(into_area(r(1006, 40, 900, 640), LAPTOP), r(466, 40, 900, 640));
        assert_eq!(into_area(r(40, 400, 900, 640), LAPTOP), r(40, 88, 900, 640));
    }

    #[test]
    fn 名單貼在右邊時調大介面_變寬的那一截往左讓() {
        assert_eq!(into_area(r(1006, 40, 420, 640), LAPTOP), r(946, 40, 420, 640));
    }

    #[test]
    fn 左邊或上面還有別的螢幕_照自己那個螢幕算() {
        let left = r(-1920, 0, 1920, 1040);
        assert_eq!(into_area(r(-400, 100, 900, 640), left), r(-900, 100, 900, 640));
        assert_eq!(into_area(r(-1900, 100, 900, 640), left), r(-1900, 100, 900, 640));
        assert_eq!(into_area(r(100, -500, 900, 900), r(0, -1080, 1920, 1040)), r(100, -940, 900, 900));
    }

    #[test]
    fn 切換視窗模式_開設定視窗_調大介面_都經過這一步() {
        let wins = include_str!("../shell/wins.rs").replace("\r\n", "\n");
        let layout = wins.split("pub fn main_layout(").nth(1).unwrap().split("\n}\n").next().unwrap();
        assert!(layout.contains("fit_screen::place_on_screen(&win, (w, h), recenter);") && !layout.contains(".center()") && !layout.contains(".set_size("));
        let panel = wins.split("pub async fn open_panel(").nth(1).unwrap().split("\n}\n").next().unwrap();
        assert!(panel.contains("fit_screen::place_on_screen(&win, (w, h), false);"));
        let scale = include_str!("../shell/wins/ui_scale_cmds.rs");
        assert!(scale.contains("place_on_screen(w, (now.width.max(min_w), now.height.max(min_h)), false);") && !scale.contains(".set_size("));
        let place = include_str!("../shell/wins/fit_screen.rs");
        assert!(place.contains("into_area(start, area)") && place.contains("m.work_area()"), "量的是扣掉工作列的範圍");
    }

    #[test]
    fn 額度小工具靠哪個角_變大變小都釘住那個角() {
        let small = r(1100, 660, 240, 60);
        let corner = Corner::of(small, LAPTOP);
        assert_eq!(corner, Corner { x: 1340, y: 720, right: true, bottom: true });
        assert_eq!(corner.spread((364, 280), LAPTOP), r(976, 440, 364, 280));
        assert_eq!(corner.spread((240, 60), LAPTOP), small, "收回來要回原位");
        let top_left = Corner::of(r(20, 10, 240, 60), LAPTOP);
        assert_eq!(top_left.spread((364, 280), LAPTOP), r(20, 10, 364, 280));
    }

    #[test]
    fn 額度小工具_角落在別的螢幕就不算_放不下就往裡挪() {
        let corner = Corner { x: 3000, y: 500, right: true, bottom: true };
        assert!(!corner.within(LAPTOP));
        assert!(Corner::resting(LAPTOP).within(LAPTOP));
        assert_eq!(Corner { x: 100, y: 90, right: true, bottom: true }.spread((364, 280), LAPTOP), r(0, 0, 364, 280));
    }
}
