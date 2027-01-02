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

//! The `nabuedit` terminal command: `nabuedit --cli [--wait] [files]`, or with `--diff`, `--open` or `--log`.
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

use crate::mcp::{self, Cluster, Kind, KubeInput, LogInput};
use crate::requests::{self, OpenRequest, Source};
use crate::stream;

const USAGE: &str = "Usage: nabuedit [--wait] [file ...]
       nabuedit [--wait] --diff left right
       nabuedit --open target [--key name] [cluster]
       nabuedit --log target [--at time] [--level level] [--container name] [cluster]
       nabuedit --log - [--title title] [--at time] [--level level]
cluster: [--kubeconfig file] [--context name] [--namespace name]

  -d, --diff   compare two files
  -w, --wait   return only after the files or the comparison are closed in NabuEdit
  -o, --open   open secret/name or configmap/name of a cluster
      --key    only one entry of it, such as application.yaml
  -l, --log    show a log: a file, or pod/name, deployment/name, statefulset/name or daemonset/name of a cluster,
               or - for lines from the standard input, as they come. Returns once the tab is closed or the input ends
      --title  name of the tab for lines from the standard input
      --at     go to a time, such as 10:15, \"2026-12-17 10:15\" or -15m
      --level  hide entries below DEBUG, INFO, WARN or ERROR";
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

#[derive(Debug)]
enum Task {
    Help,
    Open {
        files: Vec<PathBuf>,
        wait: bool,
    },
    Compare {
        files: [PathBuf; 2],
        wait: bool,
    },
    Object(Box<KubeInput>, Option<String>),
    Log(Box<LogInput>, Option<String>),
    /// The title and how to show it.
    Stream(String, Box<LogInput>),
}

/// The task, or the exit code with what went wrong.
fn parse(args: impl Iterator<Item = String>) -> Result<Task, (i32, String)> {
    let args: Vec<String> = args.collect();
    let options = args.iter().take_while(|arg| *arg != "--");
    if options.clone().any(|arg| arg == "-l" || arg == "--log") {
        return parse_target(args, true);
    }
    if options.clone().any(|arg| arg == "-o" || arg == "--open") {
        return parse_target(args, false);
    }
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
            file => files.push(existing_file(file)?),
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

/// What belongs to `--log`, or otherwise to `--open`.
fn parse_target(args: Vec<String>, is_log: bool) -> Result<Task, (i32, String)> {
    let command = if is_log { "--log" } else { "--open" };
    let usage = |problem: String| (2, format!("{problem}\n{USAGE}"));
    let mut target = None;
    let mut log = LogInput::default();
    let mut place = KubeInput::default();
    let mut kubeconfig = None;
    let mut title = None;
    let mut is_stream = false;
    let mut only_target = false;
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        let (option, attached) = match arg.split_once('=') {
            Some((option, value)) if option.starts_with("--") => (option, Some(value.to_string())),
            _ => (arg.as_str(), None),
        };
        if only_target || !arg.starts_with('-') || (is_log && arg == "-") {
            is_stream |= !only_target && arg == "-";
            if target.replace(arg).is_some() {
                return Err(usage(format!("{command} takes one target")));
            }
            continue;
        }
        let field = match option {
            "--" => {
                only_target = true;
                continue;
            }
            "-h" | "--help" => return Ok(Task::Help),
            "-l" | "--log" if is_log && attached.is_none() => continue,
            "-o" | "--open" if !is_log && attached.is_none() => continue,
            "--at" if is_log => &mut log.at,
            "--title" if is_log => &mut title,
            "--key" if !is_log => &mut place.key,
            "--kubeconfig" => &mut kubeconfig,
            "--context" => &mut place.context,
            "--namespace" => &mut place.namespace,
            "--container" if is_log => &mut place.container,
            "--level" if is_log => {
                let level = attached.or_else(|| args.next()).unwrap_or_default();
                let known = serde_json::from_value(level.to_uppercase().into());
                log.level = Some(known.map_err(|_| usage(format!("unknown level \"{level}\"")))?);
                continue;
            }
            _ => return Err(usage(format!("{arg} does not go with {command}"))),
        };
        // A time may begin with a minus.
        let value = attached.or_else(|| args.next());
        *field = Some(value.ok_or_else(|| usage(format!("{option} needs a value")))?);
    }
    let target = target.ok_or_else(|| usage(format!("{command} needs a target")))?;
    let kubeconfig = kubeconfig
        .map(|file| existing_file(&file))
        .transpose()?
        .map(|file| file.to_string_lossy().into_owned());
    if !is_log {
        let (kind, name) = object(&target)
            .filter(|(kind, _)| kind.is_object())
            .ok_or_else(|| {
                usage(format!(
                    "{target} is neither secret/name nor configmap/name"
                ))
            })?;
        place.kind = kind;
        place.name = name;
        return Ok(Task::Object(Box::new(place), kubeconfig));
    }
    if title.is_some() && !is_stream {
        return Err(usage("--title only goes with --log -".into()));
    }
    if let Some((kind, name)) = object(&target).filter(|(kind, _)| !kind.is_object()) {
        place.kind = kind;
        place.name = name;
        log.kube = Some(place);
    } else if [
        &kubeconfig,
        &place.context,
        &place.namespace,
        &place.container,
    ]
    .iter()
    .any(|option| option.is_some())
    {
        return Err(usage(format!("{target} is not an object of a cluster")));
    } else if is_stream {
        return Ok(Task::Stream(title.unwrap_or_default(), Box::new(log)));
    } else {
        // `log_request` checks that it exists.
        let path = std::path::absolute(&target).map_err(|error| (1, error.to_string()))?;
        log.path = Some(path.to_string_lossy().into_owned());
    }
    Ok(Task::Log(Box::new(log), kubeconfig))
}

