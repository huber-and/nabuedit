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

//! `nabuedit --mcp`: lets an AI assistant show something to the user, over the Model Context Protocol on the standard
//! input and output.
//!
//! The assistant asks, the app shows. No content of a file, an object or a log goes back. The one thing the assistant
//! can read are names from a cluster, because it has to name what it wants to show. Nothing is ever changed.

use std::env;
use std::path::{Path, PathBuf};

use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{Implementation, ServerCapabilities, ServerConfig};
use rmcp::{schemars, tool, tool_handler, tool_router, ServerHandler, ServiceExt};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::cli::same_file;
use crate::kube_tools::Tools;
use crate::requests::{self, InCluster, KubeSource, OpenRequest, Source};
use crate::{kube, kube_logs};

/// Far more than a proposal needs, and little enough to pass through a file.
const MAX_TEXT: usize = 5 * 1024 * 1024;

const INSTRUCTIONS: &str = "Shows things to the user in the NabuEdit text editor on their computer: comparisons, files, \
logs, and ConfigMaps, Secrets and logs of Kubernetes. The tools only show. They return no content, and what the user does \
with it is not reported back. Use list_kubernetes to find names in a cluster.";

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
#[serde(deny_unknown_fields)]
pub struct KubeInput {
    /// Context of the kubeconfig. Default: the current one.
    pub context: Option<String>,
    /// Default: the namespace of the context.
    pub namespace: Option<String>,
    pub kind: Kind,
    pub name: String,
    /// One entry of a ConfigMap or Secret, such as application.yaml. Without it the whole object is shown.
    pub key: Option<String>,
    /// Container of a Pod. Only needed if it has several.
    pub container: Option<String>,
    /// For a Pod: the log of the run before the last restart, for example after a crash.
    #[serde(default)]
    previous: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize, schemars::JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
pub enum Kind {
    #[default]
    ConfigMap,
    Secret,
    Pod,
    Deployment,
    StatefulSet,
    DaemonSet,
}

impl Kind {
    /// Has entries. Everything else has a log.
    pub fn is_object(self) -> bool {
        matches!(self, Self::ConfigMap | Self::Secret)
    }
}

/// Exactly one of path, text and kube.
#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
#[serde(deny_unknown_fields)]
struct Side {
    /// Absolute path of a local file.
    path: Option<String>,
    /// Text that is in no file, such as a proposal. It is read-only for the user.
    text: Option<String>,
    /// Names the text for the user.
    title: Option<String>,
    /// A ConfigMap or Secret, or one entry of it.
    kube: Option<KubeInput>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
#[serde(deny_unknown_fields)]
struct CompareInput {
    left: Side,
    right: Side,
}

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
#[serde(deny_unknown_fields)]
struct OpenInput {
    /// Absolute path of a local file. Either this or kube.
    path: Option<String>,
    /// A ConfigMap or Secret, or one entry of it. Use show_log for logs.
    kube: Option<KubeInput>,
    /// Line to go to, counted from 1.
    line: Option<u32>,
}

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
#[serde(deny_unknown_fields)]
pub struct LogInput {
    /// Absolute path of a local log file. Either this or kube.
    pub path: Option<String>,
    /// A Pod, or a Deployment, StatefulSet or DaemonSet for the common log of all its pods.
    pub kube: Option<KubeInput>,
    /// Goes to the first entry at or after this time and keeps the whole log visible. Written as in the log, best with
    /// the date: "2026-12-17 10:15:30". Also "10:15", which takes the first day that fits, or "-15m", "-2h" back from now.
    pub at: Option<String>,
    /// Hides entries before this time. Same forms as "at".
    from: Option<String>,
    /// Hides entries after this time. "10:20" includes the whole minute.
    to: Option<String>,
    /// Hides entries below this level.
    pub level: Option<Level>,
    /// Shows only entries with this text. Ignores case. No regular expressions.
    query: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, schemars::JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
#[serde(rename_all = "UPPERCASE")]
pub enum Level {
    Debug,
    Info,
    Warn,
    Error,
}

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
#[serde(deny_unknown_fields)]
struct ListInput {
    /// Without kind: lists the contexts, or with a context its namespaces.
    context: Option<String>,
    namespace: Option<String>,
    /// What to list in the namespace.
    kind: Option<Kind>,
    /// Of a ConfigMap or Secret: lists the keys of its entries. Values are never returned.
    name: Option<String>,
}

#[derive(Clone)]
struct Server;

#[tool_router]
impl Server {
    #[tool(
        description = "Shows the user two texts side by side in NabuEdit with the differences marked. Each side is a local file, a text you pass, or a ConfigMap or Secret of a cluster. The user can copy differences into a local file and save it, so put your proposal on one side and the file on the other.",
        annotations(
            title = "Compare in NabuEdit",
            read_only_hint = false,
            destructive_hint = false,
            open_world_hint = false
        )
    )]
    async fn compare(&self, Parameters(input): Parameters<CompareInput>) -> Result<String, String> {
        blocking(move || {
            checked(input.left.path.as_deref())?;
            checked(input.right.path.as_deref())?;
            let request = compare_request(input, &Cluster::from_settings())?;
            show(&request)
        })
        .await
    }

