//! Thin CoreAudio layer: default devices, their volume, and which processes are recording.
use std::ffi::{c_char, c_void, CStr};
use std::mem::size_of;
use std::ptr::null;

#[repr(C)]
struct Addr {
    selector: u32,
    scope: u32,
    element: u32,
}

#[link(name = "CoreAudio", kind = "framework")]
extern "C" {
    fn AudioObjectHasProperty(id: u32, addr: *const Addr) -> u8;
    fn AudioObjectGetPropertyDataSize(id: u32, addr: *const Addr, qsize: u32, q: *const c_void, size: *mut u32) -> i32;
    fn AudioObjectGetPropertyData(id: u32, addr: *const Addr, qsize: u32, q: *const c_void, size: *mut u32, data: *mut c_void) -> i32;
    fn AudioObjectSetPropertyData(id: u32, addr: *const Addr, qsize: u32, q: *const c_void, size: u32, data: *const c_void) -> i32;
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFStringGetCString(s: *const c_void, buf: *mut c_char, size: isize, encoding: u32) -> u8;
    fn CFRelease(p: *const c_void);
}

const fn cc(s: &[u8; 4]) -> u32 {
    ((s[0] as u32) << 24) | ((s[1] as u32) << 16) | ((s[2] as u32) << 8) | s[3] as u32
}

const SYSTEM: u32 = 1;
const GLOBAL: u32 = cc(b"glob");
const INPUT: u32 = cc(b"inpt");
const OUTPUT: u32 = cc(b"outp");
const DEFAULT_INPUT: u32 = cc(b"dIn ");
const DEFAULT_OUTPUT: u32 = cc(b"dOut");
const NAME: u32 = cc(b"lnam");
const DEVICE_UID: u32 = cc(b"uid ");
const TRANSPORT: u32 = cc(b"tran");
const VOLUME: u32 = cc(b"volm");
const MAIN_VOLUME: u32 = cc(b"vmvc");
const PROCESS_LIST: u32 = cc(b"prs#");
const PROCESS_PID: u32 = cc(b"ppid");
const PROCESS_BUNDLE: u32 = cc(b"pbid");
const PROCESS_INPUT: u32 = cc(b"piri");
const RUNNING_SOMEWHERE: u32 = cc(b"gone");
const DATA_SOURCE: u32 = cc(b"ssrc");
const UTF8: u32 = 0x0800_0100;

fn has(id: u32, selector: u32, scope: u32, element: u32) -> bool {
    let a = Addr { selector, scope, element };
    unsafe { AudioObjectHasProperty(id, &a) != 0 }
}

fn get<T: Copy + Default>(id: u32, selector: u32, scope: u32, element: u32) -> Option<T> {
    let a = Addr { selector, scope, element };
    let mut v = T::default();
    let mut size = size_of::<T>() as u32;
    let st = unsafe { AudioObjectGetPropertyData(id, &a, 0, null(), &mut size, &mut v as *mut T as *mut c_void) };
    (st == 0).then_some(v)
}

fn set<T: Copy>(id: u32, selector: u32, scope: u32, element: u32, v: T) -> bool {
    let a = Addr { selector, scope, element };
    unsafe { AudioObjectSetPropertyData(id, &a, 0, null(), size_of::<T>() as u32, &v as *const T as *const c_void) == 0 }
}

fn get_string(id: u32, selector: u32) -> Option<String> {
    let a = Addr { selector, scope: GLOBAL, element: 0 };
    let mut s: *const c_void = null();
    let mut size = size_of::<*const c_void>() as u32;
    let st = unsafe { AudioObjectGetPropertyData(id, &a, 0, null(), &mut size, &mut s as *mut _ as *mut c_void) };
    if st != 0 || s.is_null() {
        return None;
    }
    let mut buf = [0 as c_char; 1024];
    let ok = unsafe { CFStringGetCString(s, buf.as_mut_ptr(), buf.len() as isize, UTF8) };
    unsafe { CFRelease(s) };
    (ok != 0).then(|| unsafe { CStr::from_ptr(buf.as_ptr()) }.to_string_lossy().into_owned())
}

#[derive(Clone, Debug)]
pub struct Device {
    pub id: u32,
    pub uid: String,
    pub name: String,
    pub kind: String,
    /// Worn on the ears: Bluetooth audio, the headphone jack, or a name that says so.
    pub headphones: bool,
}

