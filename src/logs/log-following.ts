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

import { errorText, type App } from '../core/app';
import type { DocumentView } from '../core/document-view';
import { t } from '../core/i18n';
import { monaco } from '../core/monaco-setup';
import { currentVersion, type DocumentTab } from '../core/tabs';
import { readStamp } from '../documents/files';
import { Follower } from '../documents/follow';
import { encodeText } from '../documents/text-codec';
import { MAX_LOG_LINES, type Kube } from '../kube/kube';
import { isLogRef, type KubeLogRef } from '../kube/kube-text';
import { LogFollower } from './log-follower';
import type { LogLens } from './log-lens';
import { LogStream } from './log-stream';

/** How long a time is looked for in lines that are still on their way. */
const ARRIVING_MS = 3000;

/** Following a growing file, the log of a pod or the lines of another program. */
export function createLogFollowing(app: App, view: DocumentView, lens: LogLens, kube: Kube, reload: (tab: DocumentTab) => Promise<void>) {
  const { editor, statusBar, tabs, updateStatus } = app;
  const { showDocument, isAtEnd, scrollToEnd, foldTraces } = view;
  const { appendLines, buildView, goToTime, refreshView } = lens;

  function startFollowing(tab: DocumentTab, checkHead = true): void {
    if (tab.stream) {
      tab.follower ??= { stop: () => undefined };
      return tab.stream.flush();
    }
    if (isLogRef(tab.origin)) return startFollowingPod(tab, tab.origin);
    tab.outdated = false;
    const start = tab.model.getLineContent(1).slice(0, 200).replace(/[\uD800-\uDBFF]$/, '');
    const head = checkHead ? encodeText([start], tab.encoding) : undefined;
    tab.follower = new Follower(tab.path!, tab.stamp!.size, tab.encoding, head, {
      onText: (text, size) => {
        void appendLines(tab, text, true);
        tab.stamp = { size, modified: tab.stamp!.modified };
        tabs.markSaved(tab, currentVersion(tab));
      },
      onReset: () => {
        tab.follower?.stop();
        reload(tab).then(
          () => {
            if (!tab.follower || !tabs.all.includes(tab)) return;
            startFollowing(tab, false);
            statusBar.info(t(`„${tab.title}“ wurde neu begonnen.`, `“${tab.title}” was started afresh.`));
          },
          (error: unknown) => failed(error),
        );
      },
      onError: (error) => failed(error),
    });
    const failed = (error: unknown) => followingFailed(tab, error);
  }

  function startFollowingPod(tab: DocumentTab, ref: KubeLogRef): void {
    tab.follower = new LogFollower(kube, ref, tab.position, {
      onText: (text, position) => {
        tab.position = position;
        void appendLines(tab, text, true);
        dropOldLines(tab);
        tabs.markSaved(tab, currentVersion(tab));
      },
      onInterrupted: (problem) => {
        if (tab === tabs.active) statusBar.info(t(`Unterbrochen, es wird neu verbunden: ${problem}`, `Interrupted, connecting again: ${problem}`));
      },
      onError: (error) => followingFailed(tab, error),
    });
  }

  /** Lets a new tab, which is the active one, show what another program sends. If a time is given, it goes there as soon as that has come. */
  function openStream(tab: DocumentTab, address: string, time: string): void {
    let awaited = time;
    let timer = 0;
    const goThere = async (mayCome: boolean) => {
      if (!awaited) return;
      if (tab === tabs.active && !(await goToTime(tab, awaited, mayCome))) return;
      awaited = '';
      window.clearTimeout(timer);
    };
    tab.stream = new LogStream(address, {
      onText: (text) => {
        const added = appendLines(tab, text, tab.follower !== undefined);
        dropOldLines(tab);
        tabs.markSaved(tab, currentVersion(tab));
        if (!awaited) return;
        timer ||= window.setTimeout(() => void goThere(false), ARRIVING_MS);
        void added.then(() => goThere(true));
      },
      onEnd: (problem) => {
        tab.follower = undefined;
        refreshView(tab);
        if (tab === tabs.active) showDocument(tab);
        tabs.render();
        updateStatus();
        if (problem) statusBar.error(t(`Mitlesen von „${tab.title}“ beendet: ${problem}`, `Following “${tab.title}” ended: ${problem}`));
        else statusBar.info(t(`„${tab.title}“ ist zu Ende, es kommen keine neuen Zeilen.`, `“${tab.title}” has ended, so there will be no new lines.`));
      },
    });
    startFollowing(tab);
    showDocument(tab);
    tabs.render();
    updateStatus();
    // Tells at once when it is not a time.
    void goThere(true);
  }

  function followingFailed(tab: DocumentTab, error: unknown): void {
    if (tab !== tabs.active) return;
    stopFollowing(tab);
    refreshView(tab);
    showDocument(tab);
    tabs.render();
    updateStatus();
    statusBar.error(t(`Mitlesen beendet: ${errorText(error)}`, `Following ended: ${errorText(error)}`));
  }

  /** Keeps a log that does not end from filling the memory. A tenth goes at once, because dropping lines takes a while. */
  function dropOldLines(tab: DocumentTab): void {
    const { model } = tab;
    if (model.getLineCount() <= MAX_LOG_LINES * 1.1) return;
    const count = model.getLineCount() - MAX_LOG_LINES;
    const inView = tab === tabs.active && !tab.lens;
    const atEnd = tab === tabs.active && isAtEnd();
    const height = inView ? editor.getTopForLineNumber(count + 1) : 0;
    const top = editor.getScrollTop();
    const old = new monaco.Range(1, 1, count + 1, 1);
    tab.dropped = (tab.dropped ?? 0) + model.getValueLengthInRange(old);
    model.applyEdits([{ range: old, text: '' }]);
    // A text that was scrolled to some place is disturbed less often, because folds and the like are made anew.
    if (tab.dropped > model.getValueLength() * (inView && !atEnd ? 4 : 1)) {
      tab.dropped = 0;
      const selections = inView ? editor.getSelections() : null;
      // Monaco never frees text that was removed, only when all of it is replaced.
      model.setValue(model.createSnapshot());
      if (selections) editor.setSelections(selections);
      if (inView && tab.tracesFolded) void foldTraces(true).then(() => atEnd && tab === tabs.active && scrollToEnd());
    }
    if (tab.lens) buildView(tab);
    if (atEnd) scrollToEnd();
    else if (inView) editor.setScrollTop(Math.max(0, top - height));
    if (tab.trimmed) return;
    tab.trimmed = true;
    statusBar.info(t(`Das Log ist lang. Es bleiben die letzten ${MAX_LOG_LINES.toLocaleString('de-DE')} Zeilen.`, `The log is long. The last ${MAX_LOG_LINES.toLocaleString('en-US')} lines are kept.`));
  }

  function stopFollowing(tab: DocumentTab): void {
    if (!tab.follower) return;
    if (tab.stream) {
      tab.stream.flush();
      tab.stream.paused = true;
    }
    tab.follower.stop();
    tab.follower = undefined;
    // The stamp still carries the old time. Without a fresh one the file would look changed.
    if (!tab.path) return;
    void readStamp(tab.path).then(({ size, modified }) => {
      if (size === tab.stamp?.size) tab.stamp = { size, modified };
    }, () => undefined);
  }

  return { startFollowing, stopFollowing, openStream };
}