    #[tool(
        description = "Opens a local file, or a ConfigMap or Secret of a cluster, as a tab in NabuEdit for the user to see, optionally at a line.",
        annotations(
            title = "Open in NabuEdit",
            read_only_hint = false,
            destructive_hint = false,
            open_world_hint = false
        )
    )]
    async fn open(&self, Parameters(input): Parameters<OpenInput>) -> Result<String, String> {
        blocking(move || {
            checked(input.path.as_deref())?;
            let source = Side {
                path: input.path,
                kube: input.kube,
                ..Side::default()
            };
            let source = object_source(source, &Cluster::from_settings())?;
            show(&OpenRequest::Open {
                source,
                line: input.line,
            })
        })
        .await
    }

    #[tool(
        description = "Shows the user a log in NabuEdit: a local file, a Pod, or all pods of a Deployment, StatefulSet or DaemonSet. Use \"at\" to go to a point in time with everything around it, and from, to, level and query to filter.",
        annotations(
            title = "Show a log in NabuEdit",
            read_only_hint = false,
            destructive_hint = false,
            open_world_hint = false
        )
    )]
    async fn show_log(&self, Parameters(input): Parameters<LogInput>) -> Result<String, String> {
        blocking(move || {
            checked(input.path.as_deref())?;
            if input.query.as_deref().is_some_and(is_pattern) {
                return Err("query takes plain text, not a regular expression".into());
            }
            show(&log_request(input, &Cluster::from_settings())?)
        })
        .await
    }

    #[tool(
        description = "Lists names in the Kubernetes clusters of the user's kubeconfig, to find what to show: contexts, namespaces, ConfigMaps, Secrets, Pods with their state and containers, Deployments, StatefulSets, DaemonSets, and the keys of a ConfigMap or Secret. Returns no values and no logs.",
        annotations(
            title = "List Kubernetes names",
            read_only_hint = true,
            open_world_hint = true
        )
    )]
    async fn list_kubernetes(
        &self,
        Parameters(input): Parameters<ListInput>,
    ) -> Result<String, String> {
        blocking(move || list(input, &Cluster::from_settings()).map(|names| names.to_string()))
            .await
    }
}

#[tool_handler]
impl ServerHandler for Server {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("nabuedit", env!("CARGO_PKG_VERSION")))
            .with_instructions(INSTRUCTIONS)
    }
}

/// Serves until the client closes the standard input.
pub fn run() -> i32 {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build();
    let result = runtime
        .map_err(|error| error.to_string())
        .and_then(|runtime| {
            runtime.block_on(async {
                let service = Server
                    .serve(rmcp::transport::stdio())
                    .await
                    .map_err(|error| error.to_string())?;
                service.waiting().await.map_err(|error| error.to_string())
            })
        });
    match result {
        Ok(_) => 0,
        Err(error) => {
            // The standard output belongs to the protocol.
            eprintln!("nabuedit: {error}");
            1
        }
    }
}

