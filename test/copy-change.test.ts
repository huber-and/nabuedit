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
import { copyBlock, type LineBlock } from '../src/compare/copy-change';

const model = (text: string) => {
  const lines = text.split('\n');
  return {
    getLineCount: () => lines.length,
    getLineContent: (line: number) => lines[line - 1]!,
    getLineMaxColumn: (line: number) => lines[line - 1]!.length + 1,
  };
};

function copy(source: string, from: LineBlock, target: string, to: LineBlock): string {
  const { range, text } = copyBlock(model(source), from, model(target), to);
  const offset = (line: number, column: number) =>
    target.split('\n').slice(0, line - 1).reduce((sum, { length }) => sum + length + 1, 0) + column - 1;
  return target.slice(0, offset(range.startLineNumber, range.startColumn)) + text + target.slice(offset(range.endLineNumber, range.endColumn));
}

it.each([
  ['changes lines', 'a\nX\nY\nc', { start: 2, count: 2 }, 'a\nb\nc', { start: 2, count: 1 }],
  ['inserts in the middle', 'a\nb\nc', { start: 2, count: 1 }, 'a\nc', { start: 1, count: 0 }],
  ['inserts at the top', 'a\nb', { start: 1, count: 1 }, 'b', { start: 0, count: 0 }],
  ['inserts at the end', 'a\nb', { start: 2, count: 1 }, 'a', { start: 1, count: 0 }],
  ['removes in the middle', 'a\nc', { start: 1, count: 0 }, 'a\nb\nc', { start: 2, count: 1 }],
  ['removes at the top', 'b', { start: 0, count: 0 }, 'a\nb', { start: 1, count: 1 }],
  ['removes at the end', 'a', { start: 1, count: 0 }, 'a\nb\nc', { start: 2, count: 2 }],
])('%s', (_, source, from, target, to) => {
  expect(copy(source, from, target, to)).toBe(source);
});
