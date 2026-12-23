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
import { beforeEach, describe, expect, test } from 'vitest';
import { editor, message, mock, open, read, request, reset, run, select, settle, shown, tab, titles, type, write } from './start';
import { monaco } from '../../src/core/monaco-setup';

beforeEach(reset);
const isError = () => document.querySelector('.status-message')!.classList.contains('error');

describe('changing text', () => {
  // Monaco hands formatting to a worker, which does not exist here. See format.test.ts for the result.
  test('minifies, as one step that can be undone', async () => {
    write('/d/a.json', '{ "a": 1.0 }');
    await open('/d/a.json');
    await run('minify');
    expect(shown()).toBe('{"a":1.0}');
    editor.trigger('test', 'undo', null);
    expect(shown()).toBe('{ "a": 1.0 }');
  });

  test('leaves an invalid document alone', async () => {
    write('/d/a.json', '{"a":}');
    await open('/d/a.json');
    await run('minify');
    expect(shown()).toBe('{"a":}');
    expect(isError()).toBe(true);
  });

  test('sorts keys in place and converts into a new tab', async () => {
    write('/d/a.json', '{"b": 2, "a": 1}');
    await open('/d/a.json');
    await run('sortKeys');
    await settle(100);
    expect(shown().indexOf('"a"')).toBeLessThan(shown().indexOf('"b"'));
    await run('convert');
    await settle(300);
    expect(titles()).toHaveLength(2);
    expect(shown()).toBe('a: 1\nb: 2\n');
    expect(editor.getModel()!.getLanguageId()).toBe('yaml');
  });

  describe('with sort orders', () => {
    const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('dialog[open] button')].find((item) => item.textContent === text)!;

    test('detects Kubernetes and sorts only the level at the cursor', async () => {
      write('/d/a.yaml', 'spec:\n  d: 1\n  c: 2\ndata: 1\nkind: x\napiVersion: v1\n');
      await open('/d/a.yaml');
      editor.setPosition({ lineNumber: 2, column: 3 });
      await run('sortLevel');
      await settle(100);
      expect(shown()).toBe('spec:\n  c: 2\n  d: 1\ndata: 1\nkind: x\napiVersion: v1\n');
      expect(editor.getPosition()).toMatchObject({ lineNumber: 2, column: 3 });
      expect(message()).toBe('Sort order: Kubernetes');
      editor.setPosition({ lineNumber: 1, column: 1 });
      await run('sortLevel');
      await settle(100);
      expect(shown()).toBe('apiVersion: v1\nkind: x\nspec:\n  c: 2\n  d: 1\ndata: 1\n');
      expect(message()).toContain('Kubernetes');
    });

    test('makes one from a template, which applies once saved, and lists it in the settings', async () => {
      await run('newSortFormat');
      document.querySelector<HTMLSelectElement>('.sort-picker select')!.value = 'Kubernetes';
      button('Create').click();
      await settle(100);
      expect(shown()).toMatch(/^# Own sort format[\s\S]*\nname: Kubernetes\nmatch: \[apiVersion, kind, metadata\]\n/);
      expect(editor.getModel()!.getLanguageId()).toBe('yaml');
      mock.answers.push('Discard');
      await run('closeAll');
      await settle();

      await run('newSortFormat');
      document.querySelector<HTMLSelectElement>('.sort-picker select')!.value = 'Empty template';
      button('Create').click();
      await settle(100);
      expect(shown()).toContain("name: My format\nfiles: []\nmatch: []\norder:\n  /: [name, '*']\n");
      editor.getModel()!.setValue('name: Mine\nfiles: [mine.*]\norder:\n  /: [z, "*"]\n  /z: keep\n');
      mock.answers.push('/config/sort-orders/my-format.yaml');
      await run('save');
      await settle(100);
      expect(read('/config/sort-orders/my-format.yaml')).toContain('name: Mine');
      expect(message()).toBe('Sort formats read: 1 of your own');

      write('/d/mine.yaml', 'kind: 1\nz:\n  b: 1\n  a: 1\napiVersion: 1\n');
      await open('/d/mine.yaml');
      await run('sortKeys');
      await settle(100);
      expect(shown()).toBe('z:\n  b: 1\n  a: 1\napiVersion: 1\nkind: 1\n');
      expect(message()).toBe('Sort order: Mine');
      const sortBy = async (name: string) => {
        await run('sortKeysBy');
        document.querySelector<HTMLSelectElement>('.sort-picker select')!.value = name;
        button('Sort').click();
        await settle(100);
      };
      await sortBy('Kubernetes');
      expect(shown()).toBe('apiVersion: 1\nkind: 1\nz:\n  a: 1\n  b: 1\n');
      await sortBy('Alphabetical');
      expect(shown()).toBe('apiVersion: 1\nkind: 1\nz:\n  a: 1\n  b: 1\n');

      await run('settings');
      await settle();
      const listed = [...document.querySelectorAll('.sort-formats li')].map((item) => item.textContent);
      expect(listed[0]).toBe('Mine · my-format.yaml · mine.*');
      expect(listed).toContain('Kubernetes · built-in · apiVersion, kind, metadata');
      button('Open Folder').click();
      await settle();
      expect(mock.log).toContain('open_sort_formats');
      button('Cancel').click();
      await settle();
    });

    test('reports a broken format file', async () => {
      write('/config/sort-orders/broken.yaml', 'order: []\n');
      await run('settings');
      await settle();
      expect(document.querySelector('.sort-panel .error')!.textContent).toBe('broken.yaml: “name” is missing.');
      expect(message()).toContain('broken.yaml');
      button('Cancel').click();
      await settle();
    });

    test('moves the orders of older settings into files', async () => {
      const { moveOldSortOrders } = await import('../../src/sort/sort-library');
      const library = { own: [{ name: 'Taken', files: [], match: [], rules: [] }], folder: '/config/sort-orders' } as never;
      const old = [
        { name: 'Kubernetes', files: [], order: ['apiVersion', 'kind', 'metadata', '*', 'status'] },
        { name: 'Compose & more', files: ['compose*.yaml'], order: ['services', '*'] },
        { name: 'taken', files: [], order: ['a'] },
        { name: 'broken' },
      ];
      expect(await moveOldSortOrders(old, library)).toEqual(['Compose & more']);
      expect(read('/config/sort-orders/compose-more.yaml')).toBe('name: "Compose & more"\nfiles: ["compose*.yaml"]\norder:\n  /: ["services", "*"]\n');
      expect(await moveOldSortOrders(undefined, library)).toEqual([]);
    });
  });

  test('encodes and decodes the whole text without a selection', async () => {
    type('grüße');
    await run('base64Encode');
    expect(shown()).toBe('Z3LDvMOfZQ==');
    await run('base64Decode');
    expect(shown()).toBe('grüße');
  });
});