/// kubectl and waiting for the app would hold up the protocol.
async fn blocking(
    task: impl FnOnce() -> Result<String, String> + Send + 'static,
) -> Result<String, String> {
    tokio::task::spawn_blocking(task)
        .await
        .map_err(|error| error.to_string())?
}

fn show(request: &OpenRequest) -> Result<String, String> {
    requests::deliver(request).map_err(|error| error.to_string())?;
    Ok(format!(
        "Handed over to NabuEdit: {}. If it cannot be shown, NabuEdit tells the user.",
        describe(request)
    ))
}

fn describe(request: &OpenRequest) -> String {
    match request {
        OpenRequest::Open { source, .. } | OpenRequest::Log { source, .. } => name_of(source),
        OpenRequest::Compare { left, right, .. } => {
            format!("{} and {}", name_of(left), name_of(right))
        }
    }
}

/// Says which cluster was meant, because the assistant may have left it to the default.
fn name_of(source: &Source) -> String {
    let (kind, context, namespace, name, part) = match source {
        Source::Path(path) => return path.display().to_string(),
        Source::Text { title, .. } | Source::Stream { title, .. } => return format!("\"{title}\""),
        Source::Kube(source) => match &source.object {
            KubeSource::ConfigMap {
                context,
                namespace,
                name,
                key,
            } => ("ConfigMap", context, namespace, name, key.as_ref()),
            KubeSource::Secret {
                context,
                namespace,
                name,
                key,
            } => ("Secret", context, namespace, name, key.as_ref()),
            KubeSource::Pod {
                context,
                namespace,
                name,
                container,
                ..
            } => ("Pod", context, namespace, name, Some(container)),
            KubeSource::Deployment {
                context,
                namespace,
                name,
                ..
            } => ("Deployment", context, namespace, name, None),
            KubeSource::StatefulSet {
                context,
                namespace,
                name,
                ..
            } => ("StatefulSet", context, namespace, name, None),
            KubeSource::DaemonSet {
                context,
                namespace,
                name,
                ..
            } => ("DaemonSet", context, namespace, name, None),
        },
    };
    let part = part.map(|part| format!(" › {part}")).unwrap_or_default();
    let asks = if kind == "Secret" {
        " (NabuEdit asks the user first)"
    } else {
        ""
    };
    format!("{kind} {name}{part} in context {context}, namespace {namespace}{asks}")
}

fn compare_request(input: CompareInput, cluster: &Cluster) -> Result<OpenRequest, String> {
    let left = object_source(input.left, cluster).map_err(|error| format!("left: {error}"))?;
    let right = object_source(input.right, cluster).map_err(|error| format!("right: {error}"))?;
    let same = match (&left, &right) {
        (Source::Path(left), Source::Path(right)) => same_file(left, right),
        (left, right) => left == right,
    };
    if same {
        return Err("both sides are the same".into());
    }
    Ok(OpenRequest::Compare {
        left,
        right,
        token: None,
    })
}

/// What the filter bar takes for a regular expression, see `parseQuery` in `src/logs/log-filter.ts`. The user may use
/// one, but an unfortunate one stops the app, and the assistant must not be able to do that.
fn is_pattern(query: &str) -> bool {
    query
        .trim()
        .strip_prefix('/')
        .and_then(|rest| rest.strip_suffix("/i").or(rest.strip_suffix('/')))
        .is_some_and(|pattern| !pattern.is_empty())
}

pub fn log_request(mut input: LogInput, cluster: &Cluster) -> Result<OpenRequest, String> {
    let source = match (input.path.take(), input.kube.take()) {
        (Some(path), None) => Source::Path(file(&path)?),
        (None, Some(kube)) if !kube.kind.is_object() => Source::Kube(cluster.find(kube)?),
        (None, Some(_)) => return Err("a ConfigMap or Secret has no log".into()),
        _ => return Err("give either path or kube".into()),
    };
    Ok(shown_log(source, input))
}

