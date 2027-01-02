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

import { describe, expect, test } from 'vitest';
import { argumentsFor, findNabuEdit, problem, run } from './nabuedit';

const cluster = { kubeConfigPath: '/home/me/.kube/other', contextName: 'my ctx' };
const place = { clusterId: '1', namespace: 'shop' };
const where = ['--kubeconfig=/home/me/.kube/other', '--context=my ctx', '--namespace=shop'];

test('names the object, its cluster and the part', () => {
  expect(argumentsFor({ ...place, kind: 'Secret', name: 'db' }, cluster)).toEqual(['--cli', '--open', 'secret/db', ...where]);
  expect(argumentsFor({ ...place, kind: 'ConfigMap', name: 'app', part: 'a.yaml' }, cluster)).toEqual(['--cli', '--open', 'configmap/app', ...where, '--key=a.yaml']);
  expect(argumentsFor({ ...place, kind: 'Pod', name: 'x', part: 'app' }, cluster)).toEqual(['--cli', '--log', 'pod/x', ...where, '--container=app']);
  expect(argumentsFor({ ...place, kind: 'StatefulSet', name: 'x' }, cluster)).toEqual(['--cli', '--log', 'statefulset/x', ...where]);
});

test('finds NabuEdit where it was installed', () => {
  const own = '/Users/me/Applications/NabuEdit.app/Contents/MacOS/nabuedit';
  expect(findNabuEdit('darwin', { HOME: '/Users/me' }, () => true)).toBe('/Applications/NabuEdit.app/Contents/MacOS/nabuedit');
  expect(findNabuEdit('darwin', { HOME: '/Users/me' }, (path) => path === own)).toBe(own);
  const windows = { LOCALAPPDATA: 'C:\\Local', ProgramFiles: 'C:\\Program Files' };
  const fromMsi = 'C:\\Program Files\\NabuEdit\\nabuedit.exe';
  expect(findNabuEdit('win32', windows, () => true)).toBe('C:\\Local\\NabuEdit\\nabuedit.exe');
  expect(findNabuEdit('win32', windows, (path) => path === fromMsi)).toBe(fromMsi);
  expect(findNabuEdit('win32', {}, () => true)).toBeUndefined();
  expect(findNabuEdit('darwin', {}, () => false)).toBeUndefined();
  expect(findNabuEdit('linux', {}, () => true)).toBeUndefined();
});

describe('a problem', () => {
  test('is told without the name of the command and its usage', () => {
    expect(problem('nabuedit: no Secret db, there are none\nUsage: …\n', '')).toBe('no Secret db, there are none');
    expect(problem('', 'spawn failed')).toBe('spawn failed');
    expect(problem('nabuedit: unknown option --open\nUsage: …', '')).toContain('too old');
  });

  test('comes from the exit code', async () => {
    const node = (code: string) => run(process.execPath, ['-e', code], process.env);
    expect(await node('')).toBeNull();
    expect(await node('console.error("nabuedit: wrong"); process.exit(1)')).toBe('wrong');
    expect(await run('/no/such/program', [], {})).toContain('ENOENT');
  });
});
