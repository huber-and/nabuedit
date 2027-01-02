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

//! Lists pods and reads the logs of their containers, once or for as long as the page wants new lines.

use std::collections::HashMap;
use std::io::Read;
use std::process::Child;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::ipc::Channel;
use tauri::{AppHandle, State};

use crate::kube::{problem, read_all, reading, run, start, TIMEOUT};
use crate::kube_tools::{tools, Tools};

/// The running `kubectl logs --follow`, by the number the page gave them.
#[derive(Default)]
pub struct Follows(Mutex<HashMap<u32, Arc<Mutex<Child>>>>);

impl Follows {
    /// They would go on without the app.
    pub fn stop_all(&self) {
        for (_, child) in self.0.lock().unwrap().drain() {
            let _ = child.lock().unwrap().kill();
        }
    }
}

#[derive(serde::Deserialize)]
pub struct LogRequest {
    context: String,
    namespace: String,
    target: Target,
    /// At most this many lines, counted from the end.
    tail: u32,
    /// RFC 3339. The server ignores fractions of a second.
    since: Option<String>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum Target {
    Pod {
        name: String,
        container: String,
        /// The run before the last restart.
        previous: bool,
    },
    /// All containers of the pods with these labels.
    Selector(String),
}

/// Names, states and containers. The rest of a pod, such as its environment, is not passed on.
#[tauri::command(async)]
pub fn kube_pods(
    app: AppHandle,
    kubeconfig: Option<String>,
    context: String,
    namespace: String,
    selector: Option<String>,
) -> Result<Vec<Value>, String> {
    pods(&tools(&app, kubeconfig)?, &context, &namespace, selector)
}

pub fn pods(
    tools: &Tools,
    context: &str,
    namespace: &str,
    selector: Option<String>,
) -> Result<Vec<Value>, String> {
    let mut args = reading(context, Some(namespace), "pods", "--output=json");
    args.extend(selector.map(|selector| format!("--selector={selector}")));
    let pods = run(tools, &args, None, TIMEOUT)?;
    let pods: Value = serde_json::from_str(&pods).map_err(|error| error.to_string())?;
    Ok(list(&pods["items"]).map(pod).collect())
}

#[tauri::command(async)]
pub fn kube_deployments(
    app: AppHandle,
    kubeconfig: Option<String>,
    context: String,
    namespace: String,
) -> Result<Vec<Value>, String> {
    workloads(
        &tools(&app, kubeconfig)?,
        &context,
        &namespace,
        "deployments.apps",
    )
}

/// `resource` is `deployments.apps`, `statefulsets.apps` or `daemonsets.apps`.
pub fn workloads(
    tools: &Tools,
    context: &str,
    namespace: &str,
    resource: &str,
) -> Result<Vec<Value>, String> {
    let args = reading(context, Some(namespace), resource, "--output=json");
    let workloads = run(tools, &args, None, TIMEOUT)?;
    let workloads: Value = serde_json::from_str(&workloads).map_err(|error| error.to_string())?;
    Ok(list(&workloads["items"]).map(workload).collect())
}

/// The lines with their times in front.
#[tauri::command(async)]
pub fn kube_log(
    app: AppHandle,
    kubeconfig: Option<String>,
    request: LogRequest,
) -> Result<String, String> {
    let mut args = log_args(&request);
    args.push("--request-timeout=80s".into());
    run(&tools(&app, kubeconfig)?, &args, None, TIMEOUT)
}

/// Sends `{text}` with complete lines as they come, and `{end}` with a problem or null when kubectl ends.
#[tauri::command(async)]
pub fn kube_follow(
    follows: State<Follows>,
    app: AppHandle,
    kubeconfig: Option<String>,
    request: LogRequest,
    id: u32,
    channel: Channel<Value>,
) -> Result<(), String> {
    let mut args = log_args(&request);
    args.push("--follow".into());
    let (_, mut child) = start(&tools(&app, kubeconfig)?, &args, false)?;
    let stdout = child.stdout.take().unwrap();
    let stderr = read_all(child.stderr.take().unwrap());
    let child = Arc::new(Mutex::new(child));
    follows.0.lock().unwrap().insert(id, child.clone());
    thread::spawn(move || {
        send_lines(stdout, |text| channel.send(json!({ "text": text })).is_ok());
        // Not while holding the lock, which stopping needs as well.
        let status = loop {
            let status = child.lock().unwrap().try_wait();
            match status {
                Ok(None) => thread::sleep(Duration::from_millis(20)),
                other => break other,
            }
        };
        let stderr = stderr.join().unwrap_or_default();
        let end = match status {
            Ok(Some(status)) if status.success() => None,
            Err(error) => Some(error.to_string()),
            _ => Some(problem(&String::from_utf8_lossy(&stderr))),
        };
        let _ = channel.send(json!({ "end": end }));
    });
    Ok(())
}

#[tauri::command(async)]
pub fn kube_unfollow(follows: State<Follows>, id: u32) {
    if let Some(child) = follows.0.lock().unwrap().remove(&id) {
        let _ = child.lock().unwrap().kill();
    }
}

fn log_args(request: &LogRequest) -> Vec<String> {
    let mut args = vec![
        "logs".into(),
        format!("--context={}", request.context),
        format!("--namespace={}", request.namespace),
        format!("--tail={}", request.tail),
        "--timestamps".into(),
    ];
    match &request.target {
        Target::Pod {
            name,
            container,
            previous,
        } => {
            // The prefix keeps a name from being taken for an option.
            args.push(format!("pod/{name}"));
            args.push(format!("--container={container}"));
            args.extend(previous.then(|| "--previous".into()));
        }
        Target::Selector(selector) => args.extend([
            format!("--selector={selector}"),
            "--all-containers".into(),
            "--prefix".into(),
            "--max-log-requests=100".into(),
            // One container that does not run yet must not end the others.
            "--ignore-errors".into(),
        ]),
    }
    args.extend(
        request
            .since
            .as_ref()
            .map(|time| format!("--since-time={time}")),
    );
    args
}

/// Longer lines are broken, because something that never ends a line would fill the memory.
const MAX_LINE: usize = 4 * 1024 * 1024;

/// Cuts what arrives into complete lines, so that neither a line nor a character is torn apart.
#[derive(Default)]
pub struct Lines(Vec<u8>);

impl Lines {
    /// All lines that are complete by now.
    pub fn add(&mut self, piece: &[u8]) -> Option<String> {
        let start = self.0.len();
        self.0.extend_from_slice(piece);
        let Some(last) = piece.iter().rposition(|byte| *byte == b'\n') else {
            return (self.0.len() > MAX_LINE).then(|| self.cut());
        };
        let lines: Vec<u8> = self.0.drain(..=start + last).collect();
        Some(String::from_utf8_lossy(&lines).into_owned())
    }