/// Of the input, only how to show the log.
pub fn shown_log(source: Source, input: LogInput) -> OpenRequest {
    let level = input
        .level
        .map(|level| format!("{level:?}").to_uppercase())
        .unwrap_or_default();
    OpenRequest::Log {
        source,
        at: input.at.unwrap_or_default(),
        from: input.from.unwrap_or_default(),
        to: input.to.unwrap_or_default(),
        level,
        query: input.query.unwrap_or_default(),
    }
}

/// For the terminal. Files open without a request.
pub fn object_request(input: KubeInput, cluster: &Cluster) -> Result<OpenRequest, String> {
    Ok(OpenRequest::Open {
        source: Source::Kube(cluster.find(input)?),
        line: None,
    })
}

/// Anything but a log.
fn object_source(side: Side, cluster: &Cluster) -> Result<Source, String> {
    match (side.path, side.text, side.kube) {
        (Some(path), None, None) => file(&path).map(Source::Path),
        (None, Some(text), None) if text.len() > MAX_TEXT => {
            Err("the text is too long, write it to a file".into())
        }
        (None, Some(text), None) => Ok(Source::Text {
            title: side.title.unwrap_or_else(|| "Text".into()),
            text,
        }),
        (None, None, Some(kube)) if kube.kind.is_object() => cluster.find(kube).map(Source::Kube),
        (None, None, Some(_)) => Err("use show_log for a log".into()),
        _ => Err("give exactly one source".into()),
    }
}

/// Starts with two separators, as `\\\\server\\share` does, and the other spellings of Windows for what is no local path.
fn is_network_path(path: &Path) -> bool {
    let path = path.to_string_lossy();
    let mut chars = path.chars();
    let mut separator = || matches!(chars.next(), Some('/' | '\\'));
    separator() && separator()
}

/// For the assistant only.
fn checked(path: Option<&str>) -> Result<(), String> {
    // Windows signs in to the server as soon as somebody looks at the path, and the assistant may be misled.
    match path {
        Some(path) if cfg!(windows) && is_network_path(&kube::expand_home(path)) => {
            Err(format!("not a local path: {path}"))
        }
        _ => Ok(()),
    }
}

fn file(path: &str) -> Result<PathBuf, String> {
    let path = kube::expand_home(path);
    // The assistant and this process need not agree on the current folder.
    if !path.is_absolute() {
        return Err(format!("not an absolute path: {}", path.display()));
    }
    if !path.is_file() {
        return Err(format!("no such file: {}", path.display()));
    }
    Ok(path)
}

/// The tools the app uses as well, so that both see the same clusters.
#[derive(Default)]
pub struct Cluster {
    tools: Tools,
    /// The kubeconfig is not the one of the settings, so the app has to be told.
    elsewhere: bool,
}

impl Cluster {
    pub fn from_settings() -> Self {
        Self {
            tools: settings_file()
                .map(|file| Tools::in_file(&file))
                .unwrap_or_default(),
            elsewhere: false,
        }
    }

    pub fn with_kubeconfig(self, kubeconfig: Option<String>) -> Self {
        match kubeconfig {
            Some(kubeconfig) => Self {
                tools: Tools {
                    kubeconfig,
                    ..self.tools
                },
                elsewhere: true,
            },
            None => self,
        }
    }

    fn find(&self, input: KubeInput) -> Result<InCluster, String> {
        Ok(InCluster {
            object: self.resolve(input)?,
            kubeconfig: self.elsewhere.then(|| self.tools.kubeconfig.clone()),
        })
    }

    fn contexts(&self) -> Result<Value, String> {
        kube::contexts(&self.tools)
    }

    fn names(&self, context: &str, namespace: &str, kind: &str) -> Result<Vec<String>, String> {
        kube::names(&self.tools, context, namespace, kind)
    }

    fn pods(&self, context: &str, namespace: &str) -> Result<Vec<Value>, String> {
        kube_logs::pods(&self.tools, context, namespace, None)
    }

