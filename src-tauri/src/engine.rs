//! The rules: what the microphone level and the Mac volume should be right now, and why.
use crate::audio;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::process::Command;
use std::time::{Duration, Instant};

#[derive(Serialize, Deserialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Prefs {
    pub login: bool,
    pub background: bool,
    pub menubar: bool,
}
impl Default for Prefs {
    fn default() -> Self {
        Prefs { login: false, background: true, menubar: true }
    }
}

/// Hearing care: a daily allowance of loud listening, after which the volume is lowered.
#[derive(Serialize, Deserialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Hearing {
    pub enabled: bool,
    pub threshold: u32, // volume above this counts as loud
    pub minutes: u32,   // loud listening allowed per day
    pub lower_to: u32,  // ceiling once the allowance is used
    pub headphones_only: bool,
}
impl Default for Hearing {
    fn default() -> Self {
        Hearing { enabled: true, threshold: 70, minutes: 60, lower_to: 50, headphones_only: true }
    }
}

#[derive(Serialize, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct HearingLive {
    pub loud_minutes: u32,
    pub counting: bool, // loud sound is playing right now
    pub active: bool,   // the allowance is used up and the volume is being held down
    pub applies: bool,  // the connected output is one hearing care watches
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AppRule {
    pub name: String,
    pub bundle_id: String,
    pub path: String,
    pub mic: bool,
    pub mic_level: u32,
    pub sound: bool,
    pub sound_level: u32,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Device {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub mode: String, // schedule | fixed | off
    pub fixed: u32,
    pub limit: u32,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Default)]
#[serde(default)]
pub struct Block {
    pub name: String,
    pub start: u32, // minutes after midnight
    pub vol: u32,
}

#[derive(Serialize, Deserialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    pub rev: u64,
    pub auto: bool,
    pub cap_keys: bool,
    pub prefs: Prefs,
    pub hearing: Hearing,
    pub apps: Vec<AppRule>,
    pub devices: Vec<Device>,
    pub blocks: Vec<Block>,
}
impl Default for Config {
    fn default() -> Self {
        let b = |name: &str, h: u32, vol| Block { name: name.into(), start: h * 60, vol };
        Config {
            rev: 0,
            auto: true,
            cap_keys: true,
            prefs: Prefs::default(),
            hearing: Hearing::default(),
            apps: vec![],
            devices: vec![],
            blocks: vec![b("Work", 8, 50), b("Evening", 18, 40), b("Night", 22, 20)],
        }
    }
}

#[derive(Serialize, Clone, PartialEq, Default)]
pub struct Level {
    pub name: String,
    pub vol: u32,
    pub st: String,
    pub text: String,
    pub available: bool,
}

#[derive(Serialize, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct AppLive {
    pub running: bool,
    pub on_mic: bool,
}

#[derive(Serialize, Clone, PartialEq)]
pub struct Entry {
    pub t: u32,
    pub dev: String,
    pub from: u32,
    pub to: u32,
    pub why: String,
}

#[derive(Serialize, Clone, PartialEq, Default)]
pub struct Status {
    pub now: u32,
    pub connected: String,
    pub mic: Level,
    pub sound: Level,
    pub apps: Vec<AppLive>,
    pub hold: bool,
    pub hearing: HearingLive,
    pub history: Vec<Entry>,
}

#[derive(Serialize, Clone)]
pub struct Snapshot {
    pub config: Config,
    pub status: Status,
}

pub struct Engine {
    pub config: Config,
    pub status: Status,
    file: PathBuf,
    hold: Option<u32>,
    overridden: bool,
    last_key: Option<String>,
    last_kind: String,
    last_uid: String,
    last_seen: Option<u32>,
    sound_before_app: Option<u32>,
    mic_owner: Option<String>,
    mic_before: Option<u32>,
    mic_logged: Option<Instant>,
    history: Vec<Entry>,
    procs: Vec<(i32, String)>,
    procs_at: Option<Instant>,
    loud_seconds: f64,
    loud_day: i32,
    loud_saved: u32,
    loud_tick: Option<Instant>,
    hearing_live: HearingLive,
}

fn hm(t: u32) -> String {
    format!("{:02}:{:02}", (t % 1440) / 60, t % 60)
}

/// A number that changes at local midnight.
fn today() -> i32 {
    unsafe {
        let t = libc::time(std::ptr::null_mut());
        let mut tm: libc::tm = std::mem::zeroed();
        libc::localtime_r(&t, &mut tm);
        tm.tm_year * 1000 + tm.tm_yday
    }
}

