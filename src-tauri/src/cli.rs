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

//! The `nabuedit` terminal command: `nabuedit --cli [--wait] [files]` or `nabuedit --cli --diff left right`.
//!
//! It hands the files to the app and, with `--wait`, returns once their tabs or the comparison are closed. For that it
//! leaves a small file per path, or one for the comparison, that the app deletes. The app holds a lock while it runs, so the
//! command also returns when the app quits or crashes.

use std::borrow::Cow;
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread::sleep;
use std::time::{Duration, Instant};

use crate::requests::{self, OpenRequest, Source};

const USAGE: &str = "Usage: nabuedit [--wait] [file ...]
       nabuedit [--wait] --diff left right

  -d, --diff   compare two files
  -w, --wait   return only after the files or the comparison are closed in NabuEdit";
pub const START_TIMEOUT: Duration = Duration::from_secs(20);

pub fn exchange_dir() -> PathBuf {
    std::env::temp_dir().join("nabuedit-cli")
}

/// Creates the folder for this user alone. Fails if it belongs to somebody else, which can happen where `TMPDIR` is
/// shared: only the owner may change the permissions.
pub fn make_private(folder: &Path) -> std::io::Result<()> {
    fs::create_dir_all(folder)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if !fs::symlink_metadata(folder)?.is_dir() {
            return Err(std::io::Error::other("the exchange folder is a link"));
        }
        fs::set_permissions(folder, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

fn lock_file() -> std::io::Result<File> {
    make_private(&exchange_dir())?;
    File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(exchange_dir().join("app.lock"))
}

/// Holds the lock until the process ends.
pub fn announce_app() {
    std::thread::spawn(|| {
        if let Ok(file) = lock_file() {
            if file.lock().is_ok() {
                loop {
                    std::thread::park();
                }
            }
        }
    });
}

/// Lets every command waiting for `path` return.
pub fn release_waiters(path: &Path) {
    let wanted = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    for entry in fs::read_dir(exchange_dir()).into_iter().flatten().flatten() {
        let marker = entry.path();
        if marker
            .extension()
            .is_none_or(|extension| extension != "wait")
        {
            continue;
        }
        let Ok(content) = fs::read_to_string(&marker) else {
            continue;
        };
        let waiting = PathBuf::from(content);
        if fs::canonicalize(&waiting).unwrap_or(waiting) == wanted {
            let _ = fs::remove_file(marker);
        }
    }
}

#[derive(Debug, PartialEq)]
enum Task {
    Help,
    Open { files: Vec<PathBuf>, wait: bool },
    Compare { files: [PathBuf; 2], wait: bool },
}

/// The task, or the exit code with what went wrong.
fn parse(args: impl Iterator<Item = String>) -> Result<Task, (i32, String)> {
    let mut wait = false;
    let mut diff = false;
    let mut only_files = false;
    let mut files = Vec::new();
    for arg in args {
        match arg.as_str() {
            "--" if !only_files => only_files = true,
            "-w" | "--wait" if !only_files => wait = true,
            "-d" | "--diff" if !only_files => diff = true,
            "-h" | "--help" if !only_files => return Ok(Task::Help),
            option if option.starts_with('-') && !only_files => {
                return Err((2, format!("unknown option {option}\n{USAGE}")));
            }
            file => match std::path::absolute(file) {
                Ok(path) if path.is_file() => files.push(path),
                _ => return Err((1, format!("{file}: no such file"))),
            },
        }
    }
    if !diff {
        return Ok(Task::Open { files, wait });
    }
    let files: [PathBuf; 2] = files
        .try_into()
        .map_err(|_| (2, format!("--diff needs two files\n{USAGE}")))?;
    if same_file(&files[0], &files[1]) {
        return Err((1, "both sides are the same file".into()));
    }
    Ok(Task::Compare { files, wait })
}

pub fn same_file(a: &Path, b: &Path) -> bool {
    a == b || matches!((fs::canonicalize(a), fs::canonicalize(b)), (Ok(a), Ok(b)) if a == b)
}

pub fn run(args: impl Iterator<Item = String>) -> i32 {
    let result = match parse(args) {
        Ok(Task::Help) => {
            println!("{USAGE}");
            return 0;
        }
        Ok(Task::Open { files, wait }) => open(&files, wait),
        Ok(Task::Compare { files, wait }) => compare(files, wait),
        Err((code, problem)) => {
            eprintln!("nabuedit: {problem}");
            return code;
        }
    };
    match result {
        Ok(()) => 0,
        Err(error) => {
            eprintln!("nabuedit: {error}");
            1
        }
    }
}

fn open(files: &[PathBuf], wait: bool) -> std::io::Result<()> {
    let names: Vec<_> = files.iter().map(|file| file.to_string_lossy()).collect();
    waiting_for(if wait { &names } else { &[] }, || launch(files))
}

fn compare([left, right]: [PathBuf; 2], wait: bool) -> std::io::Result<()> {
    // Stands where a path stands otherwise. No absolute path begins like this.
    let token = wait.then(|| format!("compare:{}", std::process::id()));
    let request = OpenRequest::Compare {
        left: Source::Path(left),
        right: Source::Path(right),
        token: token.clone(),
    };
    let names: Vec<_> = token.into_iter().map(Into::into).collect();
    waiting_for(&names, || requests::deliver(&request))
}

/// Runs `start` and returns once the app has released all the names.
fn waiting_for(
    names: &[Cow<str>],
    start: impl FnOnce() -> std::io::Result<()>,
) -> std::io::Result<()> {
    let mut markers = Vec::new();
    if !names.is_empty() {
        make_private(&exchange_dir())?;
        for (index, name) in names.iter().enumerate() {
            let marker = exchange_dir().join(format!("{}-{index}.wait", std::process::id()));
            fs::write(&marker, name.as_bytes())?;
            markers.push(marker);
        }
    }
    let result = start().and_then(|()| wait_for(&markers));
    for marker in markers {
        let _ = fs::remove_file(marker);
    }
    result
}

#[cfg(target_os = "macos")]
pub fn launch(files: &[PathBuf]) -> std::io::Result<()> {
    let executable = fs::canonicalize(std::env::current_exe()?)?;
    let bundle = executable
        .ancestors()
        .find(|path| path.extension().is_some_and(|extension| extension == "app"))
        .ok_or_else(|| std::io::Error::other("not running from an app bundle"))?;
    let status = Command::new("/usr/bin/open")
        .arg("-a")
        .arg(bundle)
        .args(files)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .status()?;
    if status.success() {
        Ok(())
    } else {
        Err(std::io::Error::other("could not start the app"))
    }
}

#[cfg(not(target_os = "macos"))]
pub fn launch(files: &[PathBuf]) -> std::io::Result<()> {
    // A running instance takes over the files, see the single-instance plugin in main.rs.
    Command::new(std::env::current_exe()?)
        .args(files)
        // The app outlives this process and must not keep its pipes open.
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
}

fn wait_for(markers: &[PathBuf]) -> std::io::Result<()> {
    let started = Instant::now();
    let mut seen_running = false;
    while markers.iter().any(|marker| marker.exists()) {
        let app_is_running = lock_file()?.try_lock().is_err();
        seen_running |= app_is_running;
        if seen_running && !app_is_running {
            return Ok(());
        }
        if !seen_running && started.elapsed() > START_TIMEOUT {
            return Err(std::io::Error::other("the app did not start"));
        }
        sleep(Duration::from_millis(200));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parsed(args: &[&str]) -> Result<Task, (i32, String)> {
        parse(args.iter().map(ToString::to_string))
    }

    #[test]
    fn reads_the_arguments() {
        let folder = std::env::temp_dir().join(format!("cli-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let [a, b] = ["a", "-b"].map(|name| folder.join(name));
        for file in [&a, &b] {
            fs::write(file, "").unwrap();
        }
        let [left, right] = [&a, &b].map(|file| file.to_str().unwrap());
        let files = [a.clone(), b.clone()];
        assert_eq!(
            parsed(&["--wait", "--diff", left, right]),
            Ok(Task::Compare { files, wait: true })
        );
        assert_eq!(
            parsed(&["--", left]),
            Ok(Task::Open {
                files: vec![a.clone()],
                wait: false
            })
        );
        assert_eq!(parsed(&["-h"]), Ok(Task::Help));
        assert_eq!(parsed(&["--diff", left]).unwrap_err().0, 2);
        assert_eq!(parsed(&["--diff", left, right, left]).unwrap_err().0, 2);
        assert_eq!(parsed(&["--diff", left, left]).unwrap_err().0, 1);
        assert_eq!(parsed(&["--other"]).unwrap_err().0, 2);
        assert_eq!(parsed(&["/no/such/file"]).unwrap_err().0, 1);
        fs::remove_dir_all(folder).unwrap();
    }
}
