/*
 * Copyright 2026 Andreas Huber
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * @author Andreas Huber
 */

import { Channel, invoke } from '@tauri-apps/api/core';
import { locale } from '../core/i18n';
import type { KubeBackup, KubeContexts, KubeDeployment, KubePod } from '../kube/kube';
import type { KubeKind, KubeObject, KubeLogRef, KubeRef, KubeSource } from '../kube/kube-text';
import type { FilterInput } from '../logs/log-view';

export { Channel };

/**
 * For every command that reaches a cluster. The backend takes the paths of `kubectl` and the kubeconfig from the settings
 * itself. Other kubeconfigs are only possible when the object came with one. Null for the one of the settings.
 */
export interface KubeAccess {
  readonly kubeconfig: string | null;
}

export interface KubePlace {
  readonly context: string;
  readonly namespace: string;
  readonly kind: KubeKind;
  readonly name: string;
}

export interface KubeLogRequest {
  readonly context: string;
  readonly namespace: string;
  readonly target: { readonly pod: { readonly name: string; readonly container: string; readonly previous: boolean } } | { readonly selector: string };
  readonly tail: number;
  readonly since: string | null;
}

/** The next lines, or that there are no more, with the problem if there was one. */
export type LogEvent = { readonly text: string } | { readonly end: string | null };

export interface KubeChange extends KubePlace {
  readonly key: string;
  /** Where the object comes from. Null for the kubeconfig of the settings. */
  readonly kubeconfig: string | null;
  /** Null when the entry should not exist yet. */
  readonly expected: string | null;
  readonly value: string;
}

export interface SortFormatFiles {
  readonly folder: string;
  readonly files: ReadonlyArray<{ readonly name: string; readonly path: string; readonly text: string }>;
  /** Files that could not be read, with the reason. */
  readonly problems: readonly string[];
}

export type OpenSource<K extends KubeSource = KubeSource> =
  | { readonly path: string }
  | { readonly text: { readonly title: string; readonly text: string } }
  | { readonly kube: K };

/** Lines that the terminal command reads from its standard input. The address tells it from others. */
export interface StreamSource {
  readonly stream: { readonly title: string; readonly address: string };
}

/** What the app is asked to show from outside, see `src-tauri/src/requests.rs`. */
export type OpenRequest =
  | { readonly type: 'open'; readonly source: Exclude<OpenSource<KubeRef>, { text: unknown }>; readonly line?: number }
  /** The token is released once the comparison is closed. */
  | { readonly type: 'compare'; readonly left: OpenSource<KubeRef>; readonly right: OpenSource<KubeRef>; readonly token?: string }
  /** The filter and the time as typed. */
  | ({ readonly type: 'log'; readonly source: Exclude<OpenSource<KubeLogRef>, { text: unknown }> | StreamSource; readonly at: string } & Readonly<FilterInput>);

/**
 * The commands of the Rust backend in `src-tauri/src`, with their arguments and result. Only this module calls them,
 * and the stand-in in `dev/mock-tauri.ts` serves the same table, so the compiler finds a command that one side lacks.
 * `save_file` sends raw bytes and goes through `saveBytes`.
 */
export interface Backend {
  set_unsaved: [{ unsaved: boolean }, void];
  take_open_requests: [void, OpenRequest[]];
  /** Of a file, or the token of a comparison. */
  release_waiters: [{ path: string }, void];
  /** Sends the lines of `nabuedit --log -`. */
  follow_stream: [{ address: string; channel: Channel<LogEvent> }, void];
  /** So many more texts of it are dealt with. The command waits when the page falls behind. */
  read_on: [{ address: string; count: number }, void];
  /** Lets that command return. */
  close_stream: [{ address: string }, void];
  font_families: [void, string[]];
  restart: [void, void];
  recent_files: [void, string[]];
  remember_file: [{ path: string }, string[]];
  clear_recent: [void, string[]];
  allow_recent: [{ path: string }, boolean];
  sort_formats: [void, SortFormatFiles];
  open_sort_formats: [void, void];
  kube_contexts: [KubeAccess, KubeContexts];
  kube_namespaces: [KubeAccess & { context: string }, string[]];
  kube_names: [KubeAccess & Omit<KubePlace, 'name'>, string[]];
  /** The object as JSON. */
  kube_object: [KubeAccess & KubePlace, string];
  /** Null when written; otherwise the object as it is now, because the entry changed in between. */
  kube_write: [{ change: KubeChange }, KubeObject | null];
  kube_pods: [KubeAccess & { context: string; namespace: string; selector: string | null }, KubePod[]];
  kube_deployments: [KubeAccess & { context: string; namespace: string }, KubeDeployment[]];
  kube_log: [KubeAccess & { request: KubeLogRequest }, string];
  kube_follow: [KubeAccess & { request: KubeLogRequest; id: number; channel: Channel<LogEvent> }, void];
  kube_unfollow: [{ id: number }, void];
  kube_backups: [void, KubeBackup[]];
  kube_backup: [{ id: string }, KubeObject];
  delete_kube_backups: [void, void];
}

export type BackendCommand = keyof Backend;
export type BackendArgs<K extends BackendCommand> = Backend[K][0];
export type BackendResult<K extends BackendCommand> = Backend[K][1];

export function call<K extends BackendCommand>(
  command: K,
  ...args: BackendArgs<K> extends void ? [] : [BackendArgs<K>]
): Promise<BackendResult<K>> {
  return invoke<BackendResult<K>>(command, args[0] as Record<string, unknown> | undefined);
}

/**
 * Writes a file. The bytes travel outside the JSON payload; the backend exchanges the file once they are complete. For
 * settings with new paths for `kubectl` it asks the user first, in the given language.
 */
export async function saveBytes(path: string, bytes: Uint8Array): Promise<void> {
  await invoke('save_file', bytes, { headers: { path: encodeURIComponent(path), locale: locale() } });
}

/** All command names, checked against `generate_handler!` in `src-tauri/src/main.rs` by a test. */
export const BACKEND_COMMANDS = Object.keys({
  set_unsaved: 1, take_open_requests: 1, release_waiters: 1, follow_stream: 1, read_on: 1, close_stream: 1, font_families: 1, restart: 1, recent_files: 1,
  remember_file: 1, clear_recent: 1, allow_recent: 1, sort_formats: 1, open_sort_formats: 1, kube_contexts: 1,
  kube_namespaces: 1, kube_names: 1, kube_object: 1, kube_write: 1, kube_pods: 1, kube_deployments: 1, kube_log: 1,
  kube_follow: 1, kube_unfollow: 1, kube_backups: 1, kube_backup: 1, delete_kube_backups: 1,
} satisfies Record<BackendCommand, 1>) as BackendCommand[];