    fn workloads(&self, context: &str, namespace: &str, kind: Kind) -> Result<Vec<Value>, String> {
        let resource = format!("{kind:?}s.apps").to_lowercase();
        kube_logs::workloads(&self.tools, context, namespace, &resource)
    }

    /// Fills in the current context and its namespace.
    fn place(
        &self,
        context: Option<String>,
        namespace: Option<String>,
    ) -> Result<(String, String), String> {
        let config = self.contexts()?;
        let context = match context {
            Some(context) => context,
            None => config["current"]
                .as_str()
                .filter(|current| !current.is_empty())
                .ok_or("the kubeconfig has no current context, give one")?
                .into(),
        };
        let contexts = config["contexts"].as_array().cloned().unwrap_or_default();
        let known = contexts
            .iter()
            .find(|entry| entry["name"] == *context)
            .ok_or_else(|| missing("context", &context, &contexts))?;
        let namespace =
            namespace.unwrap_or_else(|| known["namespace"].as_str().unwrap_or("default").into());
        Ok((context, namespace))
    }

    /// Checks that the object exists and adds what the page needs to know about it.
    fn resolve(&self, input: KubeInput) -> Result<KubeSource, String> {
        let is_object = input.kind.is_object();
        if input.key.is_some() && !is_object {
            return Err("only a ConfigMap or Secret has a key".into());
        }
        if (input.container.is_some() || input.previous) && input.kind != Kind::Pod {
            return Err("container and previous are only for a Pod".into());
        }
        let (context, namespace) = self.place(input.context, input.namespace)?;
        let name = input.name;
        match input.kind {
            Kind::ConfigMap | Kind::Secret => {
                let kind = format!("{:?}", input.kind);
                // Only the names. The page reads the content, for a Secret after the user agreed.
                let names = self.names(&context, &namespace, &kind)?;
                if !names.contains(&name) {
                    let names: Vec<_> = names.iter().map(|name| json!({ "name": name })).collect();
                    return Err(missing(&kind, &name, &names));
                }
                let key = input.key;
                Ok(if input.kind == Kind::Secret {
                    KubeSource::Secret {
                        context,
                        namespace,
                        name,
                        key,
                    }
                } else {
                    KubeSource::ConfigMap {
                        context,
                        namespace,
                        name,
                        key,
                    }
                })
            }
            Kind::Pod => {
                let pods = self.pods(&context, &namespace)?;
                let pod = pods
                    .iter()
                    .find(|pod| pod["name"] == *name)
                    .ok_or_else(|| missing("Pod", &name, &pods))?;
                let container = container_of(pod, input.container)?;
                if input.previous && container["previous"] != true {
                    return Err(format!("{name} has no earlier run"));
                }
                Ok(KubeSource::Pod {
                    context,
                    namespace,
                    name,
                    container: container["name"].as_str().unwrap_or_default().into(),
                    previous: input.previous,
                })
            }
            Kind::Deployment | Kind::StatefulSet | Kind::DaemonSet => {
                let workloads = self.workloads(&context, &namespace, input.kind)?;
                let workload = workloads
                    .iter()
                    .find(|workload| workload["name"] == *name)
                    .ok_or_else(|| missing(&format!("{:?}", input.kind), &name, &workloads))?;
                let selector = workload["selector"].as_str().unwrap_or_default().into();
                let several_containers = workload["containers"].as_u64() > Some(1);
                Ok(match input.kind {
                    Kind::StatefulSet => KubeSource::StatefulSet {
                        context,
                        namespace,
                        name,
                        selector,
                        several_containers,
                    },
                    Kind::DaemonSet => KubeSource::DaemonSet {
                        context,
                        namespace,
                        name,
                        selector,
                        several_containers,
                    },
                    _ => KubeSource::Deployment {
                        context,
                        namespace,
                        name,
                        selector,
                        several_containers,
                    },
                })
            }
        }
    }
}