    /// The start of a line that goes on for too long, as a line of its own.
    fn cut(&mut self) -> String {
        // Not within a character, which has up to three more bytes that begin with 10.
        let mut end = self.0.len();
        while end > self.0.len() - 4 && self.0[end - 1] & 0xc0 == 0x80 {
            end -= 1;
        }
        if self.0[end - 1] >= 0xc0 {
            end -= 1;
        }
        let start: Vec<u8> = self.0.drain(..end).collect();
        format!("{}\n", String::from_utf8_lossy(&start))
    }

    /// A last line without an end.
    pub fn rest(self) -> Option<String> {
        (!self.0.is_empty()).then(|| String::from_utf8_lossy(&self.0).into_owned())
    }
}

/// Passes on complete lines. Stops when `send` returns false.
fn send_lines(mut pipe: impl Read, send: impl Fn(String) -> bool) {
    let mut lines = Lines::default();
    let mut buffer = vec![0; 64 * 1024];
    loop {
        let count = pipe.read(&mut buffer).unwrap_or(0);
        if count == 0 {
            lines.rest().map(send);
            return;
        }
        if lines.add(&buffer[..count]).is_some_and(|text| !send(text)) {
            return;
        }
    }
}

fn list(value: &Value) -> std::slice::Iter<'_, Value> {
    value.as_array().map_or(&[][..], |list| list).iter()
}

