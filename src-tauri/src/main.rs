// Copyright 2026 Andreas Huber
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//      http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
//
// Author: Andreas Huber

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod cli;
mod kube;
mod kube_backups;
mod kube_logs;
mod kube_tools;
#[cfg(target_os = "macos")]
mod macos_quit;
mod mcp;
mod recent;
mod requests;
mod save;
mod sort_formats;
mod stream;

use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_fs::FsExt;

use requests::OpenRequest;

/// Mirrors whether quitting needs a question, about unsaved text or backups. Only the macOS quit handler reads it.
static UNSAVED: AtomicBool = AtomicBool::new(false);

/// What the app was asked to show and the page has not fetched yet.
#[derive(Default)]
struct OpenRequests(Mutex<Vec<OpenRequest>>);

#[tauri::command]
fn set_unsaved(unsaved: bool) {
    UNSAVED.store(unsaved, Ordering::Relaxed);
}

/// Hands over the requests and lets the page access exactly the files and kubeconfigs they name.
#[tauri::command]
fn take_open_requests(app: AppHandle, requests: State<OpenRequests>) -> Vec<OpenRequest> {
    let requests = std::mem::take(&mut *requests.0.lock().unwrap());
    for path in requests.iter().flat_map(OpenRequest::paths) {
        let _ = app.fs_scope().allow_file(path);
    }
    for kubeconfig in requests.iter().flat_map(OpenRequest::kubeconfigs) {
        app.state::<kube_tools::Kubeconfigs>().allow(kubeconfig);
    }
    requests
}

#[tauri::command]
fn release_waiters(path: PathBuf) {
    cli::release_waiters(&path);
}

/// Names of all installed font families.
#[tauri::command(async)]
fn font_families() -> BTreeSet<String> {
    let mut fonts = fontdb::Database::new();
    fonts.load_system_fonts();
    fonts
        .faces()
        .filter_map(|face| face.families.first())
        .map(|(name, _)| name.clone())
        // macOS hides its internal fonts behind a leading dot.
        .filter(|name| !name.starts_with('.'))
        .collect()
}

/// Starts the app again after an update. On Windows the installer does that.
#[tauri::command]
fn restart(app: AppHandle) {
    app.request_restart();
}

fn request_open(app: &AppHandle, paths: Vec<PathBuf>) {
    let requests: Vec<_> = paths.into_iter().filter_map(requests::resolve).collect();
    for address in requests.iter().filter_map(OpenRequest::stream) {
        app.state::<stream::Streams>().connect(address.into());
    }
    app.state::<OpenRequests>()
        .0
        .lock()
        .unwrap()
        .extend(requests);
    let _ = app.emit("open-requests", ());
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[cfg(not(target_os = "macos"))]
fn files_in(args: &[String], cwd: &std::path::Path) -> Vec<PathBuf> {
    args.iter()
        .skip(1)
        .map(|arg| cwd.join(arg))
        .filter(|path| path.is_file())
        .collect()
}

fn main() {
    let mut args = std::env::args().skip(1);
    match args.next().as_deref() {
        Some("--cli") => std::process::exit(cli::run(args)),
        Some("--mcp") => std::process::exit(mcp::run()),
        _ => (),
    }

    let builder = tauri::Builder::default();
    // macOS delivers files to the running app by itself. This plugin has to come first.
    #[cfg(not(target_os = "macos"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        request_open(app, files_in(&args, std::path::Path::new(&cwd)));
    }));

    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .manage(OpenRequests::default())
        .manage(recent::RecentFiles::default())
        .manage(kube_logs::Follows::default())
        .manage(kube_tools::Kubeconfigs::default())
        .manage(stream::Streams::default())
        .invoke_handler(tauri::generate_handler![
            set_unsaved,
            take_open_requests,
            release_waiters,
            stream::follow_stream,
            stream::read_on,
            stream::close_stream,
            font_families,
            restart,
            save::save_file,
            sort_formats::sort_formats,
            sort_formats::open_sort_formats,
            kube::kube_contexts,
            kube::kube_namespaces,
            kube::kube_names,
            kube::kube_object,
            kube::kube_write,
            kube_logs::kube_pods,
            kube_logs::kube_deployments,
            kube_logs::kube_log,
            kube_logs::kube_follow,
            kube_logs::kube_unfollow,
            kube_backups::kube_backups,
            kube_backups::kube_backup,
            kube_backups::delete_kube_backups,
            recent::recent_files,
            recent::remember_file,
            recent::clear_recent,
            recent::allow_recent
        ])
        .setup(|app| {
            cli::announce_app();
            requests::clean_up();
            #[cfg(target_os = "macos")]
            macos_quit::install(app.handle());
            #[cfg(not(target_os = "macos"))]
            request_open(
                app.handle(),
                files_in(
                    &std::env::args().collect::<Vec<_>>(),
                    &std::env::current_dir()?,
                ),
            );
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while starting NabuEdit")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                app.state::<kube_logs::Follows>().stop_all();
            }
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = event {
                let paths = urls.iter().filter_map(|url| url.to_file_path().ok());
                request_open(app, paths.collect());
            }
        });
}
