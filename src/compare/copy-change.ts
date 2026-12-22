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

/** Lines of one side. An empty block stands after line `start`, where 0 is the top of the text. */
export interface LineBlock {
  readonly start: number;
  readonly count: number;
}

interface Lines {
  getLineCount(): number;
  getLineContent(line: number): string;
  getLineMaxColumn(line: number): number;
}

export interface TextEdit {
  readonly range: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number };
  readonly text: string;
}

/** The edit that gives the target block the lines of the source block. */
export function copyBlock(source: Lines, from: LineBlock, target: Lines, to: LineBlock): TextEdit {
  const lines = Array.from({ length: from.count }, (_, index) => source.getLineContent(from.start + index));
  const edit = (startLineNumber: number, startColumn: number, endLineNumber: number, endColumn: number, text: string) => ({
    range: { startLineNumber, startColumn, endLineNumber, endColumn },
    text,
  });
  const end = (line: number) => target.getLineMaxColumn(line);
  const text = lines.join('\n');

  if (to.count === 0) {
    if (to.start === 0) return edit(1, 1, 1, 1, `${text}\n`);
    return edit(to.start, end(to.start), to.start, end(to.start), `\n${text}`);
  }
  const last = to.start + to.count - 1;
  if (from.count > 0) return edit(to.start, 1, last, end(last), text);
  // Removing lines takes one line break with them: the one behind, or at the end of the text the one before.
  if (last < target.getLineCount()) return edit(to.start, 1, last + 1, 1, '');
  if (to.start > 1) return edit(to.start - 1, end(to.start - 1), last, end(last), '');
  return edit(1, 1, last, end(last), '');
}