fn now_minutes() -> u32 {
    unsafe {
        let t = libc::time(std::ptr::null_mut());
        let mut tm: libc::tm = std::mem::zeroed();
        libc::localtime_r(&t, &mut tm);
        (tm.tm_hour * 60 + tm.tm_min) as u32
    }
}

/// The block in force at `t`, and the one after it.
fn block_at(blocks: &[Block], t: u32) -> Option<(Block, Block)> {
    let mut bs = blocks.to_vec();
    bs.sort_by_key(|b| b.start);
    let n = bs.len();
    if n == 0 {
        return None;
    }
    let mut i = n - 1;
    for (k, b) in bs.iter().enumerate() {
        if b.start <= t {
            i = k;
        }
    }
    Some((bs[i].clone(), bs[(i + 1) % n].clone()))
}

impl Engine {
    pub fn load(file: PathBuf) -> Engine {
        let mut config: Config = std::fs::read_to_string(&file).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        if config.blocks.is_empty() {
            config.blocks = Config::default().blocks;
        }
        // Loud listening already counted today survives a restart.
        let usage = file.with_file_name("hearing.json");
        let saved: Option<(i32, f64)> = std::fs::read_to_string(&usage).ok().and_then(|s| serde_json::from_str(&s).ok());
        let loud_seconds = saved.filter(|(day, _)| *day == today()).map_or(0.0, |(_, s)| s);
        Engine {
            loud_seconds,
            loud_day: today(),
            loud_saved: (loud_seconds / 60.0) as u32,
            loud_tick: None,
            hearing_live: HearingLive::default(),
            config,
            status: Status::default(),
            file,
            hold: None,
            overridden: false,
            last_key: None,
            last_kind: String::new(),
            last_uid: String::new(),
            last_seen: None,
            sound_before_app: None,
            mic_owner: None,
            mic_before: None,
            mic_logged: None,
            history: vec![],
            procs: vec![],
            procs_at: None,
        }
    }

    pub fn save(&self) {
        if let Some(dir) = self.file.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Ok(s) = serde_json::to_string_pretty(&self.config) {
            let _ = std::fs::write(&self.file, s);
        }
    }

    pub fn snapshot(&self) -> Snapshot {
        Snapshot { config: self.config.clone(), status: self.status.clone() }
    }

    pub fn set_config(&mut self, mut config: Config) {
        if config.blocks.is_empty() {
            config.blocks = self.config.blocks.clone();
        }
        for d in &mut config.devices {
            d.limit = d.limit.clamp(20, 100);
        }
        let h = &mut config.hearing;
        h.threshold = h.threshold.clamp(40, 95);
        h.minutes = h.minutes.clamp(15, 240);
        h.lower_to = h.lower_to.clamp(20, 80).min(h.threshold);
        if !config.auto && self.config.auto {
            self.hold = None;
        }
        self.config = config;
        self.save();
    }

    pub fn set_hold(&mut self, on: bool) {
        self.hold = if on { Some(self.status.sound.vol) } else { None };
        self.overridden = false;
        self.last_key = None;
    }

    pub fn clear_history(&mut self) {
        self.history.clear();
    }

    /// The user moved a slider in the window.
    pub fn user_volume(&mut self, target: &str, value: u32) {
        if target == "mic" {
            if let Some(d) = audio::default_input() {
                audio::set_volume(d.id, true, value);
            }
            return;
        }
        let Some(d) = audio::default_output() else { return };
        let limit = self.config.devices.iter().find(|x| x.id == d.uid).map_or(100, |x| x.limit);
        let v = if self.config.cap_keys { value.min(limit) } else { value };
        let v = if self.hearing_live.active { v.min(self.config.hearing.lower_to) } else { v };
        audio::set_volume(d.id, false, v);
        self.last_seen = audio::volume(d.id, false);
        if self.hold.is_some() {
            self.hold = Some(v);
        } else if self.config.auto && self.last_kind != "off" && !self.last_kind.is_empty() {
            self.overridden = true;
        }
    }

    fn log(&mut self, dev: &str, from: u32, to: u32, why: String) {
        if from == to {
            return;
        }
        self.history.insert(0, Entry { t: now_minutes(), dev: dev.into(), from, to, why });
        self.history.truncate(200);
    }