fn device(selector: u32) -> Option<Device> {
    let id: u32 = get(SYSTEM, selector, GLOBAL, 0)?;
    if id == 0 {
        return None;
    }
    let transport: u32 = get(id, TRANSPORT, GLOBAL, 0).unwrap_or(0);
    let kind = match &transport.to_be_bytes() {
        b"bltn" => "Built-in",
        b"blue" | b"blea" => "Bluetooth",
        b"usb " => "USB",
        b"hdmi" => "HDMI",
        b"dprt" => "DisplayPort",
        b"airp" => "AirPlay",
        b"thun" => "Thunderbolt",
        b"virt" => "Virtual device",
        b"grup" => "Aggregate device",
        _ => "Audio device",
    };
    let name = get_string(id, NAME).unwrap_or_else(|| "Unknown device".into());
    let lower = name.to_lowercase();
    let jack = get::<u32>(id, DATA_SOURCE, OUTPUT, 0).is_some_and(|s| &s.to_be_bytes() == b"hdpn");
    let named = ["airpods", "headphone", "earbud", "earphone", "buds", "beats", "headset"].iter().any(|w| lower.contains(w));
    Some(Device {
        id,
        uid: get_string(id, DEVICE_UID).unwrap_or_else(|| id.to_string()),
        headphones: jack || named || matches!(&transport.to_be_bytes(), b"blue" | b"blea"),
        name,
        kind: kind.into(),
    })
}

pub fn default_output() -> Option<Device> {
    device(DEFAULT_OUTPUT)
}

pub fn default_input() -> Option<Device> {
    device(DEFAULT_INPUT)
}

/// True while some app is playing or recording through the device.
pub fn is_running(id: u32) -> bool {
    get::<u32>(id, RUNNING_SOMEWHERE, GLOBAL, 0).unwrap_or(0) != 0
}

/// Volume of a device in percent, or None when the device has no volume control.
pub fn volume(id: u32, input: bool) -> Option<u32> {
    let scope = if input { INPUT } else { OUTPUT };
    let pct = |v: f32| (v.clamp(0.0, 1.0) * 100.0).round() as u32;
    if has(id, MAIN_VOLUME, scope, 0) {
        if let Some(v) = get::<f32>(id, MAIN_VOLUME, scope, 0) {
            return Some(pct(v));
        }
    }
    if let Some(v) = get::<f32>(id, VOLUME, scope, 0) {
        return Some(pct(v));
    }
    let ch: Vec<f32> = (1..=2).filter_map(|c| get::<f32>(id, VOLUME, scope, c)).collect();
    (!ch.is_empty()).then(|| pct(ch.iter().sum::<f32>() / ch.len() as f32))
}

pub fn set_volume(id: u32, input: bool, percent: u32) -> bool {
    let scope = if input { INPUT } else { OUTPUT };
    let v = percent.min(100) as f32 / 100.0;
    if has(id, MAIN_VOLUME, scope, 0) && set(id, MAIN_VOLUME, scope, 0, v) {
        return true;
    }
    if set(id, VOLUME, scope, 0, v) {
        return true;
    }
    let mut any = false;
    for c in 1..=2 {
        any |= set(id, VOLUME, scope, c, v);
    }
    any
}

/// A process that is recording from an input device right now.
#[derive(Clone, Debug)]
pub struct Recorder {
    pub pid: i32,
    pub bundle: String,
}

pub fn recorders() -> Vec<Recorder> {
    let a = Addr { selector: PROCESS_LIST, scope: GLOBAL, element: 0 };
    let mut size = 0u32;
    if unsafe { AudioObjectGetPropertyDataSize(SYSTEM, &a, 0, null(), &mut size) } != 0 || size == 0 {
        return vec![];
    }
    let mut ids = vec![0u32; size as usize / size_of::<u32>()];
    if unsafe { AudioObjectGetPropertyData(SYSTEM, &a, 0, null(), &mut size, ids.as_mut_ptr() as *mut c_void) } != 0 {
        return vec![];
    }
    ids.truncate(size as usize / size_of::<u32>());
    ids.into_iter()
        .filter(|&p| get::<u32>(p, PROCESS_INPUT, GLOBAL, 0).unwrap_or(0) != 0)
        .map(|p| Recorder {
            pid: get::<i32>(p, PROCESS_PID, GLOBAL, 0).unwrap_or(0),
            bundle: get_string(p, PROCESS_BUNDLE).unwrap_or_default(),
        })
        .collect()
}