fn pod(pod: &Value) -> Value {
    let status = &pod["status"];
    let statuses =
        || list(&status["initContainerStatuses"]).chain(list(&status["containerStatuses"]));
    let state_of = |name: &Value| statuses().find(|state| state["name"] == *name);
    let containers = |key: &str, init: bool| -> Vec<Value> {
        let describe = |container: &Value| {
            let state = state_of(&container["name"]);
            json!({
                "name": container["name"],
                "init": init,
                "restarts": state.map_or(0, |s| s["restartCount"].as_u64().unwrap_or(0)),
                "previous": state.is_some_and(|s| !s["lastState"]["terminated"].is_null()),
                "started": state.map(|s| &s["state"]["running"]["startedAt"]),
            })
        };
        list(&pod["spec"][key]).map(describe).collect()
    };
    // What keeps a container from running says more than the phase, such as CrashLoopBackOff.
    let waiting = statuses().find_map(|state| state["state"]["waiting"]["reason"].as_str());
    let state = if pod["metadata"]["deletionTimestamp"].is_string() {
        "Terminating"
    } else {
        waiting.or(status["phase"].as_str()).unwrap_or("Unknown")
    };
    let all = [
        containers("containers", false),
        containers("initContainers", true),
    ]
    .concat();
    json!({
        "name": pod["metadata"]["name"],
        "state": state,
        "containers": all,
    })
}

fn workload(workload: &Value) -> Value {
    let template = &workload["spec"]["template"]["spec"];
    let status = &workload["status"];
    // A daemon set has no replicas. It wants a pod on every node that fits.
    let ready = status["readyReplicas"]
        .as_u64()
        .or(status["numberReady"].as_u64());
    let wanted = workload["spec"]["replicas"]
        .as_u64()
        .or(status["desiredNumberScheduled"].as_u64());
    json!({
        "name": workload["metadata"]["name"],
        "ready": ready.unwrap_or(0),
        "wanted": wanted.unwrap_or(1),
        "selector": selector(&workload["spec"]["selector"]),
        "containers": list(&template["containers"]).len() + list(&template["initContainers"]).len(),
    })
}

