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
import { editor, message, mock, open, read, request, reset, run, select, settle, shown, tab, titles, type, write } from './start';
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

describe('a log from another program', () => {
  const ADDRESS = '/x/1.socket';
  const TITLE = 'Test › shop';
  const stream = (title = TITLE, address = ADDRESS) => ({ stream: { title, address } });
  const entry = (second: number, level: string, text: string) => `2027-01-02T15:04:${String(second).padStart(2, '0')}.123+01:00 ${level} [shop] ${text}\n`;
  const TRACE = 'java.lang.IllegalStateException: x\n    at shop.A.a(A.java:1)\n    at shop.A.b(A.java:2)\n';
  const send = async (event: unknown, address = ADDRESS) => {
    mock.streams.get(address)!(event);
    await settle(250);
  };
  const live = () => tab(TITLE).classList.contains('live');
  beforeEach(() => mock.streams.clear());

  test('opens empty, is followed at once and leaves the setting alone', async () => {
    write('/config/settings.json', '{}');
    mock.readOn = 0;
    await request(log(stream()));
    expect([titles(), shown(), live()]).toEqual([[`*${TITLE}`], '', true]);
    expect(editor.getModel()!.getLanguageId()).toBe('log');
    expect(editor.getRawOptions().readOnly).toBe(true);
    await send({ text: entry(5, 'INFO', '\x1b[32mstarted\x1b[0m') });
    expect(shown()).toBe(entry(5, 'INFO', 'started'));
    expect(tab(TITLE).classList.contains('dirty')).toBe(false);
    // The backend goes on only when the page does, also while it holds lines back.
    expect(mock.readOn).toBe(1);
    // Halted by hand, nothing is lost.
    await run('follow');
    expect(live()).toBe(false);
    await send({ text: entry(6, 'INFO', 'second') });
    expect(shown()).not.toContain('second');
    expect(mock.readOn).toBe(2);
    expect(editor.getRawOptions().readOnly).toBe(true);
    await run('follow');
    expect(live()).toBe(true);
    expect(shown()).toBe(entry(5, 'INFO', 'started') + entry(6, 'INFO', 'second'));
    expect(read('/config/settings.json')).not.toContain('"followLogs":true');
    await run('close');
    expect(mock.streams.has(ADDRESS)).toBe(false);
  });

  test('does not wait for a timer when much comes at once', async () => {
    await request(log(stream()));
    mock.readOn = 0;
    mock.streams.get(ADDRESS)!({ text: `${'x'.repeat(1024 * 1024)}\n` });
    // Timers are slow while the window is hidden, and the program would have to wait.
    expect(mock.readOn).toBe(1);
    expect(shown()).toContain('xxx');
  });

  test('goes on in the background and stays while it is empty', async () => {
    await request(log(stream('')), log(stream(TITLE, '/x/2.socket')));
    expect(titles()).toEqual(['Live Log', `*${TITLE}`]);
    write('/d/a.txt', 'a\n');
    await open('/d/a.txt');
    expect(titles()).toEqual(['Live Log', TITLE, '*a.txt']);
    await run('save');
    const before = message();
    await send({ text: entry(5, 'INFO', 'unseen') }, '/x/2.socket');
    expect([shown(), message()]).toEqual(['a\n', before]);
    await select(TITLE);
    expect(shown()).toBe(entry(5, 'INFO', 'unseen'));
    expect(live()).toBe(true);
    await select('a.txt');
    await send({ end: null }, '/x/2.socket');
    expect(live()).toBe(false);
    expect(message()).toContain(`“${TITLE}” has ended`);
    expect([...mock.streams.keys()]).toEqual([ADDRESS]);
  });

  test('keeps its text when the input ends, also what was held back', async () => {
    await request(log(stream()));
    await run('follow');
    await send({ text: entry(5, 'INFO', 'last') });
    await send({ end: null });
    expect(shown()).toBe(entry(5, 'INFO', 'last'));
    expect(mock.streams.size).toBe(0);
    await run('follow');
    expect([live(), message()]).toEqual([false, 'The log has ended, so there will be no new lines.']);
  });

  test('is filtered by level with its stack traces, and folded', async () => {
    await request(log(stream(), '', { level: 'WARN' }));
    await run('foldTraces');
    await send({ text: entry(5, 'INFO', 'a') + entry(6, 'ERROR', 'b') + TRACE });
    await send({ text: entry(7, 'DEBUG', 'c') + entry(8, 'WARN', 'd') });
    expect(shown()).toContain(entry(6, 'ERROR', 'b') + TRACE + entry(8, 'WARN', 'd').trimEnd());
    expect(shown()).not.toMatch(/INFO|DEBUG/);
    await run('foldTraces');
  });

  test('goes to a time that comes later', async () => {
    await request(log(stream(), '15:04:07'));
    expect(message()).toBe('');
    await send({ text: entry(5, 'INFO', 'a') });
    await send({ text: entry(6, 'INFO', 'b') + entry(8, 'INFO', 'c') + entry(9, 'INFO', 'd') });
    expect(cursorLine()).toContain('] c');
    await send({ text: entry(10, 'INFO', 'e') });
    expect(cursorLine()).toContain('] c');
    await request(log(stream(TITLE, '/x/2.socket'), 'noon'));
    expect(message()).toContain('"noon" is not a time');
    await request(log(stream(TITLE, '/x/3.socket'), '16:00'));
    await send({ text: entry(5, 'INFO', 'a') }, '/x/3.socket');
    await vi.waitFor(() => expect(message()).toBe('The log ends before 16:00.'), 4000);
  });

  test('becomes a file with Save As, and the program can stop', async () => {
    await request(log(stream()));
    await send({ text: entry(5, 'INFO', 'a') });
    mock.answers.push('/d/shop.log');
    await run('saveAs');
    expect(mock.log.some((line) => line.includes('"defaultPath":"Test-shop.log"'))).toBe(true);
    expect(read('/d/shop.log')).toBe(entry(5, 'INFO', 'a'));
    expect(titles()).toEqual(['*shop.log']);
    expect(mock.streams.size).toBe(0);
  });

  test('is given up when it cannot be shown', async () => {
    write('/d/a.txt', 'a\n');
    await open('/d/a.txt');
    mock.clipboard = 'x\n';
    await run('compareClipboard');
    const sides = monaco.editor.getDiffEditors()[0]!.getModel()!;
    for (const model of [sides.original, sides.modified]) if (model.getValue() === 'x\n') model.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: 'own' }]);
    mock.answers.push('Cancel');
    mock.log.length = 0;
    await request(log(stream()));
    expect(comparing()).toBe(true);
    expect(titles()).toEqual(['*a.txt']);
    expect(mock.log).toContain('close_stream');
  });

  test('keeps the last lines, also of those held back', async () => {
    await request(log(stream()));
    const many = (from: number) => Array.from({ length: 150_000 }, (_, index) => `line ${from + index}\n`).join('');
    await send({ text: many(0) });
    await run('follow');
    await send({ text: many(150_000) });
    await send({ text: many(300_000) });
    await run('follow');
    await settle(500);
    expect(editor.getModel()!.getLineCount()).toBe(200_000);
    expect(shown().endsWith('line 449999\n')).toBe(true);
    // The text is built anew once more was dropped than is shown. The selection moves along with its line.
    editor.setSelection(new monaco.Range(199_000, 1, 199_000, 5));
    const line = editor.getModel()!.getLineContent(199_000);
    let flushed = false;
    const listener = editor.getModel()!.onDidChangeContent((event) => (flushed ||= event.isFlush));
    await send({ text: many(450_000) });
    listener.dispose();
    expect(flushed).toBe(true);
    expect(shown().endsWith('line 599999\n')).toBe(true);
    expect(editor.getModel()!.getLineContent(editor.getSelection()!.startLineNumber)).toBe(line);
    expect(tab(TITLE).classList.contains('dirty')).toBe(false);
  });
});
