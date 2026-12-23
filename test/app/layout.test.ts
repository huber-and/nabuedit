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
import { expect, test } from 'vitest';
import { mock } from './start';

test('builds the toolbar and the menus in the usual order', () => {
  const buttons = [...document.querySelectorAll<HTMLElement>('#toolbar > *')].map((node) => node.dataset.command ?? (node.classList.contains('toolbar-space') ? '|' : '-'));
  expect(buttons.join(' ')).toBe(
    'new open openKube save reload - undo redo find - format minify sortKeys - filter readableLog foldTraces follow - compareTabs compareClipboard - hex | settings',
  );
  // Outside macOS; `x` is an entry of the system, here the recent files and About.
  expect(mock.menus.map(({ text, items }) => `${text}: ${items.join(' ')}`)).toEqual([
    'File: new open x - close closeOthers closeAll - save saveAs reload - settings - quit',
    'Edit: undo redo - find replace - format minify',
    'Convert: sortKeys sortKeysBy sortLevel newSortFormat convert - base64Encode base64Decode urlEncode urlDecode - jwtDecode',
    'Log: filter filterFrom filterTo readableLog foldTraces follow',
    'Compare: compareTabs compareClipboard - nextDiff previousDiff - toggleLayout formatBoth sortBoth',
    'Kubernetes: openKube - editEntry writeEntry - kubeBackups',
    'View: hex - toggleWrap alignColumns zoomIn zoomOut zoomReset - palette',
    'Window: nextTab previousTab',
    'Help: checkUpdates - x',
  ]);
});