    fn refresh_processes(&mut self) {
        if self.procs_at.is_some_and(|t| t.elapsed() < Duration::from_secs(2)) {
            return;
        }
        self.procs_at = Some(Instant::now());
        let Ok(out) = Command::new("/bin/ps").args(["-axo", "pid=,comm="]).output() else { return };
        self.procs = String::from_utf8_lossy(&out.stdout)
            .lines()
            .filter_map(|l| {
                let l = l.trim_start();
                let (pid, comm) = l.split_once(' ')?;
                Some((pid.parse().ok()?, comm.trim().to_string()))
            })
            .collect();
    }

    /// One pass: read the Mac's state, apply the rules, rebuild the status. Returns true when the status changed.
    pub fn tick(&mut self) -> bool {
        let now = now_minutes();
        self.refresh_processes();
        let recorders = audio::recorders();

        // Which of the chosen apps are open, and which are recording.
        let live: Vec<AppLive> = self
            .config
            .apps
            .iter()
            .map(|a| {
                let root = format!("{}/", a.path.trim_end_matches('/'));
                let in_app = |pid: i32| !a.path.is_empty() && self.procs.iter().any(|(p, comm)| *p == pid && comm.starts_with(&root));
                let on_mic = recorders.iter().any(|r| {
                    (!a.bundle_id.is_empty() && (r.bundle == a.bundle_id || r.bundle.starts_with(&format!("{}.", a.bundle_id)))) || in_app(r.pid)
                });
                let running = on_mic || (!a.path.is_empty() && self.procs.iter().any(|(_, comm)| comm.starts_with(&root)));
                AppLive { running, on_mic }
            })
            .collect();

        let mic = self.tick_mic(&live);
        let (connected, sound) = self.tick_sound(now, &live);

        let status = Status { now, connected, mic, sound, apps: live, hold: self.hold.is_some(), hearing: self.hearing_live.clone(), history: self.history.clone() };
        let changed = status != self.status;
        self.status = status;
        changed
    }

    fn tick_mic(&mut self, live: &[AppLive]) -> Level {
        let Some(dev) = audio::default_input() else {
            self.mic_owner = None;
            return Level { name: "No microphone".into(), text: "No microphone is connected".into(), st: "off".into(), ..Default::default() };
        };
        let Some(mut cur) = audio::volume(dev.id, true) else {
            self.mic_owner = None;
            return Level { name: dev.name, text: "This microphone has no level control, so MicKeeper cannot change it".into(), st: "off".into(), ..Default::default() };
        };
        let rule = if self.config.auto {
            self.config.apps.iter().zip(live).find(|(a, l)| a.mic && l.on_mic).map(|(a, _)| a.clone())
        } else {
            None
        };
        match &rule {
            Some(a) => {
                let fresh = self.mic_owner.as_deref() != Some(a.bundle_id.as_str());
                if fresh && self.mic_owner.is_none() {
                    self.mic_before = Some(cur);
                }
                if fresh || cur.abs_diff(a.mic_level) >= 2 {
                    audio::set_volume(dev.id, true, a.mic_level);
                    let quiet = !fresh && self.mic_logged.is_some_and(|t| t.elapsed() < Duration::from_secs(60));
                    if !quiet {
                        let why = if fresh { format!("{} started using the microphone", a.name) } else { format!("Level moved, set back for {}", a.name) };
                        self.log(&dev.name, cur, a.mic_level, why);
                        self.mic_logged = Some(Instant::now());
                    }
                    cur = audio::volume(dev.id, true).unwrap_or(a.mic_level);
                }
                self.mic_owner = Some(a.bundle_id.clone());
            }
            None => {
                if let Some(owner) = self.mic_owner.take() {
                    if let Some(prev) = self.mic_before.take() {
                        audio::set_volume(dev.id, true, prev);
                        let name = self.config.apps.iter().find(|a| a.bundle_id == owner).map_or("The app".to_string(), |a| a.name.clone());
                        self.log(&dev.name, cur, prev, format!("{name} stopped using the microphone"));
                        cur = audio::volume(dev.id, true).unwrap_or(prev);
                    }
                }
            }
        }
        let idle = self.config.apps.iter().zip(live).find(|(a, l)| a.mic && l.running).map(|(a, _)| a.name.clone());
        let (st, text) = match (&rule, self.config.auto) {
            (Some(a), _) => ("active", format!("Kept at {}% while {} is using the microphone", a.mic_level, a.name)),
            (None, false) => ("paused", "Automation is paused. The level stays where you set it.".into()),
            (None, true) => match idle {
                Some(n) => ("off", format!("Not touched. {n} is open but not using the microphone")),
                None => ("off", "No app with a microphone rule is using the microphone".into()),
            },
        };
        Level { name: dev.name, vol: cur, st: st.into(), text, available: true }
    }

