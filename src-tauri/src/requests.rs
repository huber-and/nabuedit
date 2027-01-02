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

//! What the app is asked to show from outside: files from the system, comparisons from the terminal, and more from an
//! AI assistant.
//!
//! The system can only hand files to the running app. So anything beyond a plain file is written to a small request
//! file in the exchange folder, and that file is handed over. The app deletes it as soon as it has read it.

use std::fs;
use std::io::{Error, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::thread::sleep;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::cli;

const EXTENSION: &str = "request";
/// Longer than any command waits for the app.
const LEFT_BEHIND: Duration = Duration::from_secs(300);

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum OpenRequest {
    Open {
        source: Source,
        #[serde(skip_serializing_if = "Option::is_none")]
        line: Option<u32>,
    },
    Compare {
        left: Source,
        right: Source,
        /// Released once the comparison is closed, see `cli::release_waiters`.
        #[serde(skip_serializing_if = "Option::is_none")]
        token: Option<String>,
    },
    Log {
        source: Source,
        /// Everything as typed into the filter bar. The page knows how to read it.
        at: String,
        from: String,
        to: String,
        level: String,
        query: String,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    Path(PathBuf),
    Text {
        title: String,
        text: String,
    },
    Kube(InCluster),
    /// Lines that the terminal command passes on as they come, see `stream.rs`. Only for a log.
    Stream {
        title: String,
        address: String,
    },
}

/// An object, and where the cluster is described.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct InCluster {
    #[serde(flatten)]
    pub object: KubeSource,
    /// Only if it is not the one of the settings. An assistant cannot choose it, since a kubeconfig names programs to start.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kubeconfig: Option<String>,
}

impl From<KubeSource> for InCluster {
    fn from(object: KubeSource) -> Self {
        Self {
            object,
            kubeconfig: None,
        }
    }
}

/// The same as `KubeSource` in `src/kube/kube-text.ts`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all_fields = "camelCase")]
pub enum KubeSource {
    ConfigMap {
        context: String,
        namespace: String,
        name: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        key: Option<String>,
    },
    Secret {
        context: String,
        namespace: String,
        name: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        key: Option<String>,
    },
    Pod {
        context: String,
        namespace: String,
        name: String,
        container: String,
        previous: bool,
    },
    Deployment {
        context: String,
        namespace: String,
        name: String,
        selector: String,
        several_containers: bool,
    },
    StatefulSet {
        context: String,
        namespace: String,
        name: String,
        selector: String,
        several_containers: bool,
    },
    DaemonSet {
        context: String,
        namespace: String,
        name: String,
        selector: String,
        several_containers: bool,
    },
}

impl OpenRequest {
    pub fn file(path: PathBuf) -> Self {
        Self::Open {
            source: Source::Path(path),
            line: None,
        }
    }

    /// The files the page needs access to.
    pub fn paths(&self) -> Vec<&Path> {
        self.sources()
            .into_iter()
            .filter_map(|source| match source {
                Source::Path(path) => Some(path.as_path()),
                _ => None,
            })
            .collect()
    }

    /// The kubeconfigs the page needs for the objects.
    pub fn kubeconfigs(&self) -> Vec<&str> {
        self.sources()
            .into_iter()
            .filter_map(|source| match source {
                Source::Kube(object) => object.kubeconfig.as_deref(),
                _ => None,
            })
            .collect()
    }

    fn sources(&self) -> Vec<&Source> {
        match self {
            Self::Open { source, .. } | Self::Log { source, .. } => vec![source],
            Self::Compare { left, right, .. } => vec![left, right],
        }
    }

    /// Where a command waits with the lines of a log.
    pub fn stream(&self) -> Option<&str> {
        match self {
            Self::Log {
                source: Source::Stream { address, .. },
                ..
            } => Some(address),
            _ => None,
        }
    }
}

/// Turns what the system handed over into requests. A request file is used up by this.
pub fn resolve(path: PathBuf) -> Option<OpenRequest> {
    resolve_in(&cli::exchange_dir(), path)
}

/// Only files in the exchange folder count as requests. Elsewhere the extension means nothing.
fn resolve_in(folder: &Path, path: PathBuf) -> Option<OpenRequest> {
    let is_request = path.extension().is_some_and(|it| it == EXTENSION)
        && match (
            path.parent().map(fs::canonicalize),
            fs::canonicalize(folder),
        ) {
            (Some(Ok(parent)), Ok(folder)) => parent == folder,
            _ => false,
        };
    if !is_request {
        return Some(OpenRequest::file(path));
    }
    // Somebody else could have put the request there.
    cli::make_private(folder).ok()?;
    let content = fs::read(&path);
    let _ = fs::remove_file(&path);
    serde_json::from_slice(&content.ok()?).ok()
}

/// Hands a request to the app, starts it if needed, and returns once the app has taken the request.
pub fn deliver(request: &OpenRequest) -> std::io::Result<()> {
    let file = store(&cli::exchange_dir(), request)?;
    let result = cli::launch(std::slice::from_ref(&file)).and_then(|()| {
        let end = Instant::now() + cli::START_TIMEOUT;
        while file.exists() {
            if Instant::now() > end {
                return Err(Error::other("NabuEdit did not answer"));
            }
            sleep(Duration::from_millis(50));
        }
        Ok(())
    });
    if result.is_err() {
        let _ = fs::remove_file(file);
    }
    result
}

fn store(folder: &Path, request: &OpenRequest) -> std::io::Result<PathBuf> {
    static COUNT: AtomicU32 = AtomicU32::new(0);
    cli::make_private(folder)?;
    let number = COUNT.fetch_add(1, Ordering::Relaxed);
    let file = folder.join(format!("{}-{number}.{EXTENSION}", std::process::id()));
    // Left by an earlier process with the same number.
    let _ = fs::remove_file(&file);
    let mut options = fs::File::options();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // It may hold text that is not meant for others.
        options.mode(0o600);
    }
    options
        .open(&file)?
        .write_all(&serde_json::to_vec(request)?)?;
    Ok(file)
}

