#[tauri::command]
fn get_autostart(app: tauri::AppHandle) -> bool {
    use tauri_plugin_autostart::ManagerExt;
    app.autostart_manager().is_enabled().unwrap_or(false)
}

#[tauri::command]
fn enable_autostart(app: tauri::AppHandle) {
    use tauri_plugin_autostart::ManagerExt;
    let _ = app.autostart_manager().enable();
}

#[tauri::command]
fn disable_autostart(app: tauri::AppHandle) {
    use tauri_plugin_autostart::ManagerExt;
    let _ = app.autostart_manager().disable();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .setup(|_app| {
            // 自启动时确保数据服务也在运行(端口占用则跳过)
            use std::net::TcpStream;
            if TcpStream::connect("127.0.0.1:17873").is_err() {
                let _ = std::process::Command::new("node")
                    .arg("D:/GitHub/cs2-live-overlay/server/server.mjs")
                    .env("PLAYWRIGHT_BROWSERS_PATH", "D:/Downloads/ms-playwright")
                    .spawn();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_autostart,
            enable_autostart,
            disable_autostart
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