    fn tick_sound(&mut self, now: u32, live: &[AppLive]) -> (String, Level) {
        let Some(dev) = audio::default_output() else {
            self.last_key = None;
            return (String::new(), Level { name: "No output device".into(), text: "No output device is connected".into(), st: "off".into(), ..Default::default() });
        };
        if !self.config.devices.iter().any(|d| d.id == dev.uid) {
            let fixed = audio::volume(dev.id, false).unwrap_or(40);
            self.config.devices.push(Device { id: dev.uid.clone(), name: dev.name.clone(), kind: dev.kind.clone(), mode: "off".into(), fixed, limit: 100 });
            self.save();
        }
        let mut d = self.config.devices.iter().find(|d| d.id == dev.uid).cloned().unwrap_or_default();
        let Some(mut cur) = audio::volume(dev.id, false) else {
            self.last_key = None;
            return (dev.uid, Level { name: dev.name, text: "This output has no volume control, so MicKeeper cannot change it".into(), st: "off".into(), ..Default::default() });
        };

        // Hearing care: count loud listening, and hold the volume down once today's allowance is used.
        let h = self.config.hearing.clone();
        if self.loud_day != today() {
            self.loud_day = today();
            self.loud_seconds = 0.0;
        }
        let dt = self.loud_tick.replace(Instant::now()).map_or(0.0, |t| t.elapsed().as_secs_f64().min(2.0));
        let applies = h.enabled && (dev.headphones || !h.headphones_only);
        let counting = applies && cur > h.threshold && audio::is_running(dev.id);
        if counting {
            self.loud_seconds += dt;
        }
        let loud_minutes = (self.loud_seconds / 60.0) as u32;
        if loud_minutes != self.loud_saved {
            self.loud_saved = loud_minutes;
            let _ = std::fs::write(self.file.with_file_name("hearing.json"), format!("[{},{:.0}]", self.loud_day, self.loud_seconds));
        }
        let protecting = applies && loud_minutes >= h.minutes;
        if protecting && !self.hearing_live.active {
            self.log(&dev.name, cur, cur.min(h.lower_to), format!("Hearing care: {} minutes of loud listening today", h.minutes));
        }
        self.hearing_live = HearingLive { loud_minutes, counting, active: protecting, applies };
        if protecting {
            d.limit = d.limit.min(h.lower_to);
        }

        // The ceiling applies whatever else is going on.
        if (self.config.cap_keys || protecting) && cur > d.limit + 1 {
            audio::set_volume(dev.id, false, d.limit);
            if !protecting {
                self.log(&dev.name, cur, d.limit, "Volume stopped at the limit".into());
            }
            cur = audio::volume(dev.id, false).unwrap_or(d.limit);
            self.last_seen = Some(cur);
        }

        let app = self.config.apps.iter().zip(live).find(|(a, l)| a.sound && l.running).map(|(a, _)| a.clone());
        let blocks = block_at(&self.config.blocks, now);
        // (kind, target, text, why for the history)
        let (kind, target, mut text, why): (&str, Option<u32>, String, String) = if !self.config.auto {
            ("paused", None, "Automation is paused. The volume stays where you set it.".into(), String::new())
        } else if let Some(h) = self.hold {
            ("held", Some(h), "Held by you until you release it".into(), "Held by you".into())
        } else if let Some(a) = &app {
            ("app", Some(a.sound_level), format!("Mac volume set by {} while it is open", a.name), format!("{} is open", a.name))
        } else if d.mode == "fixed" {
            ("fixed", Some(d.fixed), "Fixed volume for this device".into(), "Set to its fixed volume".into())
        } else if d.mode == "schedule" && blocks.is_some() {
            let (b, n) = blocks.clone().unwrap();
            ("schedule", Some(b.vol), format!("Set by {}, {} to {}", b.name, hm(b.start), hm(n.start)), format!("{} started", b.name))
        } else {
            ("off", None, "MicKeeper leaves this device unchanged".into(), String::new())
        };
        let mut target = target.map(|t| t.min(d.limit));
        let key = format!("{}|{}|{:?}|{}", dev.uid, kind, target, why);

        if self.last_key.as_deref() != Some(key.as_str()) {
            if kind == "app" && self.last_kind != "app" {
                self.sound_before_app = Some(cur);
            }
            let mut why = why;
            if kind == "off" && self.last_kind == "app" && self.last_uid == dev.uid {
                target = self.sound_before_app.take().map(|t| t.min(d.limit));
                why = "The app closed, volume put back".into();
            } else if self.last_uid != dev.uid && !self.last_uid.is_empty() {
                why = match kind {
                    "schedule" => "Connected, following the schedule".into(),
                    "fixed" => "Connected, set to its fixed volume".into(),
                    _ => why,
                };
            }
            if kind != "app" {
                self.sound_before_app = None;
            }
            if let Some(t) = target {
                if cur != t {
                    audio::set_volume(dev.id, false, t);
                    self.log(&dev.name, cur, t, why);
                    cur = audio::volume(dev.id, false).unwrap_or(t);
                }
            }
            self.overridden = false;
            self.last_key = Some(key);
            self.last_kind = kind.into();
            self.last_uid = dev.uid.clone();
        } else if kind == "held" {
            if let Some(t) = target {
                if cur.abs_diff(t) >= 2 {
                    audio::set_volume(dev.id, false, t);
                    cur = audio::volume(dev.id, false).unwrap_or(t);
                }
            }
        } else if matches!(kind, "app" | "fixed" | "schedule") && self.last_seen.is_some_and(|s| s != cur) {
            self.overridden = true; // changed from outside, for example with the volume keys
        }
        self.last_seen = Some(cur);

        let mut st = match kind {
            "paused" => "paused",
            "held" => "held",
            "off" => "off",
            "fixed" => "fixed",
            _ => "active",
        };
        if self.overridden && matches!(kind, "app" | "fixed" | "schedule") {
            st = "override";
            text = match (kind, &blocks) {
                ("schedule", Some((_, n))) => format!("Changed by you. {} takes over at {}", n.name, hm(n.start)),
                ("app", _) => "Changed by you. Resets when the app is opened again".into(),
                _ => "Changed by you. Resets when this device reconnects".into(),
            };
        } else if target.is_some_and(|t| t == d.limit) && d.limit < 100 && matches!(kind, "app" | "fixed" | "schedule") && cur >= d.limit.saturating_sub(1) {
            text.push_str(&format!(". Capped by the {}% limit", d.limit));
        }
        if protecting {
            text = format!("Lowered to {}% to protect your hearing. Resets tomorrow", d.limit);
        }
        (dev.uid, Level { name: dev.name, vol: cur, st: st.into(), text, available: true })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Installed {
    pub name: String,
    pub bundle_id: String,
    pub path: String,
}

/// Apps found in the usual Applications folders.
pub fn installed_apps() -> Vec<Installed> {
    let mut roots = vec![PathBuf::from("/Applications"), PathBuf::from("/System/Applications")];
    if let Some(home) = std::env::var_os("HOME") {
        roots.push(PathBuf::from(home).join("Applications"));
    }
    let mut dirs = roots.clone();
    for r in &roots {
        if let Ok(rd) = std::fs::read_dir(r) {
            dirs.extend(rd.flatten().map(|e| e.path()).filter(|p| p.is_dir() && p.extension().is_none_or(|x| x != "app")));
        }
    }
    let mut out: Vec<Installed> = vec![];
    for dir in dirs {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for p in rd.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "app")) {
            let Ok(info) = plist::Value::from_file(p.join("Contents/Info.plist")) else { continue };
            let Some(dict) = info.as_dictionary() else { continue };
            let s = |k: &str| dict.get(k).and_then(|v| v.as_string()).map(str::to_string).filter(|s| !s.is_empty());
            let Some(bundle_id) = s("CFBundleIdentifier") else { continue };
            let name = p.file_stem().map(|n| n.to_string_lossy().into_owned()).or_else(|| s("CFBundleName")).unwrap_or_else(|| bundle_id.clone());
            if !out.iter().any(|a| a.bundle_id == bundle_id) {
                out.push(Installed { name, bundle_id, path: p.to_string_lossy().into_owned() });
            }
        }
    }
    out.sort_by_key(|a| a.name.to_lowercase());
    out
}
