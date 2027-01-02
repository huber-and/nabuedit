# Security Policy

## Supported Versions

Security fixes go into the next release. There are no backports: only the
[latest release](https://github.com/huber-and/nabuedit/releases/latest) is supported. Installed apps are offered it if the
check for updates is on.

## Reporting a Vulnerability

Please report security issues **privately**, not as a public issue:

> **[Report a vulnerability](https://github.com/huber-and/nabuedit/security/advisories/new)**

Only the maintainer sees the report. It can become a published advisory once a fix is available.

It helps to name the version, the system, and what an attacker would gain. A proof of concept is welcome but not required.
Please leave real secrets out of it.

Expect an acknowledgement within 14 days and an honest assessment of when a fix can happen. This is a project of a single
maintainer without a support commitment, so say so if something is urgent for you.

Please do not disclose the issue before a fixed version is released, or before we agree that no fix is needed.

## Threat Model

NabuEdit is a local app. It opens no port and has no server. `nabuedit --log -` passes its lines to the app through
a connection that only the same user can use: a socket in a private folder, on Windows a named pipe. What needs protection are the user's files, the text in the
editor, which is often a secret, and the clusters the user can reach. The
[architecture decisions](https://huber-and.github.io/nabuedit/) give the reasons for what follows.

**Foreign content.** The page shows files, logs and cluster objects that others wrote. None of it may run as code. The content
security policy only allows scripts of the app itself. A way to run script in the page, or to make opening a document do more
than show it, is a security issue.

**Access to files.** The page may only access files the user chose: in a dialog, by dropping them, from the list of recent
files, or through the system, the terminal or an assistant. The backend decides this. A way for the page to read or write
any other file is a security issue.

**Text on the disk.** Text stays in memory until the user saves it. There are two exceptions. A text an assistant hands over
lies in a file in the temporary folder until the app has read it. Before a change in a cluster, the old object
is kept as a backup in the app's local data folder; **Secrets in it are not encrypted**. On macOS, both are readable only by the
user, on Windows they rely on the permissions of the user's own folders. Text that ends up anywhere else is a security issue.

**Clusters.** NabuEdit runs the installed `kubectl` with the user's own access. It writes single entries of ConfigMaps and
Secrets, and only after the user has seen the difference and agreed. Values are passed through the standard input, never as
arguments. A write without that consent, or to another object than the one shown, is a security issue. The page cannot choose
which `kubectl` or kubeconfig is used: the backend asks the user before it stores a new path. A way around that is a security issue.

**AI assistants.** With `--mcp`, NabuEdit is a server for a program the user has set up, over the standard input and output. An
assistant may be misled by what it reads, so it is not trusted: it can show things, but gets no content of files, logs, ConfigMaps
or Secrets, and changes nothing. From clusters it learns names, the state of pods, selectors and keys. NabuEdit asks before it
reads a Secret for an assistant. A way around any of this is a security issue.

**Updates.** The app only installs updates that carry a valid signature, and only when the user agrees. A way to
make it install anything else is a security issue.

### Out of scope

* Missing notarisation on macOS and the missing certificate on Windows. This is
  [known and described](README.md#installing).
* Attacks that need control over the user's account, the settings of the app, the kubeconfig or the installed `kubectl`.
* Vulnerabilities in `kubectl`, Kubernetes, or the system's WebView. Please report those to their projects.
* Outdated dependencies without a demonstrated impact on NabuEdit. Dependabot handles updates; a report is welcome if you can
  show how a known vulnerability can be reached here.