fn container_of(pod: &Value, wanted: Option<String>) -> Result<Value, String> {
    let all = pod["containers"].as_array().cloned().unwrap_or_default();
    if let Some(wanted) = wanted {
        let found = all.iter().find(|container| container["name"] == *wanted);
        return found
            .cloned()
            .ok_or_else(|| missing("container", &wanted, &all));
    }
    let main: Vec<_> = all
        .into_iter()
        .filter(|container| container["init"] != true)
        .collect();
    match main.as_slice() {
        [only] => Ok(only.clone()),
        _ => Err(format!(
            "the pod has several containers, give one of: {}",
            names_of(&main)
        )),
    }
}

fn missing(what: &str, name: &str, all: &[Value]) -> String {
    if all.is_empty() {
        return format!("no {what} {name}, there are none");
    }
    format!("no {what} {name}, there are: {}", names_of(all))
}

fn names_of(all: &[Value]) -> String {
    let names: Vec<_> = all
        .iter()
        .take(50)
        .filter_map(|entry| entry["name"].as_str())
        .collect();
    names.join(", ")
}

fn list(input: ListInput, cluster: &Cluster) -> Result<Value, String> {
    let Some(kind) = input.kind else {
        if input.name.is_some() || input.namespace.is_some() {
            return Err("give the kind as well".into());
        }
        return match input.context {
            None => cluster.contexts(),
            Some(context) => {
                let (context, _) = cluster.place(Some(context), None)?;
                let namespaces = kube::namespaces(&cluster.tools, &context)?;
                Ok(json!({ "context": context, "namespaces": namespaces }))
            }
        };
    };
    let (context, namespace) = cluster.place(input.context, input.namespace)?;
    let is_object = kind.is_object();
    let kind_name = format!("{kind:?}");
    if let Some(name) = input.name {
        if !is_object {
            return Err("only a ConfigMap or Secret has entries".into());
        }
        let object = kube::object(&cluster.tools, &context, &namespace, &kind_name, &name)?;
        let object: Value = serde_json::from_str(&object).map_err(|error| error.to_string())?;
        return Ok(
            json!({ "context": context, "namespace": namespace, "kind": kind_name, "name": name, "keys": keys(&object) }),
        );
    }
    let items = match kind {
        Kind::ConfigMap | Kind::Secret => json!(cluster.names(&context, &namespace, &kind_name)?),
        Kind::Pod => json!(cluster.pods(&context, &namespace)?),
        Kind::Deployment | Kind::StatefulSet | Kind::DaemonSet => {
            json!(cluster.workloads(&context, &namespace, kind)?)
        }
    };
    Ok(json!({ "context": context, "namespace": namespace, "kind": kind_name, "items": items }))
}

/// The names of the entries. Their values stay here.
fn keys(object: &Value) -> Vec<String> {
    ["data", "binaryData"]
        .iter()
        .filter_map(|part| object[part].as_object())
        .flat_map(|entries| entries.keys().cloned())
        .collect()
}

