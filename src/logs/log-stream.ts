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


import { MAX_LOG_LINES } from '../kube/kube';
import { call, Channel, type LogEvent } from '../platform/backend';
import { ESCAPES } from './pod-log';

const BATCH_MS = 150;
/** Characters that are shown without waiting. The system slows timers down while the window is hidden. Less than the backend sends ahead. */
const BATCH_LENGTH = 1024 * 1024;

/**
 * Lines that a program passes to `nabuedit --log -`. Unlike a file or the log of a pod they come only once. So they are
 * read all the time, also in a tab in the background, and while following is paused they wait here. The backend learns
 * what was dealt with, so that a program that writes faster than that has to wait.
 */
export class LogStream {
  /** More lines may come. */
  open = true;
  /** Halted by the user. */
  paused = false;
  private waiting = '';
  private lines = 0;
  /** Texts that the backend does not know to be dealt with. */
  private unread = 0;
  private unreadLength = 0;
  private timer = 0;

  constructor(
    private readonly address: string,
    private readonly handlers: {
      onText: (text: string) => void;
      /** After the last text. Not when the stream was closed here. */
      onEnd: (problem: string | null) => void;
    },
  ) {
    const channel = new Channel<LogEvent>((event) => {
      if (!this.open) return;
      if ('text' in event) this.add(event.text);
      else this.end(event.end);
    });
    call('follow_stream', { address, channel }).catch((error: unknown) => this.open && this.end(String(error)));
  }

  /** Shows what has come, unless following is paused. */
  flush(): void {
    window.clearTimeout(this.timer);
    this.timer = 0;
    if (this.paused) return this.readOn();
    const text = this.waiting;
    this.waiting = '';
    this.lines = 0;
    if (text) this.handlers.onText(text);
    this.readOn();
  }

  private readOn(): void {
    if (this.open && this.unread) void call('read_on', { address: this.address, count: this.unread });
    this.unread = 0;
    this.unreadLength = 0;
  }

  /** Lets the command return. */
  close(): void {
    window.clearTimeout(this.timer);
    if (!this.open) return;
    this.open = false;
    void call('close_stream', { address: this.address });
  }

  private add(text: string): void {
    this.unread++;
    this.unreadLength += text.length;
    this.waiting += text.replace(ESCAPES, '');
    this.lines += text.split('\n').length - 1;
    // A tenth too many goes at once, because looking for the place takes a while.
    if (this.lines > MAX_LOG_LINES * 1.1) {
      this.waiting = lastLines(this.waiting, MAX_LOG_LINES);
      this.lines = MAX_LOG_LINES;
    }
    // A busy log sends many small pieces, and each one would be drawn.
    if (this.unreadLength >= BATCH_LENGTH) this.flush();
    else this.timer ||= window.setTimeout(() => this.flush(), BATCH_MS);
  }

  private end(problem: string | null): void {
    // Nobody can go on with it later.
    this.paused = false;
    this.flush();
    this.close();
    this.handlers.onEnd(problem);
  }
}

function lastLines(text: string, count: number): string {
  let at = text.length;
  // The end of the line before the first one that stays.
  for (let line = 0; line <= count; line++) at = text.lastIndexOf('\n', at - 1);
  return text.slice(at + 1);
}
