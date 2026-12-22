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

import { startsLogEntry } from '../languages/detect';

export interface FoldRange {
  readonly start: number;
  readonly end: number;
  /** Only stack frames, so the exception and its causes stay visible when the range is folded. */
  readonly trace: boolean;
}

const FRAME = /^\s+(?:at |\.{3} \d+ )/;

/** Whole entries, and within them every run of stack frames. Line numbers start at 1. */
export function logFoldRanges(lineCount: number, lineAt: (line: number) => string): FoldRange[] {
  const ranges: FoldRange[] = [];
  let entry = 0;
  let frames = 0;
  let lastText = 0;
  const closeFrames = (end: number) => {
    if (frames > 1) ranges.push({ start: frames - 1, end, trace: true });
    frames = 0;
  };
  const closeEntry = () => {
    if (entry > 0 && lastText > entry) ranges.push({ start: entry, end: lastText, trace: false });
  };
  for (let line = 1; line <= lineCount; line++) {
    const text = lineAt(line);
    const isFrame = FRAME.test(text);
    if (!isFrame) closeFrames(line - 1);
    else if (frames === 0) frames = line;
    // A JSON line that was expanded by formatting starts with a lone brace.
    if (!isFrame && (startsLogEntry(text) || /^\{\s*$/.test(text))) {
      closeEntry();
      entry = line;
    }
    if (text.trim() !== '') lastText = line;
  }
  closeFrames(lineCount);
  closeEntry();
  // An entry that starts where its frames start would fold the same lines twice.
  const traces = new Set(ranges.filter(({ trace }) => trace).map(({ start, end }) => `${start}-${end}`));
  return ranges
    .filter(({ start, end, trace }) => trace || !traces.has(`${start}-${end}`))
    .sort((a, b) => a.start - b.start || b.end - a.end);
}
