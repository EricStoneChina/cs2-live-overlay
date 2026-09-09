use std::{path::PathBuf, process::Child, sync::Mutex};
use tauri::Manager;

/// 持有数据服务子进程句柄;应用退出、状态被回收时杀掉子进程,
/// 避免残留的 node 进程占用 17873 端口与内存。
struct ServerProcess(Mutex<Option<Child>>);

impl Drop for ServerProcess {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.0.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

/// 定位数据服务脚本 server.mjs:
///   1. 优先读环境变量 `CS2L_SERVER_PATH`(用户显式指定绝对路径);
///   2. 否则按仓库目录布局相对 `CARGO_MANIFEST_DIR` 解析(`app/src-tauri` → `../../server/server.mjs`)。
///      这是编译期常量,开发/同仓库布局下可移植,不再硬编码 `D:/...` 绝对路径。
///      若要分发独立 exe,请改用 Tauri sidecar 或在打包时注入真实路径。
fn server_script() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("CS2L_SERVER_PATH") {
        if !p.trim().is_empty() {
            return Some(PathBuf::from(p));
        }
    }
    let p = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("server")
        .join("server.mjs");
    if p.exists() {
        Some(p)
    } else {
        None
    }
}

#[tauri::command]
fn get_autostart(app: tauri::AppHandle) -> bool {
    // autostart v2 的 ManagerExt trait 提供 autolaunch()(返回 AutoLaunchManager)
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
fn enable_autostart(app: tauri::AppHandle) {
    use tauri_plugin_autostart::ManagerExt;
    let _ = app.autolaunch().enable();
}

#[tauri::command]
fn disable_autostart(app: tauri::AppHandle) {
    use tauri_plugin_autostart::ManagerExt;
    let _ = app.autolaunch().disable();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .setup(|app| {
            // 自启动时确保数据服务也在运行(端口占用则跳过)。
            // PLAYWRIGHT_BROWSERS_PATH 不再硬编码:子进程继承当前环境变量。
            use std::net::TcpStream;
            if TcpStream::connect("127.0.0.1:17873").is_ok() {
                return Ok(());
            }
            match server_script() {
                Some(script) => match std::process::Command::new("node").arg(script).spawn() {
                    Ok(child) => {
                        // 句柄交给托管状态,应用退出时统一回收(见 Drop)
                        app.manage(ServerProcess(Mutex::new(Some(child))));
                    }
                    Err(e) => eprintln!("[cs2l] 数据服务(node)启动失败: {e}"),
                },
                None => eprintln!(
                    "[cs2l] 未找到 server/server.mjs,数据服务未随窗口启动;请设置环境变量 CS2L_SERVER_PATH"
                ),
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