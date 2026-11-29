// Independent, fail-closed desktop-session observer for Relay. The Rust host samples the OS session state and
// tells the sidecar when its UI should be considered locked. A suspend/resume-sized wall-clock gap also locks Relay.
use super::*;
#[cfg(any(target_os = "macos", windows))]
use std::ffi::c_void;
#[cfg(target_os = "macos")]
use std::ffi::CString;
#[cfg(target_os = "linux")]
use std::process::Command as ProcessCommand;
use std::time::{Instant, SystemTime};

const POLL_INTERVAL: Duration = Duration::from_secs(2);
const SESSION_HEARTBEAT: Duration = Duration::from_secs(5);
const SUSPEND_GAP: Duration = Duration::from_secs(12);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum SessionState {
    Locked,
    Unlocked,
    Unknown,
    Slept,
}

fn state_for(slept: bool, os_locked: Option<bool>) -> SessionState {
    if slept {
        SessionState::Slept
    } else {
        match os_locked {
            Some(true) => SessionState::Locked,
            Some(false) => SessionState::Unlocked,
            None => SessionState::Unknown,
        }
    }
}

fn slept_between(previous: SystemTime, now: SystemTime) -> bool {
    now.duration_since(previous).map_or(true, |gap| gap > SUSPEND_GAP)
}

pub(crate) fn watch(app: AppHandle) {
    thread::spawn(move || {
        let mut previous_time = SystemTime::now();
        let mut previous_state = None;
        let mut last_sent = None;
        loop {
            if sidecar::QUITTING.load(Ordering::SeqCst) {
                return;
            }
            let now = SystemTime::now();
            let resumed = slept_between(previous_time, now);
            previous_time = now;
            let state = state_for(resumed, platform_locked());
            let changed = previous_state != Some(state);
            let heartbeat_due = last_sent.map_or(true, |sent: Instant| sent.elapsed() >= SESSION_HEARTBEAT);
            if changed || heartbeat_due {
                let (locked, available, reason) = match state {
                    SessionState::Locked => (true, true, "os-lock"),
                    SessionState::Unlocked => (false, true, "os-unlock"),
                    SessionState::Unknown => (true, false, "unavailable"),
                    SessionState::Slept => (true, true, "sleep"),
                };
                to_sidecar(&app, &json!({
                    "type": "system_session",
                    "locked": locked,
                    "available": available,
                    "reason": reason,
                }));
                previous_state = Some(state);
                last_sent = Some(Instant::now());
            }
            thread::sleep(POLL_INTERVAL);
        }
    });
}

#[cfg(target_os = "macos")]
fn platform_locked() -> Option<bool> {
    use std::ptr;

    type CfRef = *const c_void;
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGSessionCopyCurrentDictionary() -> CfRef;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFDictionaryGetValue(dictionary: CfRef, key: CfRef) -> CfRef;
        fn CFStringCreateWithCString(allocator: CfRef, text: *const i8, encoding: u32) -> CfRef;
        fn CFBooleanGetValue(value: CfRef) -> u8;
        fn CFRelease(value: CfRef);
    }

    // CoreGraphics publishes this session flag as a CFBoolean. If the OS does not expose it, fail closed.
    let dictionary = unsafe { CGSessionCopyCurrentDictionary() };
    if dictionary.is_null() {
        return None;
    }
    let key_text = CString::new("CGSSessionScreenIsLocked").ok()?;
    let key = unsafe { CFStringCreateWithCString(ptr::null(), key_text.as_ptr(), 0x0800_0100) };
    if key.is_null() {
        unsafe { CFRelease(dictionary) };
        return None;
    }
    let value = unsafe { CFDictionaryGetValue(dictionary, key) };
    let state = if value.is_null() {
        None
    } else {
        Some(unsafe { CFBooleanGetValue(value) != 0 })
    };
    unsafe {
        CFRelease(key);
        CFRelease(dictionary);
    }
    state
}

#[cfg(windows)]
fn platform_locked() -> Option<bool> {
    use std::ptr;

    type Handle = *mut c_void;
    const DESKTOP_READOBJECTS: u32 = 0x0001;
    const UOI_NAME: i32 = 2;
    #[link(name = "user32")]
    extern "system" {
        fn OpenInputDesktop(flags: u32, inherit: i32, access: u32) -> Handle;
        fn GetUserObjectInformationW(object: Handle, index: i32, info: *mut c_void, length: u32, needed: *mut u32) -> i32;
        fn CloseDesktop(desktop: Handle) -> i32;
    }

    let desktop = unsafe { OpenInputDesktop(0, 0, DESKTOP_READOBJECTS) };
    if desktop.is_null() {
        return None;
    }
    let mut needed = 0u32;
    unsafe { GetUserObjectInformationW(desktop, UOI_NAME, ptr::null_mut(), 0, &mut needed) };
    if needed == 0 {
        unsafe { CloseDesktop(desktop) };
        return None;
    }
    let mut name = vec![0u16; (needed as usize / std::mem::size_of::<u16>()).saturating_add(1)];
    let ok = unsafe {
        GetUserObjectInformationW(
            desktop,
            UOI_NAME,
            name.as_mut_ptr().cast(),
            (name.len() * std::mem::size_of::<u16>()) as u32,
            &mut needed,
        )
    };
    unsafe { CloseDesktop(desktop) };
    if ok == 0 {
        return None;
    }
    let end = name.iter().position(|unit| *unit == 0).unwrap_or(name.len());
    match String::from_utf16_lossy(&name[..end]).to_ascii_lowercase().as_str() {
        "default" => Some(false),
        "winlogon" | "disconnect" => Some(true),
        _ => None,
    }
}

#[cfg(target_os = "linux")]
fn platform_locked() -> Option<bool> {
    let session = std::env::var("XDG_SESSION_ID").ok()?;
    if session.is_empty() || session.len() > 128 {
        return None;
    }
    let output = ProcessCommand::new("loginctl")
        .args(["show-session", &session, "--property=LockedHint", "--value"])
        .stdin(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    match String::from_utf8_lossy(&output.stdout).trim().to_ascii_lowercase().as_str() {
        "yes" | "true" | "1" => Some(true),
        "no" | "false" | "0" => Some(false),
        _ => None,
    }
}

#[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
fn platform_locked() -> Option<bool> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unknown_lock_state_and_resume_fail_closed() {
        assert_eq!(state_for(false, None), SessionState::Unknown);
        assert_eq!(state_for(false, Some(true)), SessionState::Locked);
        assert_eq!(state_for(false, Some(false)), SessionState::Unlocked);
        assert_eq!(state_for(true, Some(false)), SessionState::Slept);
    }

    #[test]
    fn a_long_gap_or_clock_move_backwards_is_treated_as_sleep() {
        let now = SystemTime::now();
        assert!(!slept_between(now, now + Duration::from_secs(3)));
        assert!(slept_between(now, now + SUSPEND_GAP + Duration::from_secs(1)));
        assert!(slept_between(now, now - Duration::from_secs(1)));
    }
}
