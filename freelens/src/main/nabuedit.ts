/*
 * Copyright 2027 Andreas Huber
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

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import type { ShowRequest } from '../common/request';

/** Signing in to a cluster and starting the app take a while. */
const TIMEOUT_MS = 90_000;

/** Where a kubeconfig describes the cluster. */
export interface ClusterPlace {
  readonly kubeConfigPath: string;
  readonly contextName: string;
}

/** The arguments of NabuEdit's terminal command. */
export function argumentsFor({ kind, namespace, name, part }: ShowRequest, cluster: ClusterPlace): string[] {
  const isObject = kind === 'Secret' || kind === 'ConfigMap';
  return [
    '--cli',
    isObject ? '--open' : '--log',
    `${kind.toLowerCase()}/${name}`,
    // The same context can mean another cluster in another file.
    `--kubeconfig=${cluster.kubeConfigPath}`,
    `--context=${cluster.contextName}`,
    `--namespace=${namespace}`,
    ...(part === undefined ? [] : [`${isObject ? '--key' : '--container'}=${part}`]),
  ];
}

/** Where the installers put NabuEdit. */
export function findNabuEdit(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, exists: (path: string) => boolean = existsSync): string | undefined {
  const inBundle = 'NabuEdit.app/Contents/MacOS/nabuedit';
  const candidates =
    platform === 'darwin'
      ? [posix.join('/Applications', inBundle), ...(env.HOME ? [posix.join(env.HOME, 'Applications', inBundle)] : [])]
      : platform === 'win32'
        ? // The folder of the setup program, then the one of the .msi.
          [env.LOCALAPPDATA, env.ProgramFiles].filter((folder) => folder !== undefined).map((folder) => win32.join(folder, 'NabuEdit', 'nabuedit.exe'))
        : [];
  return candidates.find(exists);
}

/** Resolves to what went wrong, or to null once NabuEdit has taken the request. */
export function run(program: string, args: string[], env: NodeJS.ProcessEnv): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(program, args, { env, timeout: TIMEOUT_MS, windowsHide: true }, (error, _stdout, stderr) => {
      resolve(error && problem(stderr, error.killed ? 'NabuEdit did not answer' : error.message));
    });
  });
}

/** The first line says what is wrong. After it may come how to use the command. */
export function problem(stderr: string, otherwise: string): string {
  const line = stderr.trim().split(/\r?\n/)[0]!.replace(/^nabuedit: /, '');
  if (/^unknown option|does not go with --log/.test(line)) return 'This version of NabuEdit is too old. Please update it.';
  return line || otherwise;
}