/// Where Tauri keeps the settings. There is no app here that could be asked.
fn settings_file() -> Option<PathBuf> {
    let folder = if cfg!(target_os = "macos") {
        env::home_dir()?.join("Library/Application Support")
    } else if cfg!(windows) {
        env::var_os("APPDATA")?.into()
    } else {
        env::home_dir()?.join(".config")
    };
    let identifier = Path::new("io.github.huber-and.nabuedit");
    Some(folder.join(identifier).join("settings.json"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stays_with_the_identifier_of_the_app() {
        let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let file = settings_file().unwrap();
        let folder = file.parent().unwrap().file_name().unwrap();
        assert_eq!(folder.to_str(), config["identifier"].as_str());
    }

    #[test]
    fn knows_what_an_assistant_must_not_name() {
        for path in [
            r"\\server\x",
            "//server/x",
            r"\/server\x",
            r"\\?\UNC\s\x",
            r"\\.\pipe\x",
        ] {
            assert!(is_network_path(Path::new(path)), "{path}");
        }
        for path in [r"C:\x", "/x", "x", ""] {
            assert!(!is_network_path(Path::new(path)), "{path}");
        }
        assert_eq!(checked(Some(r"\\server\x")).is_err(), cfg!(windows));
        for query in ["/(a+)+$/", "/x/i", " /x/ "] {
            assert!(is_pattern(query), "{query}");
        }
        for query in ["/", "//", "/api/orders", "a/b/", ""] {
            assert!(!is_pattern(query), "{query}");
        }
    }

    #[test]
    fn takes_exactly_one_source_that_exists() {
        let cluster = Cluster::default();
        let text = |text: &str| Side {
            text: Some(text.into()),
            ..Side::default()
        };
        let path = |path: &str| Side {
            path: Some(path.into()),
            ..Side::default()
        };
        let problem = |side| object_source(side, &cluster).unwrap_err();
        assert!(problem(Side::default()).contains("exactly one"));
        assert!(problem(Side {
            path: Some("/x".into()),
            ..text("x")
        })
        .contains("exactly one"));
        assert!(problem(path("x.txt")).contains("absolute"));
        // What is absolute depends on the system.
        let missing = env::temp_dir().join("nabuedit-no-such-file");
        assert!(problem(path(missing.to_str().unwrap())).contains("no such file"));
        assert!(problem(text(&"x".repeat(MAX_TEXT + 1))).contains("too long"));
        let same = CompareInput {
            left: text("x"),
            right: text("x"),
        };
        assert!(compare_request(same, &cluster).is_err());
    }

    #[cfg(unix)]
    mod with_a_script {
        use super::*;
        use std::fs;
        use std::os::unix::fs::PermissionsExt;

        /// Stands in for kubectl.
        fn cluster(name: &str) -> (Cluster, PathBuf) {
            let folder = env::temp_dir().join(format!("mcp-{}-{name}", std::process::id()));
            fs::create_dir_all(&folder).unwrap();
            let kubectl = folder.join("kubectl");
            let script = r#"#!/bin/sh
case "$*" in
  "config view"*) echo '{"current-context":"test","contexts":[{"name":"test","context":{"namespace":"shop"}},{"name":"prod","context":{}}]}';;
  "get namespaces"*) printf 'default Active\nshop Active\n';;
  "get secrets --no-headers"*) printf 'db Opaque 1 1d\n';;
  "get secrets/db"*) echo '{"kind":"Secret","data":{"password":"dG9wc2VjcmV0"}}';;
  "get configmaps --no-headers"*) printf 'app 1 1d\n';;
  "get pods"*) echo '{"items":[{"metadata":{"name":"one"},"spec":{"containers":[{"name":"app"}],"initContainers":[{"name":"init"}]}},{"metadata":{"name":"two"},"spec":{"containers":[{"name":"app"},{"name":"proxy"}]}}]}';;
  "get deployments.apps"*) echo '{"items":[{"metadata":{"name":"web"},"spec":{"selector":{"matchLabels":{"app":"web"}},"template":{"spec":{"containers":[{},{}]}}}}]}';;
  "get statefulsets.apps"*) echo '{"items":[{"metadata":{"name":"db"},"spec":{"selector":{"matchLabels":{"app":"db"}},"template":{"spec":{"containers":[{}]}}}}]}';;
  "get daemonsets.apps"*) echo '{"items":[{"metadata":{"name":"agent"},"spec":{"selector":{"matchLabels":{"app":"agent"}},"template":{"spec":{"containers":[{}]}}}}]}';;
  *) echo "unexpected: $*" >&2; exit 1;;
