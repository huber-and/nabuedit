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

import type { DocumentTab } from '../core/tabs';
import { isLogRef } from '../kube/kube-text';
import type { FilteredView, FilterInput } from './log-view';
import type { LogStream } from './log-stream';
import type { LogPosition } from './pod-log';

/** What the logs keep in a text tab. */
declare module '../core/tabs' {
  interface DocumentParts {
    /** How far the log of a pod has been read. */
    position?: LogPosition;
    /** Old lines of a long log were dropped. */
    trimmed?: boolean;
    /** Characters of dropped lines that Monaco still keeps in memory. */
    dropped?: number;
    /** Lines from another program. They come as long as the tab is open. */
    stream?: LogStream;
    /** Runs only while the tab is active, except for a stream. */
    follower?: { stop(): void };
    /** Switched on for a file that is not a log. For logs the setting decides. */
    followed?: boolean;
    /** Whether the traces were folded when the tab was last shown. The setting may have changed since. */
    tracesFolded?: boolean;
    /** A log that was left at its end shows the newest lines when it comes back. */
    leftAtEnd?: boolean;
    filter?: { input: FilterInput };
    /** Shown instead of the text. */
    lens?: {
      readonly view: FilteredView;
      /** A filter hides lines. Otherwise it only shows them in a readable form. */
      readonly filtered: boolean;
      /** The last line may still be incomplete. */
      readonly growing: boolean;
      /** How structured lines are shown, if they are. */
      readonly format: string | undefined;
    };
  }
}

/** A file, the running container of a pod, a workload with several pods, or lines from another program. */
export function canFollow(tab: DocumentTab): boolean {
  if (tab.stream) return tab.stream.open;
  if (isLogRef(tab.origin)) return tab.origin.kind !== 'Pod' || !tab.origin.previous;
  return tab.path !== undefined && tab.stamp !== undefined;
}

export function isLog(tab: DocumentTab): boolean {
  return tab.model.getLanguageId() === 'log';
}
