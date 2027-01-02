// Copyright 2027 Andreas Huber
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

//! Which `kubectl` and which kubeconfig are used. Both can start programs, so the page cannot choose them: the backend
//! reads them from the settings itself, and asks the user with a dialog of the system before new ones are stored.

use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::sync::Mutex;

use serde_json::Value;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

/// Empty stands for the default.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Tools {
    pub kubectl: String,
    pub kubeconfig: String,
}

impl Tools {
    pub fn in_file(settings: &Path) -> Self {
        fs::read(settings).map_or_else(|_| Self::default(), |json| Self::in_settings(&json))
    }

    fn in_settings(json: &[u8]) -> Self {
        let json = json.strip_prefix(b"\xef\xbb\xbf").unwrap_or(json);
        let settings: Value = serde_json::from_slice(json).unwrap_or_default();
        let text = |key: &str| {
            settings[key]
                .as_str()
                .unwrap_or_default()
                .trim()
                .to_string()
        };
        Self {
            kubectl: text("kubectl"),
            kubeconfig: text("kubeconfig"),
        }
    }

    /// What is used instead of the current ones. Going back to the default needs no question.
    fn new_since<'a>(&'a self, current: &Self) -> Vec<(&'static str, &'a str)> {
        [
            ("kubectl", &self.kubectl, &current.kubectl),
            ("kubeconfig", &self.kubeconfig, &current.kubeconfig),
        ]
        .into_iter()
        .filter(|(_, new, old)| new != old && !new.is_empty())
        .map(|(name, new, _)| (name, new.as_str()))
        .collect()
    }
}

/// The kubeconfigs that objects came with, from the terminal or in a backup. The page can use these and no others.
#[derive(Default)]
pub struct Kubeconfigs(Mutex<HashSet<String>>);

impl Kubeconfigs {
    pub fn allow(&self, kubeconfig: &str) {
        self.0.lock().unwrap().insert(kubeconfig.into());
    }

    fn check(&self, kubeconfig: &str) -> Result<(), String> {
        if self.0.lock().unwrap().contains(kubeconfig) {
            Ok(())
        } else {
            Err(format!("no access to the kubeconfig {kubeconfig}"))
        }
    }
}

/// The tools for a call of the page. Without a kubeconfig, the one of the settings.
pub fn tools(app: &AppHandle, kubeconfig: Option<String>) -> Result<Tools, String> {
    let folder = app.path().app_config_dir();
    let folder = folder.map_err(|error| error.to_string())?;
    let mut tools = Tools::in_file(&folder.join("settings.json"));
    if let Some(kubeconfig) = kubeconfig {
        let known: State<Kubeconfigs> = app.state();
        known.check(&kubeconfig)?;
        tools.kubeconfig = kubeconfig;
    }
    Ok(tools)
}

/// Asks before settings are stored that would start something else. Must not run on the main thread.
pub fn confirm(app: &AppHandle, settings: &Path, bytes: &[u8], german: bool) -> Result<(), String> {
    let next = Tools::in_settings(bytes);
    let new = next.new_since(&Tools::in_file(settings));
    if new.is_empty() {
        return Ok(());
    }
    let list: Vec<String> = new
        .iter()
        .map(|(name, path)| format!("{name}: {path}"))
        .collect();
    let (title, text, yes, no) = if german {
        (
            "Zugriff auf Cluster",
            "NabuEdit verwendet künftig diese Dateien. Sie können Programme starten, also nur zustimmen, wenn du sie selbst eingestellt hast.",
            "Verwenden",
            "Abbrechen",
        )
    } else {
        (
            "Access to clusters",
            "NabuEdit will use these files from now on. They can start programs, so only agree if you have chosen them yourself.",
            "Use",
            "Cancel",
        )
    };
    let mut dialog = app
        .dialog()
        .message(format!("{text}\n\n{}", list.join("\n")))
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(yes.into(), no.into()));
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.parent(&window);
    }
    if dialog.blocking_show() {
        Ok(())
    } else {
        Err("the paths for kubectl were not confirmed".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asks_only_about_new_paths() {
        let old = Tools::in_settings(br#"{"kubectl":"/a","kubeconfig":""}"#);
        let asked = |json: &str| {
            let next = Tools::in_settings(json.as_bytes());
            let new = next.new_since(&old);
            new.iter()
                .map(|(name, path)| format!("{name}={path}"))
                .collect::<Vec<_>>()
        };
        assert!(asked(r#"{"kubectl":"/a","tabSize":2}"#).is_empty());
        assert!(asked("{}").is_empty());
        assert!(asked("no json").is_empty());
        assert_eq!(asked("\u{feff}{\"kubectl\":\"/b\"}"), ["kubectl=/b"]);
        assert_eq!(
            asked(r#"{"kubectl":"/a","kubeconfig":"/c"}"#),
            ["kubeconfig=/c"]
        );
    }

    #[test]
    fn knows_only_kubeconfigs_that_came_with_an_object() {
        let known = Kubeconfigs::default();
        known.allow("/other");
        assert!(known.check("/other").is_ok());
        assert!(known.check("/evil").is_err());
    }
}