/// In the form that kubectl takes.
fn selector(selector: &Value) -> String {
    let text = |value: &Value| value.as_str().unwrap_or_default().to_string();
    let labels = selector["matchLabels"].as_object();
    let labels = labels.into_iter().flatten();
    let labels = labels.map(|(key, value)| format!("{key}={}", text(value)));
    let expressions = list(&selector["matchExpressions"]).map(|expression| {
        let key = text(&expression["key"]);
        let values: Vec<String> = list(&expression["values"]).map(text).collect();
        match expression["operator"].as_str() {
            Some("In") => format!("{key} in ({})", values.join(",")),
            Some("NotIn") => format!("{key} notin ({})", values.join(",")),
            Some("DoesNotExist") => format!("!{key}"),
            _ => key,
        }
    });
    labels.chain(expressions).collect::<Vec<_>>().join(",")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn describes_a_pod_without_its_environment() {
        let raw = json!({
            "metadata": {"name": "shop-1"},
            "spec": {
                "initContainers": [{"name": "migrate"}],
                "containers": [{"name": "app", "env": [{"name": "PASSWORD", "value": "x"}]}, {"name": "proxy"}]
            },
            "status": {"phase": "Running", "containerStatuses": [
                {"name": "app", "restartCount": 3, "lastState": {"terminated": {"exitCode": 1}},
                 "state": {"waiting": {"reason": "CrashLoopBackOff"}}},
                {"name": "proxy", "restartCount": 0, "lastState": {}, "state": {"running": {"startedAt": "t"}}}
            ]}
        });
        let container = |name: &str, init, restarts, previous, started: Option<&str>| json!({"name": name, "init": init, "restarts": restarts, "previous": previous, "started": started});
        let expected = json!({"name": "shop-1", "state": "CrashLoopBackOff", "containers": [
            container("app", false, 3, true, None), container("proxy", false, 0, false, Some("t")), container("migrate", true, 0, false, None)
        ]});
        assert_eq!(pod(&raw), expected);
        assert_eq!(
            pod(&json!({"metadata": {"name": "x"}, "spec": {}}))["state"],
            "Unknown"
        );
    }

    #[test]
    fn asks_for_exactly_the_wanted_lines() {
        let request = |previous, since: Option<&str>| LogRequest {
            context: "c".into(),
            namespace: "n".into(),
            target: Target::Pod {
                name: "--follow".into(),
                container: "app".into(),
                previous,
            },
            tail: 10,
            since: since.map(Into::into),
        };
        let args = log_args(&request(true, None));
        assert!(args.contains(&"pod/--follow".into()));
        assert!(args.contains(&"--previous".into()) && args.contains(&"--tail=10".into()));
        let args = log_args(&request(false, Some("2026-12-16T10:00:00Z")));
        assert!(!args.contains(&"--previous".into()));
        assert_eq!(args.last().unwrap(), "--since-time=2026-12-16T10:00:00Z");
    }

    #[test]
    fn reads_what_the_page_asks_for() {
        let request = json!({"context": "c", "namespace": "n", "tail": 5, "since": null, "target": {"selector": "app=shop"}});
        let args = log_args(&serde_json::from_value(request).unwrap());
        assert!(args.contains(&"--selector=app=shop".into()) && args.contains(&"--prefix".into()));
        let pod = json!({"pod": {"name": "a", "container": "b", "previous": false}});
        assert!(serde_json::from_value::<Target>(pod).is_ok());
    }

    #[test]
    fn describes_a_workload() {
        let raw = json!({
            "metadata": {"name": "shop"},
            "spec": {"replicas": 3, "selector": {
                "matchLabels": {"app": "shop", "tier": "web"},
                "matchExpressions": [
                    {"key": "env", "operator": "In", "values": ["a", "b"]},
                    {"key": "x", "operator": "Exists"}, {"key": "y", "operator": "DoesNotExist"},
                    {"key": "z", "operator": "NotIn", "values": ["c"]}
                ]},
                "template": {"spec": {"containers": [{"name": "app"}, {"name": "proxy"}]}}
            },
            "status": {"readyReplicas": 2}
        });
        let expected = json!({"name": "shop", "ready": 2, "wanted": 3, "containers": 2,
            "selector": "app=shop,tier=web,env in (a,b),x,!y,z notin (c)"});
        assert_eq!(workload(&raw), expected);
        let daemon_set =
            workload(&json!({"status": {"numberReady": 0, "desiredNumberScheduled": 4}}));
        assert_eq!([&daemon_set["ready"], &daemon_set["wanted"]], [0, 4]);
    }

    /// Hands out the pieces one by one, as a pipe does.
    struct Pieces(Vec<&'static [u8]>);
    impl Read for Pieces {
        fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
            if self.0.is_empty() {
                return Ok(0);
            }
            let piece = self.0.remove(0);
            buffer[..piece.len()].copy_from_slice(piece);
            Ok(piece.len())
        }
    }

    #[test]
    fn breaks_a_line_without_an_end() {
        let mut lines = Lines::default();
        assert_eq!(lines.add(&vec![b'x'; MAX_LINE]), None);
        // The first byte of an ä stays for the next line.
        let broken = lines.add(b"y\xc3").unwrap();
        assert_eq!(broken.len(), MAX_LINE + 2);
        assert!(broken.ends_with("y\n"));
        assert_eq!(lines.add(b"\xa4\n").unwrap(), "\u{e4}\n");
    }

    #[test]
    fn sends_only_complete_lines() {
        let sent = RefCell::new(vec![]);
        let pieces = Pieces(vec![b"a\nb", b"\xc3", b"\xa4\nc\nd", b"e"]);
        send_lines(pieces, |text| {
            sent.borrow_mut().push(text);
            true
        });
        assert_eq!(*sent.borrow(), ["a\n", "b\u{e4}\nc\n", "de"]);
    }
}