esac
"#;
            fs::write(&kubectl, script).unwrap();
            fs::set_permissions(&kubectl, fs::Permissions::from_mode(0o755)).unwrap();
            let cluster = Cluster {
                tools: Tools {
                    kubectl: kubectl.to_str().unwrap().into(),
                    ..Tools::default()
                },
                ..Cluster::default()
            };
            (cluster, folder)
        }

        fn input(kind: Kind, name: &str) -> KubeInput {
            KubeInput {
                kind,
                name: name.into(),
                ..KubeInput::default()
            }
        }

        #[test]
        fn completes_what_the_assistant_left_out() {
            let (cluster, folder) = cluster("resolve");
            assert_eq!(
                cluster.resolve(input(Kind::Pod, "one")),
                Ok(KubeSource::Pod {
                    context: "test".into(),
                    namespace: "shop".into(),
                    name: "one".into(),
                    container: "app".into(),
                    previous: false,
                })
            );
            assert_eq!(
                cluster.resolve(KubeInput {
                    context: Some("prod".into()),
                    ..input(Kind::Deployment, "web")
                }),
                Ok(KubeSource::Deployment {
                    context: "prod".into(),
                    namespace: "default".into(),
                    name: "web".into(),
                    selector: "app=web".into(),
                    several_containers: true,
                })
            );
            assert_eq!(
                cluster.resolve(input(Kind::StatefulSet, "db")),
                Ok(KubeSource::StatefulSet {
                    context: "test".into(),
                    namespace: "shop".into(),
                    name: "db".into(),
                    selector: "app=db".into(),
                    several_containers: false,
                })
            );
            assert_eq!(
                cluster.resolve(input(Kind::DaemonSet, "agent")),
                Ok(KubeSource::DaemonSet {
                    context: "test".into(),
                    namespace: "shop".into(),
                    name: "agent".into(),
                    selector: "app=agent".into(),
                    several_containers: false,
                })
            );
            assert_eq!(
                cluster.find(input(Kind::Secret, "db")).unwrap().kubeconfig,
                None
            );
            let problem = |input| cluster.resolve(input).unwrap_err();
            assert!(problem(input(Kind::StatefulSet, "web")).contains("no StatefulSet web"));
            assert!(problem(input(Kind::Pod, "two")).contains("app, proxy"));
            assert!(problem(input(Kind::Pod, "three")).contains("one, two"));
            assert!(problem(input(Kind::ConfigMap, "none")).contains("app"));
            assert!(problem(KubeInput {
                previous: true,
                ..input(Kind::Pod, "one")
            })
            .contains("no earlier run"));
            assert!(problem(KubeInput {
                context: Some("other".into()),
                ..input(Kind::Pod, "one")
            })
            .contains("test, prod"));
            fs::remove_dir_all(folder).unwrap();
        }

        #[test]
        fn tells_the_app_about_another_kubeconfig() {
            let (cluster, folder) = cluster("elsewhere");
            let config = folder.join("config");
            fs::write(&config, "").unwrap();
            let config = config.to_str().unwrap().to_string();
            let cluster = cluster.with_kubeconfig(Some(config.clone()));
            let entry = KubeInput {
                key: Some("password".into()),
                ..input(Kind::Secret, "db")
            };
            let expected = InCluster {
                object: KubeSource::Secret {
                    context: "test".into(),
                    namespace: "shop".into(),
                    name: "db".into(),
                    key: Some("password".into()),
                },
                kubeconfig: Some(config),
            };
            assert_eq!(
                object_request(entry, &cluster),
                Ok(OpenRequest::Open {
                    source: Source::Kube(expected),
                    line: None,
                })
            );
            fs::remove_dir_all(folder).unwrap();
        }

        #[test]
        fn lists_names_and_never_values() {
            let (cluster, folder) = cluster("list");
            let listed = |input| list(input, &cluster).unwrap();
            assert_eq!(listed(ListInput::default())["current"], "test");
            let namespaces = listed(ListInput {
                context: Some("prod".into()),
                ..ListInput::default()
            });
            assert_eq!(namespaces["namespaces"], json!(["default", "shop"]));
            let secret = listed(ListInput {
                kind: Some(Kind::Secret),
                name: Some("db".into()),
                ..ListInput::default()
            });
            assert_eq!(secret["keys"], json!(["password"]));
            assert!(!secret.to_string().contains("dG9wc2VjcmV0"));
            let pods = listed(ListInput {
                kind: Some(Kind::Pod),
                ..ListInput::default()
            });
            assert_eq!(pods["items"][1]["containers"][1]["name"], "proxy");
            fs::remove_dir_all(folder).unwrap();
        }
    }
}
