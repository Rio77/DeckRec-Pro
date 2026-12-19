//! Cross-platform hotkey state machines + Linux native evdev/hidraw daemon (zero crates).

use std::collections::{HashMap, HashSet};

pub const EV_KEY: u16 = 0x01;
pub const KEY_LEFTCTRL: u16 = 29;
pub const KEY_RIGHTCTRL: u16 = 97;
pub const KEY_LEFTSHIFT: u16 = 42;
pub const KEY_RIGHTSHIFT: u16 = 54;
pub const KEY_LEFTALT: u16 = 56;
pub const KEY_RIGHTALT: u16 = 100;
pub const KEY_LEFTMETA: u16 = 125;
pub const KEY_RIGHTMETA: u16 = 126;
pub const KEY_F9: u16 = 67;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BackButton {
    L4,
    L5,
    R4,
    R5,
}

impl BackButton {
    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_uppercase().as_str() {
            "L4" => Some(Self::L4),
            "L5" => Some(Self::L5),
            "R4" => Some(Self::R4),
            "R5" => Some(Self::R5),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct DeckGripState {
    pub l4: bool,
    pub l5: bool,
    pub r4: bool,
    pub r5: bool,
}

impl DeckGripState {
    pub fn get(self, btn: BackButton) -> bool {
        match btn {
            BackButton::L4 => self.l4,
            BackButton::L5 => self.l5,
            BackButton::R4 => self.r4,
            BackButton::R5 => self.r5,
        }
    }
}

/// Decode L4/L5/R4/R5 grip bits from a Steam Deck ID_CONTROLLER_DECK_STATE (0x09) report.
pub fn parse_deck_hid_report(data: &[u8]) -> Option<DeckGripState> {
    if data.len() < 14 || data[0] != 0x01 || data[1] != 0x00 || data[2] != 0x09 {
        return None;
    }
    Some(DeckGripState {
        l4: (data[13] & (1 << 1)) != 0,
        r4: (data[13] & (1 << 2)) != 0,
        l5: (data[9] & (1 << 7)) != 0,
        r5: (data[10] & (1 << 0)) != 0,
    })
}

pub struct KeyboardStateMachine {
    debounce_ms: u64,
    held: HashMap<i32, HashSet<u16>>,
    last_trigger_ms: Option<u64>,
}

impl KeyboardStateMachine {
    pub fn new(debounce_ms: u64) -> Self {
        Self {
            debounce_ms,
            held: HashMap::new(),
            last_trigger_ms: None,
        }
    }

    #[allow(dead_code)]
    pub fn remove_fd(&mut self, fd: i32) {
        self.held.remove(&fd);
    }

    fn is_modifier(code: u16) -> bool {
        matches!(
            code,
            KEY_LEFTCTRL
                | KEY_RIGHTCTRL
                | KEY_LEFTSHIFT
                | KEY_RIGHTSHIFT
                | KEY_LEFTALT
                | KEY_RIGHTALT
                | KEY_LEFTMETA
                | KEY_RIGHTMETA
        )
    }

    pub fn feed_event(&mut self, fd: i32, ev_type: u16, code: u16, value: i32, now_ms: u64) -> bool {
        if ev_type != EV_KEY {
            return false;
        }
        if Self::is_modifier(code) {
            let entry = self.held.entry(fd).or_default();
            if value == 1 || value == 2 {
                entry.insert(code);
            } else if value == 0 {
                entry.remove(&code);
            }
            return false;
        }
        if code == KEY_F9 && value == 1 {
            let mut has_ctrl = false;
            let mut has_shift = false;
            let mut has_alt = false;
            let mut has_meta = false;
            for set in self.held.values() {
                for &k in set {
                    match k {
                        KEY_LEFTCTRL | KEY_RIGHTCTRL => has_ctrl = true,
                        KEY_LEFTSHIFT | KEY_RIGHTSHIFT => has_shift = true,
                        KEY_LEFTALT | KEY_RIGHTALT => has_alt = true,
                        KEY_LEFTMETA | KEY_RIGHTMETA => has_meta = true,
                        _ => {}
                    }
                }
            }
            if has_ctrl && has_shift && !has_alt && !has_meta {
                if let Some(prev) = self.last_trigger_ms {
                    if now_ms.saturating_sub(prev) < self.debounce_ms {
                        return false;
                    }
                }
                self.last_trigger_ms = Some(now_ms);
                return true;
            }
        }
        false
    }
}

pub struct BackButtonStateMachine {
    debounce_ms: u64,
    prev: Option<DeckGripState>,
    last_trigger_ms: Option<u64>,
}

impl BackButtonStateMachine {
    pub fn new(debounce_ms: u64) -> Self {
        Self {
            debounce_ms,
            prev: None,
            last_trigger_ms: None,
        }
    }

    #[allow(dead_code)]
    pub fn reset(&mut self) {
        self.prev = None;
    }

    pub fn feed_report(&mut self, data: &[u8], target: Option<BackButton>, now_ms: u64) -> bool {
        let Some(btn) = target else {
            self.prev = None;
            return false;
        };
        let Some(state) = parse_deck_hid_report(data) else {
            return false;
        };
        let was_pressed = self.prev.map(|p| p.get(btn)).unwrap_or(false);
        let is_pressed = state.get(btn);
        self.prev = Some(state);
        if is_pressed && !was_pressed {
            if let Some(prev_ms) = self.last_trigger_ms {
                if now_ms.saturating_sub(prev_ms) < self.debounce_ms {
                    return false;
                }
            }
            self.last_trigger_ms = Some(now_ms);
            return true;
        }
        false
    }
}

#[cfg(target_os = "linux")]
pub fn run_hotkey_daemon(initial_button: Option<BackButton>, debounce_ms: u64) -> Result<(), String> {
    linux_daemon::run(initial_button, debounce_ms)
}

#[cfg(not(target_os = "linux"))]
pub fn run_hotkey_daemon(_initial_button: Option<BackButton>, _debounce_ms: u64) -> Result<(), String> {
    Err("UNSUPPORTED_OS: hotkey-daemon requires Linux evdev/hidraw".to_string())
}

#[cfg(target_os = "linux")]
mod linux_daemon {
    use super::*;
    use std::ffi::CString;
    use std::fs;
    use std::io::Write;
    use std::path::Path;
    use std::time::Instant;

    const O_RDONLY: i32 = 0;
    const O_NONBLOCK: i32 = 0o4000;
    const POLLIN: i16 = 0x0001;
    const DECK_HID_ID: &str = "0003:000028DE:00001205";

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct PollFd {
        fd: i32,
        events: i16,
        revents: i16,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct InputEvent {
        tv_sec: i64,
        tv_usec: i64,
        ev_type: u16,
        code: u16,
        value: i32,
    }

    extern "C" {
        fn open(pathname: *const i8, flags: i32, ...) -> i32;
        fn close(fd: i32) -> i32;
        fn read(fd: i32, buf: *mut u8, count: usize) -> isize;
        fn ioctl(fd: i32, request: usize, ...) -> i32;
        fn poll(fds: *mut PollFd, nfds: usize, timeout: i32) -> i32;
        fn fcntl(fd: i32, cmd: i32, ...) -> i32;
    }

    const F_GETFL: i32 = 3;
    const F_SETFL: i32 = 4;

    fn eviocgbit(ev: usize, len: usize) -> usize {
        (2usize << 30) | (len << 16) | (0x45usize << 8) | (0x20 + ev)
    }

    fn device_supports_f9(fd: i32) -> bool {
        let mut ev_buf = [0u8; 8];
        let rc1 = unsafe { ioctl(fd, eviocgbit(0, ev_buf.len()), ev_buf.as_mut_ptr()) };
        if rc1 < 0 || (ev_buf[0] & (1 << EV_KEY)) == 0 {
            return false;
        }
        let mut key_buf = [0u8; 96];
        let rc2 = unsafe { ioctl(fd, eviocgbit(EV_KEY as usize, key_buf.len()), key_buf.as_mut_ptr()) };
        if rc2 < 0 {
            return false;
        }
        (key_buf[(KEY_F9 / 8) as usize] & (1 << (KEY_F9 % 8))) != 0
    }

    fn find_steam_deck_hidraw() -> Option<String> {
        let sys_root = Path::new("/sys/class/hidraw");
        let mut entries: Vec<_> = fs::read_dir(sys_root).ok()?.flatten().collect();
        entries.sort_by_key(|e| e.file_name());
        let mut fallback: Option<String> = None;
        for entry in entries {
            let uev_path = entry.path().join("device/uevent");
            let Ok(uev) = fs::read_to_string(&uev_path) else {
                continue;
            };
            if !uev.contains(DECK_HID_ID) {
                continue;
            }
            let dev_path = format!("/dev/{}", entry.file_name().to_string_lossy());
            if uev.contains("/input2") || uev.contains("g0103") {
                return Some(dev_path);
            }
            if fallback.is_none() {
                fallback = Some(dev_path);
            }
        }
        fallback
    }

    fn open_nonblock(path: &str) -> i32 {
        let Ok(cpath) = CString::new(path) else {
            return -1;
        };
        unsafe { open(cpath.as_ptr(), O_RDONLY | O_NONBLOCK) }
    }

    fn rescan_keyboards(fds: &mut HashMap<String, i32>, kb_sm: &mut KeyboardStateMachine) {
        let mut present = HashSet::new();
        if let Ok(entries) = fs::read_dir("/dev/input") {
            for e in entries.flatten() {
                let name = e.file_name().to_string_lossy().to_string();
                if name.starts_with("event") {
                    present.insert(format!("/dev/input/{name}"));
                }
            }
        }
        let stale: Vec<(String, i32)> = fds
            .iter()
            .filter(|(p, _)| !present.contains(*p))
            .map(|(p, &fd)| (p.clone(), fd))
            .collect();
        for (p, fd) in stale {
            kb_sm.remove_fd(fd);
            unsafe { close(fd) };
            fds.remove(&p);
        }
        let mut sorted: Vec<String> = present.into_iter().collect();
        sorted.sort();
        for path in sorted {
            if fds.contains_key(&path) {
                continue;
            }
            let fd = open_nonblock(&path);
            if fd < 0 {
                continue;
            }
            if device_supports_f9(fd) {
                fds.insert(path, fd);
            } else {
                unsafe { close(fd) };
            }
        }
    }

    fn emit_line(line: &str) {
        let mut out = std::io::stdout().lock();
        let _ = writeln!(out, "{line}");
        let _ = out.flush();
    }

    pub fn run(mut target_btn: Option<BackButton>, debounce_ms: u64) -> Result<(), String> {
        unsafe {
            let flags = fcntl(0, F_GETFL);
            if flags >= 0 {
                fcntl(0, F_SETFL, flags | O_NONBLOCK);
            }
        }

        let start = Instant::now();
        let mut kb_sm = KeyboardStateMachine::new(debounce_ms);
        let mut back_sm = BackButtonStateMachine::new(debounce_ms);
        let mut kb_fds: HashMap<String, i32> = HashMap::new();
        let mut hidraw_fd: i32 = -1;
        let mut last_global_ms: Option<u64> = None;
        let mut last_scan_ms: u64 = 0;
        let mut stdin_buf = String::new();

        rescan_keyboards(&mut kb_fds, &mut kb_sm);
        if target_btn.is_some() {
            if let Some(hpath) = find_steam_deck_hidraw() {
                hidraw_fd = open_nonblock(&hpath);
            }
        }
        emit_line(&format!(
            "{{\"type\":\"ready\",\"devices\":{}}}",
            kb_fds.len()
        ));

        let mut fire_trigger = |now_ms: u64, source: &str| {
            if let Some(prev) = last_global_ms {
                if now_ms.saturating_sub(prev) < debounce_ms {
                    return;
                }
            }
            last_global_ms = Some(now_ms);
            emit_line(&format!("{{\"type\":\"trigger\",\"source\":\"{source}\"}}"));
        };

        let mut raw_buf = [0u8; 256];
        let mut ev_buf = [0u8; std::mem::size_of::<InputEvent>() * 32];

        loop {
            let now_ms = start.elapsed().as_millis() as u64;
            if now_ms.saturating_sub(last_scan_ms) >= 2500 {
                rescan_keyboards(&mut kb_fds, &mut kb_sm);
                if target_btn.is_some() && hidraw_fd < 0 {
                    if let Some(hpath) = find_steam_deck_hidraw() {
                        hidraw_fd = open_nonblock(&hpath);
                        back_sm.reset();
                    }
                }
                last_scan_ms = now_ms;
            }

            let mut pfds: Vec<PollFd> = Vec::with_capacity(kb_fds.len() + 2);
            pfds.push(PollFd {
                fd: 0,
                events: POLLIN,
                revents: 0,
            });
            if hidraw_fd >= 0 {
                pfds.push(PollFd {
                    fd: hidraw_fd,
                    events: POLLIN,
                    revents: 0,
                });
            }
            let fd_paths: Vec<(i32, String)> = kb_fds.iter().map(|(p, &fd)| (fd, p.clone())).collect();
            for &(fd, _) in &fd_paths {
                pfds.push(PollFd {
                    fd,
                    events: POLLIN,
                    revents: 0,
                });
            }

            let rc = unsafe { poll(pfds.as_mut_ptr(), pfds.len(), 2500) };
            if rc <= 0 {
                continue;
            }
            let now_ms = start.elapsed().as_millis() as u64;

            for pfd in &pfds {
                if pfd.revents == 0 {
                    continue;
                }
                if pfd.fd == 0 {
                    let n = unsafe { read(0, raw_buf.as_mut_ptr(), raw_buf.len()) };
                    if n == 0 {
                        // Parent closed stdin -> exit cleanly
                        for &fd in kb_fds.values() {
                            unsafe { close(fd) };
                        }
                        if hidraw_fd >= 0 {
                            unsafe { close(hidraw_fd) };
                        }
                        return Ok(());
                    }
                    if n > 0 {
                        if let Ok(s) = std::str::from_utf8(&raw_buf[..n as usize]) {
                            stdin_buf.push_str(s);
                            while let Some(pos) = stdin_buf.find('\n') {
                                let line = stdin_buf[..pos].trim().to_string();
                                stdin_buf.drain(..=pos);
                                if let Some(rest) = line.strip_prefix("BTN ") {
                                    let next = BackButton::parse(rest);
                                    if next != target_btn {
                                        target_btn = next;
                                        back_sm.reset();
                                        if target_btn.is_none() && hidraw_fd >= 0 {
                                            unsafe { close(hidraw_fd) };
                                            hidraw_fd = -1;
                                        } else if target_btn.is_some() && hidraw_fd < 0 {
                                            if let Some(hpath) = find_steam_deck_hidraw() {
                                                hidraw_fd = open_nonblock(&hpath);
                                            }
                                        }
                                    }
                                } else if line == "QUIT" {
                                    for &fd in kb_fds.values() {
                                        unsafe { close(fd) };
                                    }
                                    if hidraw_fd >= 0 {
                                        unsafe { close(hidraw_fd) };
                                    }
                                    return Ok(());
                                }
                            }
                        }
                    }
                    continue;
                }

                if pfd.fd == hidraw_fd && hidraw_fd >= 0 {
                    let mut rep = [0u8; 64];
                    loop {
                        let n = unsafe { read(hidraw_fd, rep.as_mut_ptr(), rep.len()) };
                        if n <= 0 {
                            if n == 0 {
                                unsafe { close(hidraw_fd) };
                                hidraw_fd = -1;
                                back_sm.reset();
                            }
                            break;
                        }
                        if back_sm.feed_report(&rep[..n as usize], target_btn, now_ms) {
                            fire_trigger(now_ms, "back_button");
                        }
                    }
                    continue;
                }

                // Keyboard evdev fd
                let n = unsafe { read(pfd.fd, ev_buf.as_mut_ptr(), ev_buf.len()) };
                if n <= 0 {
                    if let Some((_, path)) = fd_paths.iter().find(|(fd, _)| *fd == pfd.fd) {
                        kb_sm.remove_fd(pfd.fd);
                        unsafe { close(pfd.fd) };
                        kb_fds.remove(path);
                    }
                    continue;
                }
                let ev_sz = std::mem::size_of::<InputEvent>();
                let count = (n as usize) / ev_sz;
                for idx in 0..count {
                    let ev = unsafe {
                        std::ptr::read_unaligned(
                            ev_buf.as_ptr().add(idx * ev_sz) as *const InputEvent
                        )
                    };
                    if kb_sm.feed_event(pfd.fd, ev.ev_type, ev.code, ev.value, now_ms) {
                        fire_trigger(now_ms, "keyboard");
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keyboard_combo_and_debounce() {
        let mut sm = KeyboardStateMachine::new(750);
        assert!(!sm.feed_event(1, EV_KEY, KEY_LEFTCTRL, 1, 1000));
        assert!(!sm.feed_event(1, EV_KEY, KEY_LEFTSHIFT, 1, 1010));
        assert!(sm.feed_event(1, EV_KEY, KEY_F9, 1, 1020));
        // Debounced
        assert!(!sm.feed_event(1, EV_KEY, KEY_F9, 1, 1200));
        // Allowed after debounce window
        assert!(sm.feed_event(1, EV_KEY, KEY_F9, 1, 1900));
        // Alt blocks trigger
        sm.feed_event(1, EV_KEY, KEY_LEFTALT, 1, 2000);
        assert!(!sm.feed_event(1, EV_KEY, KEY_F9, 1, 3000));
    }

    #[test]
    fn steam_deck_hid_report_parsing_and_rising_edge() {
        let mut rep = [0u8; 64];
        rep[0] = 0x01;
        rep[1] = 0x00;
        rep[2] = 0x09;
        rep[13] = 1 << 2; // R4
        rep[9] = 1 << 7; // L5

        let parsed = parse_deck_hid_report(&rep).unwrap();
        assert!(parsed.r4);
        assert!(parsed.l5);
        assert!(!parsed.l4);
        assert!(!parsed.r5);

        let mut bsm = BackButtonStateMachine::new(750);
        assert!(bsm.feed_report(&rep, Some(BackButton::R4), 1000));
        // Held down does not retrigger
        assert!(!bsm.feed_report(&rep, Some(BackButton::R4), 2000));
        // Release then press again
        rep[13] = 0;
        assert!(!bsm.feed_report(&rep, Some(BackButton::R4), 2100));
        rep[13] = 1 << 2;
        assert!(bsm.feed_report(&rep, Some(BackButton::R4), 2200));
    }
}
