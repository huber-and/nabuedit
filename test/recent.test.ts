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
import { recentLabel } from '../src/documents/recent';

it('shows the name before the folder', () => {
  expect(recentLabel('/Users/x/git/a.yaml', '/Users/x')).toBe('a.yaml — ~/git');
  expect(recentLabel('/Users/x/a.yaml', '/Users/x/')).toBe('a.yaml — ~');
  expect(recentLabel('/Users/xy/a.yaml', '/Users/x')).toBe('a.yaml — /Users/xy');
  expect(recentLabel('/a.yaml', '/Users/x')).toBe('a.yaml — /');
  expect(recentLabel('C:\\Users\\x\\d\\a.txt', 'C:\\Users\\x')).toBe('a.txt — ~\\d');
  expect(recentLabel(`/${'d'.repeat(80)}/a`, '')).toBe(`a — …${'d'.repeat(50)}`);
});
