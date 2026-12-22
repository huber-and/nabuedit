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

import { expect, it } from 'vitest';
import { DEFAULT_SETTINGS, parseSettings, serializeSettings } from '../src/settings/settings';

it('reads what it writes', () => {
  const settings = { ...DEFAULT_SETTINGS, tabSize: 4, wordWrap: 'column', wrapColumn: 100, fontFamily: 'Menlo' } as const;
  expect(parseSettings(serializeSettings(settings))).toEqual({ settings, problems: [] });
});

it('keeps valid values and reports invalid ones', () => {
  const { settings, problems } = parseSettings('{"tabSize":4,"fontSize":"big","theme":"pink","wrapColumn":5,"other":1}');
  expect(settings).toEqual({ ...DEFAULT_SETTINGS, tabSize: 4 });
  expect(problems).toEqual(['theme', 'fontSize (8 bis 40)', 'wrapColumn (20 bis 500)']);
});

it('reads the wrap switch of version 0.1', () => {
  expect(parseSettings('{"wordWrap":true}')).toMatchObject({ settings: { wordWrap: 'window' }, problems: [] });
  expect(parseSettings('{"wordWrap":false}')).toMatchObject({ settings: { wordWrap: 'off' }, problems: [] });
});

it.each(['{', '[]', 'null'])('falls back for %j', (text) => {
  expect(parseSettings(text)).toMatchObject({ settings: DEFAULT_SETTINGS, problems: [expect.any(String)] });
});