/// Absolute, because the app has another current folder.
fn existing_file(file: &str) -> Result<PathBuf, (i32, String)> {
    match std::path::absolute(file) {
        Ok(path) if path.is_file() => Ok(path),
        _ => Err((1, format!("{file}: no such file"))),
    }
}

/// `./pod/name` is a file.
fn object(target: &str) -> Option<(Kind, String)> {
    let (kind, name) = target.split_once('/')?;
    let kind = match kind.to_lowercase().as_str() {
        "secret" => Kind::Secret,
        "configmap" => Kind::ConfigMap,
        "pod" => Kind::Pod,
        "deployment" => Kind::Deployment,
        "statefulset" => Kind::StatefulSet,
        "daemonset" => Kind::DaemonSet,
        _ => return None,
    };
    (!name.is_empty() && !name.contains('/')).then(|| (kind, name.into()))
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
        Ok(Task::Object(input, kubeconfig)) => {
            show(kubeconfig, |cluster| mcp::object_request(*input, cluster))
        }
        Ok(Task::Log(input, kubeconfig)) => {
            show(kubeconfig, |cluster| mcp::log_request(*input, cluster))
        }
        Ok(Task::Stream(title, input)) => stream::serve(std::io::stdin(), |address| {
            requests::deliver(&mcp::shown_log(Source::Stream { title, address }, *input))
        }),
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

fn show(
    kubeconfig: Option<String>,
    request: impl FnOnce(&Cluster) -> Result<OpenRequest, String>,
) -> std::io::Result<()> {
    let cluster = Cluster::from_settings().with_kubeconfig(kubeconfig);
    requests::deliver(&request(&cluster).map_err(std::io::Error::other)?)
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
    #[cfg(windows)]
    keep_pipes();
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

/// The app would otherwise inherit the pipes this command was started with, and whoever reads or writes them would wait
/// for the app.
#[cfg(windows)]
fn keep_pipes() {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{SetHandleInformation, HANDLE_FLAG_INHERIT};
    for handle in [
        std::io::stdin().as_raw_handle(),
        std::io::stdout().as_raw_handle(),
        std::io::stderr().as_raw_handle(),
    ] {
        // SAFETY: only changes a flag. A handle that does not exist makes the call fail, which does no harm.
        unsafe { SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0) };
    }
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
        assert!(matches!(
            parsed(&["--wait", "--diff", left, right]),
            Ok(Task::Compare { files: found, wait: true }) if found == files
        ));
        assert!(matches!(
            parsed(&["--", left]),
            Ok(Task::Open { files, wait: false }) if files == [a.clone()]
        ));
        assert!(matches!(parsed(&["-h"]), Ok(Task::Help)));
        assert_eq!(parsed(&["--diff", left]).unwrap_err().0, 2);
        assert_eq!(parsed(&["--diff", left, right, left]).unwrap_err().0, 2);
        assert_eq!(parsed(&["--diff", left, left]).unwrap_err().0, 1);
        assert_eq!(parsed(&["--other"]).unwrap_err().0, 2);
        assert_eq!(parsed(&["/no/such/file"]).unwrap_err().0, 1);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn reads_which_object_to_open() {
        let config = std::env::temp_dir().join(format!("cli-config-{}", std::process::id()));
        fs::write(&config, "").unwrap();
        let config = config.to_str().unwrap();
        let args = [
            "--open",
            "secret/db",
            "--key=password",
            "--context",
            "c",
            "--kubeconfig",
            config,
        ];
        let Ok(Task::Object(input, kubeconfig)) = parsed(&args) else {
            panic!("no object");
        };
        assert_eq!((input.kind, input.name.as_str()), (Kind::Secret, "db"));
        assert_eq!(input.key.as_deref(), Some("password"));
        assert_eq!(input.context.as_deref(), Some("c"));
        assert_eq!(kubeconfig.as_deref(), Some(config));
        assert!(matches!(
            parsed(&["-o", "ConfigMap/app"]),
            Ok(Task::Object(input, None)) if input.kind == Kind::ConfigMap
        ));
        assert!(matches!(
            parsed(&["--log", "pod/a", "--kubeconfig", config]),
            Ok(Task::Log(_, Some(found))) if found == config
        ));
        fs::remove_file(config).unwrap();

        assert_eq!(parsed(&args).unwrap_err().0, 1);
        for wrong in [
            &["--open"][..],
            &["--open", "a.yaml"],
            &["--open", "pod/a"],
            &["--open", "secret/"],
            &["--open", "secret/a", "secret/b"],
            &["--open", "secret/a", "--at", "10:15"],
            &["--open", "secret/a", "--wait"],
            &["--log", "pod/a", "--key", "k"],
            &["--key", "k"],
        ] {
            assert_eq!(parsed(wrong).unwrap_err().0, 2, "{wrong:?}");
        }
    }

    #[test]
    fn reads_which_log_to_show() {
        let log = |args: &[&str]| match parsed(args) {
            Ok(Task::Log(input, _)) => input,
            other => panic!("{other:?}"),
        };
        let input = log(&[
            "--log",
            "deployment/shop",
            "--context=c",
            "--namespace",
            "n",
            "--at",
            "-90s",
            "--level",
            "warn",
        ]);
        let kube = input.kube.unwrap();
        assert_eq!((kube.kind, kube.name.as_str()), (Kind::Deployment, "shop"));
        assert_eq!(kube.context.as_deref(), Some("c"));
        assert_eq!(kube.namespace.as_deref(), Some("n"));
        assert_eq!(input.at.as_deref(), Some("-90s"));
        assert!(input.level.is_some() && input.path.is_none());
        for (target, kind) in [
            ("pod/a", Kind::Pod),
            ("StatefulSet/a", Kind::StatefulSet),
            ("daemonset/a", Kind::DaemonSet),
        ] {
            assert_eq!(log(&["-l", target]).kube.unwrap().kind, kind);
        }

        let Ok(Task::Stream(title, input)) = parsed(&[
            "--log",
            "-",
            "--title",
            "Test › shop",
            "--at",
            "-15m",
            "--level",
            "WARN",
        ]) else {
            panic!("no stream");
        };
        assert_eq!(
            (title.as_str(), input.at.as_deref()),
            ("Test › shop", Some("-15m"))
        );
        assert!(matches!(parsed(&["-l", "-"]), Ok(Task::Stream(title, _)) if title.is_empty()));
        // A file with this name.
        assert!(log(&["--log", "--", "-"]).path.unwrap().ends_with("-"));

        for file in ["./pod/a", "logs/app.log", "a.log"] {
            let input = log(&["--log", file]);
            assert!(input.kube.is_none());
            assert!(Path::new(&input.path.unwrap()).is_absolute());
        }
        assert!(log(&["--log", "--", "-a.log"]).path.is_some());

        for wrong in [
            &["--log"][..],
            &["--log", "a", "b"],
            &["--log", "a", "--at"],
            &["--log", "a", "--level", "loud"],
            &["--log", "a", "--context", "c"],
            &["--log", "a", "--wait"],
            &["--log", "--diff", "a", "b"],
            &["--at", "10:15", "a"],
            &["--log", "a", "--title", "t"],
            &["--log", "--", "-", "--title", "t"],
            &["--log", "-", "a"],
            &["--log", "-", "--context", "c"],
            &["--open", "-"],
        ] {
            assert_eq!(parsed(wrong).unwrap_err().0, 2, "{wrong:?}");
        }
    }
}
