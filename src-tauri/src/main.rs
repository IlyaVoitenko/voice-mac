#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod audio;
mod engine;

use engine::{Config, Engine, Installed, Snapshot};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};

type Shared = Arc<Mutex<Engine>>;

struct Tray {
    icon: TrayIcon,
    mic: MenuItem<tauri::Wry>,
    sound: MenuItem<tauri::Wry>,
    pause: MenuItem<tauri::Wry>,
}

fn show_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// Send the current state to the window and the menu bar.
fn publish(app: &AppHandle, snap: &Snapshot) {
    let _ = app.emit("snapshot", snap);
    if let Some(t) = app.try_state::<Tray>() {
        let s = &snap.status;
        let line = |label: &str, l: &engine::Level| if l.available { format!("{label} {}%  ·  {}", l.vol, l.text) } else { format!("{label}: {}", l.text) };
        let _ = t.mic.set_text(line("Microphone", &s.mic));
        let _ = t.sound.set_text(line("Sound", &s.sound));
        let _ = t.pause.set_text(if snap.config.auto { "Pause Automation" } else { "Resume Automation" });
        let _ = t.icon.set_title(if s.mic.st == "active" { Some(format!("{}%", s.mic.vol)) } else { None });
        let _ = t.icon.set_visible(snap.config.prefs.menubar);
    }
}

fn tick_now(app: &AppHandle, shared: &Shared) -> Snapshot {
    let snap = {
        let mut e = shared.lock().unwrap();
        e.tick();
        e.snapshot()
    };
    publish(app, &snap);
    snap
}

#[tauri::command]
fn get_snapshot(shared: State<Shared>) -> Snapshot {
    shared.lock().unwrap().snapshot()
}

#[tauri::command]
fn set_config(app: AppHandle, shared: State<Shared>, config: Config) -> Snapshot {
    let login_changed = {
        let mut e = shared.lock().unwrap();
        let changed = e.config.prefs.login != config.prefs.login;
        e.set_config(config);
        changed
    };
    if login_changed {
        let want = shared.lock().unwrap().config.prefs.login;
        let auto = app.autolaunch();
        let _ = if want { auto.enable() } else { auto.disable() };
    }
    tick_now(&app, &shared)
}

#[tauri::command]
fn set_volume(app: AppHandle, shared: State<Shared>, target: String, value: u32) -> Snapshot {
    shared.lock().unwrap().user_volume(&target, value.min(100));
    tick_now(&app, &shared)
}

#[tauri::command]
fn set_hold(app: AppHandle, shared: State<Shared>, on: bool) -> Snapshot {
    shared.lock().unwrap().set_hold(on);
    tick_now(&app, &shared)
}

#[tauri::command]
fn clear_history(app: AppHandle, shared: State<Shared>) -> Snapshot {
    shared.lock().unwrap().clear_history();
    tick_now(&app, &shared)
}

#[tauri::command]
fn installed_apps() -> Vec<Installed> {
    engine::installed_apps()
}

fn toggle_auto(app: &AppHandle) {
    let shared = app.state::<Shared>().inner().clone();
    {
        let mut e = shared.lock().unwrap();
        let mut c = e.config.clone();
        c.auto = !c.auto;
        c.rev += 1;
        e.set_config(c);
    }
    tick_now(app, &shared);
}

fn build_tray(app: &AppHandle) -> tauri::Result<Tray> {
    let mic = MenuItem::with_id(app, "mic", "Microphone", false, None::<&str>)?;
    let sound = MenuItem::with_id(app, "sound", "Sound", false, None::<&str>)?;
    let pause = MenuItem::with_id(app, "pause", "Pause Automation", true, None::<&str>)?;
    let open = MenuItem::with_id(app, "open", "Open MicKeeper", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit MicKeeper", true, Some("cmd+q"))?;
    let menu = Menu::with_items(
        app,
        &[&mic, &sound, &PredefinedMenuItem::separator(app)?, &pause, &open, &PredefinedMenuItem::separator(app)?, &quit],
    )?;
    let icon = TrayIconBuilder::with_id("main")
        .icon(tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?)
        .icon_as_template(true)
        .tooltip("MicKeeper")
        .menu(&menu)
        .on_menu_event(|app, e| match e.id().as_ref() {
            "pause" => toggle_auto(app),
            "open" => show_window(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app)?;
    Ok(Tray { icon, mic, sound, pause })
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec!["--hidden"])))
        .invoke_handler(tauri::generate_handler![get_snapshot, set_config, set_volume, set_hold, clear_history, installed_apps])
        .setup(|app| {
            let handle = app.handle().clone();
            let file = app.path().app_config_dir()?.join("config.json");
            let mut engine = Engine::load(file);
            engine.config.prefs.login = handle.autolaunch().is_enabled().unwrap_or(false);
            let shared: Shared = Arc::new(Mutex::new(engine));
            app.manage(shared.clone());
            app.manage(build_tray(&handle)?);

            if !std::env::args().any(|a| a == "--hidden") {
                show_window(&handle);
            }

            // The watcher: a light pass a few times a second.
            std::thread::spawn(move || loop {
                let snap = {
                    let mut e = shared.lock().unwrap();
                    e.tick().then(|| e.snapshot())
                };
                if let Some(s) = snap {
                    if std::env::var_os("MICKEEPER_DEBUG").is_some() {
                        eprintln!("{}", serde_json::json!({ "mic": &s.status.mic, "sound": &s.status.sound, "apps": &s.status.apps, "devices": s.config.devices.len() }));
                    }
                    publish(&handle, &s);
                }
                std::thread::sleep(Duration::from_millis(400));
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let keep = window.state::<Shared>().lock().unwrap().config.prefs.background;
                if keep {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("MicKeeper failed to start")
        .run(|app, event| match event {
            RunEvent::Reopen { .. } => show_window(app),
            RunEvent::ExitRequested { api, code, .. } => {
                // Closing the last window should not quit while background mode is on.
                if code.is_none() && app.state::<Shared>().lock().unwrap().config.prefs.background {
                    api.prevent_exit();
                }
            }
            _ => {}
        });
}
