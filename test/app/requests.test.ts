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

// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { editor, message, mock, open, request, reset, run, settle, shown, tab, titles, type, write } from './start';
import { monaco } from '../../src/core/monaco-setup';
import type { FilterInput } from '../../src/logs/log-view';
import type { OpenRequest } from '../../src/platform/backend';

const compared = () => {
  const model = monaco.editor.getDiffEditors()[0]!.getModel()!;
  return [model.original.getValue(), model.modified.getValue()];
};
const comparing = () => document.querySelector('#compare[open]') !== null;
const map = (context: string, key?: string) => ({ kube: { context, namespace: 'default', kind: 'ConfigMap', name: 'app', ...(key && { key }) } }) as const;
const secret = (context: string) => ({ kube: { context, namespace: 'default', kind: 'Secret', name: 'db' } }) as const;
const pod = { kube: { context: 'test', namespace: 'default', kind: 'Pod', name: 'shop-7d9f-x2k4', container: 'app', previous: false } } as const;
const deployment = { kube: { context: 'test', namespace: 'default', kind: 'Deployment', name: 'shop', selector: 'app=shop', severalContainers: false } } as const;
const cursorLine = () => editor.getModel()!.getLineContent(editor.getPosition()!.lineNumber);
const log = (source: Extract<OpenRequest, { type: 'log' }>['source'], at = '', filter: Partial<FilterInput> = {}): OpenRequest => ({ type: 'log', source, at, query: '', level: '', from: '', to: '', ...filter });

beforeEach(reset);

test('opens files as before, and goes to a line', async () => {
  write('/d/a.txt', 'a\n');
  write('/d/b.txt', '1\n2\n3\n');
  await request({ type: 'open', source: { path: '/d/a.txt' } }, { type: 'open', source: { path: '/d/b.txt' }, line: 2 });
  expect(titles()).toEqual(['a.txt', '*b.txt']);
  expect(editor.getPosition()!.lineNumber).toBe(2);
  await request({ type: 'open', source: { path: '/d/b.txt' }, line: 99 });
  expect(editor.getPosition()!.lineNumber).toBe(4);
});

describe('a comparison', () => {
  const files = { type: 'compare', left: { path: '/d/a.txt' }, right: { path: '/d/b.txt' }, token: 'compare:1' } as const;
  beforeEach(() => {
    write('/d/a.txt', 'a\n');
    write('/d/b.txt', 'b\n');
  });

  test('of two files is released once it is closed', async () => {
    await request(files);
    expect(compared()).toEqual(['a\n', 'b\n']);
    expect(mock.released).toEqual([]);
    await run('close');
    expect(mock.released).toEqual(['compare:1']);
    // The next one, without anybody waiting, does not release it again.
    await request({ ...files, token: undefined });
    await run('close');
    expect(mock.released).toEqual(['compare:1']);
  });

  test('is released when it cannot be shown', async () => {
    await request({ ...files, right: { path: '/d/gone.txt' } });
    expect(comparing()).toBe(false);
    expect(message()).toContain('/d/gone.txt');
    expect(mock.released).toEqual(['compare:1']);
  });

  test('takes the place of the one before, also with a text', async () => {
    await request(files);
    await request({ ...files, right: { text: { title: 'Proposal', text: 'c\n' } }, token: undefined });
    expect(mock.released).toEqual(['compare:1']);
    expect(compared()).toEqual(['a\n', 'c\n']);
    expect(document.querySelector('.compare-titles')!.textContent).toBe('a.txt ↔ Proposal');
    await run('close');
    expect(titles()).toHaveLength(2);
  });

  test('shows what was written in the meantime, but keeps own changes', async () => {
    await open('/d/a.txt', '/d/b.txt');
    write('/d/a.txt', 'new\n');
    type('own');
    write('/d/b.txt', 'other\n');
    await request(files);
    expect(compared()).toEqual(['new\n', 'b\nown']);
    await run('close');
    expect(tab('b.txt').classList.contains('dirty')).toBe(true);
  });

  test('brings a manifest into the form of the object beside it', async () => {
    write('/d/app.yaml', 'kind: ConfigMap\nmetadata: { name: app }\ndata: { level: INFO }\n');
    await request({ type: 'compare', left: { path: '/d/app.yaml' }, right: map('prod') });
    expect(compared()[0]).toBe('kind: ConfigMap\ndata:\n  level: INFO\n');
    expect(compared()[1]).toContain('url=http://prod');
    await request({ type: 'compare', left: { text: { title: 'New', text: 'url=http://new\n' } }, right: map('prod', 'app.properties') });
    expect(compared()).toEqual(['url=http://new\n', 'url=http://prod\nretries=3\ndebug=false\n']);
  });

  test('shows the same object of two clusters', async () => {
    await request({ type: 'compare', left: map('test'), right: map('prod') });
    expect(compared().map((text) => /http:\/\/\w+/.exec(text)![0])).toEqual(['http://test', 'http://prod']);
    await run('close');
    expect(titles()).toEqual(['app (test / default)', '*app (prod / default)']);
    expect(editor.getRawOptions().readOnly).toBe(true);
  });

  test('reads Secrets only after the user agreed', async () => {
    mock.log.length = 0;
    await request({ type: 'compare', left: secret('test'), right: secret('prod'), token: 'compare:2' });
    expect(mock.log).not.toContain('kube_object');
    expect(comparing()).toBe(false);
    expect(message()).toContain('not read');
    expect(mock.released).toEqual(['compare:2']);
    expect(mock.log.some((entry) => entry.includes('Secret db (test / default)') && entry.includes('Secret db (prod / default)'))).toBe(true);
    mock.answers.push('Ok');
    await request({ type: 'compare', left: secret('test'), right: secret('prod') });
    expect(compared()[1]).toContain('password: other');
  });

  test('says why an object cannot be read', async () => {
    await request({ type: 'open', source: { kube: { context: 'test', namespace: 'default', kind: 'ConfigMap', name: 'gone' } } });
    expect(message()).toContain('NotFound');
  });
});