describe('comparison', () => {
  const dialog = () => document.querySelector('#compare[open]');
  const openTwo = async () => {
    write('/d/a.txt', 'a\n');
    write('/d/b.txt', 'b\n');
    await open('/d/a.txt', '/d/b.txt');
    const opened = run('compareTabs');
    await settle();
    document.querySelector<HTMLButtonElement>('dialog:not(#compare) button.primary')!.click();
    await opened;
  };

  test('opens above the page and gives it back', async () => {
    await openTwo();
    expect(dialog()).not.toBeNull();
    expect(document.querySelector('#compare #statusbar')).not.toBeNull();
    expect(document.getElementById('tabs')!.inert).toBe(true);
    await run('new');
    expect(titles()).toHaveLength(2);
    await run('close');
    expect(dialog()).toBeNull();
    expect(document.querySelector('#compare #statusbar')).toBeNull();
    expect(document.getElementById('tabs')!.inert).toBe(false);
    expect(titles()).toHaveLength(2);
  });

  test('saves changed files of both sides', async () => {
    await openTwo();
    await run('close');
    await select('a.txt');
    type('more\n');
    await select('b.txt');
    type('too\n');
    const opened = run('compareTabs');
    await settle();
    document.querySelector<HTMLButtonElement>('dialog:not(#compare) button.primary')!.click();
    await opened;
    await run('save');
    expect(read('/d/a.txt')).toBe('a\nmore\n');
    expect(read('/d/b.txt')).toBe('b\ntoo\n');
    expect(tab('a.txt').classList.contains('dirty')).toBe(false);
    await run('close');
  });

  const texts = () => {
    const { original, modified } = monaco.editor.getDiffEditors()[0]!.getModel()!;
    return [original.getValue(), modified.getValue()];
  };
  const sortButton = () => [...document.querySelectorAll<HTMLButtonElement>('#comparebar button')].find((item) => item.textContent === 'Sort both')!;
  const compareTexts = (left: string, right: string) =>
    request({ type: 'compare', left: { text: { title: 'L', text: left } }, right: { text: { title: 'R', text: right } } });

  test('sorts both sides by one format, though they are read-only', async () => {
    // Only the right one has enough keys to tell that it is from Kubernetes.
    await compareTexts('spec: 1\nkind: x\n', 'spec: 1\nmetadata: 2\nkind: x\napiVersion: v1\n');
    expect(sortButton().disabled).toBe(false);
    sortButton().click();
    await settle(150);
    expect(texts()).toEqual(['kind: x\nspec: 1\n', 'apiVersion: v1\nkind: x\nmetadata: 2\nspec: 1\n']);
    expect(message()).toBe('Sort order: Kubernetes');
    // Nothing is lost, so nothing is asked.
    await run('close');
    expect(dialog()).toBeNull();
  });

  test('names the side that cannot be sorted and sorts the other', async () => {
    await compareTexts('{"b": 1, "a": 2}', '{"b": 1, "a": ');
    await run('sortKeys');
    await settle(150);
    expect(texts()[0]).toMatch(/"a"[\s\S]*"b"/);
    expect(texts()[1]).toBe('{"b": 1, "a": ');
    expect(message()).toMatch(/^R: /);
    expect(isError()).toBe(true);
    await run('close');
  });

  test('does not offer sorting for other languages', async () => {
    await openTwo();
    expect(sortButton().disabled).toBe(true);
    await run('close');
  });

  test('compares with the clipboard, or says that it is empty', async () => {
    write('/d/a.txt', 'a\n');
    await open('/d/a.txt');
    mock.clipboard = '';
    await run('compareClipboard');
    expect(dialog()).toBeNull();
    expect(message()).not.toBe('');
    mock.clipboard = 'b\n';
    await run('compareClipboard');
    expect(dialog()).not.toBeNull();
    await run('close');
    expect(dialog()).toBeNull();
  });
});