/// Removes requests that nobody took, and sockets of commands that were killed before the app came. The one the app was started for is still needed.
pub fn clean_up() {
    for entry in fs::read_dir(cli::exchange_dir())
        .into_iter()
        .flatten()
        .flatten()
    {
        let path = entry.path();
        let age = entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|time| time.elapsed().ok());
        if path
            .extension()
            .is_some_and(|it| it == EXTENSION || it == "socket")
            && age.is_some_and(|age| age > LEFT_BEHIND)
        {
            let _ = fs::remove_file(path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn folder(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("requests-{}-{name}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    #[test]
    fn takes_a_request_once() {
        let folder = folder("once");
        let request = OpenRequest::Compare {
            left: Source::Path("/ä b".into()),
            right: Source::Text {
                title: "Proposal".into(),
                text: "x\n".into(),
            },
            token: None,
        };
        let file = store(&folder, &request).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&file).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        assert_eq!(request.paths(), [Path::new("/ä b")]);
        assert_eq!(resolve_in(&folder, file.clone()), Some(request));
        assert!(!file.exists());
        assert_eq!(resolve_in(&folder, file), None);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn opens_files_elsewhere_as_they_are() {
        let (exchange, elsewhere) = (folder("exchange"), folder("elsewhere"));
        let file = elsewhere.join("x.request");
        fs::write(&file, r#"{"type":"open","source":{"path":"/etc/passwd"}}"#).unwrap();
        assert_eq!(
            resolve_in(&exchange, file.clone()),
            Some(OpenRequest::file(file.clone()))
        );
        assert!(file.exists());
        fs::remove_dir_all(exchange).unwrap();
        fs::remove_dir_all(elsewhere).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn keeps_the_exchange_folder_private() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let folder = folder("private");
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o777)).unwrap();
        let file = store(&folder, &OpenRequest::file("/a".into())).unwrap();
        let mode = fs::metadata(&folder).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o700);

        let link = folder.with_extension("link");
        symlink(&folder, &link).unwrap();
        assert!(store(&link, &OpenRequest::file("/a".into())).is_err());
        assert_eq!(resolve_in(&link, file.clone()), None);
        assert!(file.exists());
        fs::remove_file(link).unwrap();
        fs::remove_dir_all(folder).unwrap();
    }

    /// The page reads this form, see `OpenRequest` in `src/platform/backend.ts`.
    #[test]
    fn has_the_form_the_page_expects() {
        let object = KubeSource::Deployment {
            context: "test".into(),
            namespace: "default".into(),
            name: "shop".into(),
            selector: "app=shop".into(),
            several_containers: false,
        };
        let request = |source: InCluster| OpenRequest::Open {
            source: Source::Kube(source),
            line: None,
        };
        let mut expected = json!({ "type": "open", "source": { "kube": {
            "kind": "Deployment", "context": "test", "namespace": "default", "name": "shop",
            "selector": "app=shop", "severalContainers": false,
        } } });
        let plain = request(object.clone().into());
        assert_eq!(serde_json::to_value(plain).unwrap(), expected);

        let elsewhere = request(InCluster {
            object,
            kubeconfig: Some("/other".into()),
        });
        assert_eq!(elsewhere.kubeconfigs(), ["/other"]);
        expected["source"]["kube"]["kubeconfig"] = "/other".into();
        assert_eq!(serde_json::to_value(&elsewhere).unwrap(), expected);
        assert_eq!(
            serde_json::from_value::<OpenRequest>(expected).unwrap(),
            elsewhere
        );
    }
}