describe('a log', () => {
  const entry = (time: string, text: string) => `${time} INFO [main] shop.App ${text}\n`;
  const LOG = [
    entry('2026-12-16 23:50:00.000', 'late'),
    entry('2026-12-17 00:10:00.000', 'early'),
    entry('2026-12-17 10:14:59.000', 'before'),
    '2026-12-17 10:15:02.000 ERROR [main] shop.App failed\njava.lang.IllegalStateException: x\n\tat shop.A.a(A.java:1)\n\tat shop.A.b(A.java:2)\n',
    entry('2026-12-17 10:16:00.000', 'after'),
  ].join('');
  const file = { path: '/d/app.log' };
  beforeEach(() => write('/d/app.log', LOG));

  test.each([['10:15'], ['2026-12-17 10:15'], ['17.12.2026 10:15:00']])('goes to %s and stays complete', async (at) => {
    await request(log(file, at));
    expect(cursorLine()).toContain('failed');
    expect(shown()).toBe(LOG);
  });

  test('goes there with folded traces and through a filter', async () => {
    await open('/d/app.log');
    await run('foldTraces');
    await request(log(file, '10:15', { level: 'ERROR', from: '10:00' }));
    // Monaco takes a moment to fold.
    await vi.waitFor(() => expect(cursorLine()).toContain('failed'), 2000);
    expect(shown().split('\n')).toHaveLength(4);
    expect(document.querySelector<HTMLInputElement>('#filterbar input.filter-time')!.value).toBe('10:00');
    // What hid lines before does not hide what is asked for now.
    await request(log(file, '10:16'));
    await vi.waitFor(() => expect(cursorLine()).toContain('after'), 2000);
    expect(document.getElementById('filterbar')!.hidden).toBe(true);
    await run('foldTraces');
  });

  test('says when the time is not in it', async () => {
    await request(log(file, '2026-12-16 10:00'));
    expect([cursorLine().includes('late'), message()]).toEqual([true, 'The log only begins after 2026-12-16 10:00.']);
    await request(log(file, '2026-12-18'));
    expect([cursorLine().includes('after'), message()]).toEqual([true, 'The log ends before 2026-12-18.']);
    await request(log(file, 'noon'));
    expect(message()).toContain('"noon" is not a time');
    write('/d/plain.txt', 'x\n');
    await request(log({ path: '/d/plain.txt' }, '10:15'));
    expect(message()).toContain('no times');
  });

  test('of a pod is read further back for a time', async () => {
    await request(log(pod));
    expect(mock.tails.at(-1)).toBe(5000);
    await request(log(pod, '2026-12-16 10:00:01'));
    expect(mock.tails.at(-1)).toBe(200_000);
    expect(cursorLine()).toContain('shop.Order failed');
    expect(titles()).toEqual(['*app · shop-7d9f-x2k4 (test / default)']);
  });

  test('is read with the kubeconfig it came with', async () => {
    mock.kubeconfigs.length = 0;
    await request(log({ kube: { ...deployment.kube, kubeconfig: '/other' } }));
    await run('follow');
    await vi.waitFor(() => expect(mock.log).toContain('kube_follow'));
    expect(mock.kubeconfigs.length).toBeGreaterThan(1);
    expect(new Set(mock.kubeconfigs)).toEqual(new Set(['/other']));
    await run('follow');
  });

  test('of a stateful set merges its pods and can be followed', async () => {
    await request(log({ kube: { ...deployment.kube, kind: 'StatefulSet' } }, '-90s'));
    expect(titles()).toEqual(['*shop (test / default)']);
    expect(message()).not.toContain('is not a time');
    await run('follow');
    expect(mock.follows.size).toBe(1);
    await run('follow');
  });

  test('of a deployment goes to the time while it is followed', async () => {
    await request(log(deployment));
    await run('follow');
    expect(mock.follows.size).toBe(1);
    await request(log(deployment, '10:00:01.6'));
    expect(cursorLine()).toContain('shop.Order slow');
    expect(mock.follows.size).toBe(1);
    expect(tab('shop (test / default)').classList.contains('live')).toBe(true);
    [...mock.follows.values()].at(-1)!.send({ text: '[pod/shop-7d9f-x2k4/app] 2026-12-16T10:00:05Z 2026-12-16 10:00:05.000 INFO [main] shop.App new\n' });
    await settle(700);
    expect(shown()).toContain('shop.App new');
    expect(cursorLine()).toContain('shop.Order slow');
    await run('follow');
  });
});
