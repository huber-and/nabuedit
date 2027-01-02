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

import type { App } from '../core/app';
import type { DocumentView } from '../core/document-view';
import { t } from '../core/i18n';
import { hasUnsavedText, type DocumentTab } from '../core/tabs';
import type { Kube } from '../kube/kube';
import { isLogRef } from '../kube/kube-text';
import { createLogFollowing } from './log-following';
import { createLogLens, MAX_READABLE_LENGTH } from './log-lens';
import { canFollow, isLog } from './log-state';
import type { FilterBar } from './log-view';

/** Filtering, reading, folding and following: the switches, on top of the view and of following. */
export function createLogs(app: App, view: DocumentView, filterBar: FilterBar, kube: Kube, reload: (tab: DocumentTab) => Promise<void>) {
  const { statusBar, tabs, updateStatus, remember } = app;
  const { showDocument, scrollToEnd, foldTraces } = view;
  const lens = createLogLens(app, view, filterBar);
  const { refreshView } = lens;
  const { startFollowing, stopFollowing, openStream } = createLogFollowing(app, view, lens, kube, reload);

  function toggleReadable(): void {
    const tab = tabs.active;
    if (tab.kind !== 'document' || !isLog(tab)) return statusBar.info(t('Die lesbare Ansicht gibt es nur für Logs.', 'The readable view is only for logs.'));
    remember({ readableLogs: !app.settings.readableLogs });
    applyLogSwitches(tab);
    if (!app.settings.readableLogs || tab.lens?.format) return;
    statusBar.info(
      tab.model.getValueLength() > MAX_READABLE_LENGTH
        ? t('Das Log ist für die lesbare Ansicht zu groß.', 'The log is too large for the readable view.')
        : t('Dieses Log enthält keine Zeilen in logfmt, JSON oder klog.', 'This log has no lines in logfmt, JSON or klog.'),
    );
  }

  /** Both switches are settings for all logs. They take effect in the active tab, in the others once they are shown. */
  function toggleTraces(): void {
    const tab = tabs.active;
    if (tab.kind !== 'document' || !isLog(tab)) {
      return statusBar.info(t('Stacktraces lassen sich nur in Logs einklappen.', 'Stack traces can only be folded in logs.'));
    }
    remember({ foldTraces: !app.settings.foldTraces });
    applyLogSwitches(tab);
  }

  function toggleFollow(): void {
    const tab = tabs.active;
    if (tab.kind !== 'document') return;
    const follow = tab.follower === undefined;
    if (follow && !canFollow(tab)) {
      return statusBar.info(
        tab.stream ? t('Das Log ist zu Ende, es kommen keine neuen Zeilen.', 'The log has ended, so there will be no new lines.')
        : isLogRef(tab.origin)
          ? t('Der vorherige Lauf ist beendet, es kommen keine neuen Zeilen.', 'The previous run has ended, so there will be no new lines.')
          : t('Mitlesen geht nur bei Dateien und Logs von Pods.', 'Only files and logs of pods can be followed.'),
      );
    }
    if (follow && hasUnsavedText(tab)) return statusBar.info(t('Bitte zuerst sichern oder neu laden.', 'Please save or reload first.'));
    // The setting is for logs that can be read again.
    if (tab.stream) tab.stream.paused = !follow;
    else if (isLog(tab)) remember({ followLogs: follow });
    else tab.followed = follow;
    applyLogSwitches(tab);
    if (!follow) return;
    scrollToEnd();
    statusBar.info(t('Neue Zeilen erscheinen automatisch.', 'New lines appear automatically.'));
  }

  /** Text with unsaved changes is left alone. */
  function shouldFollow(tab: DocumentTab): boolean {
    if (!canFollow(tab) || hasUnsavedText(tab)) return false;
    if (tab.stream) return !tab.stream.paused;
    return isLog(tab) ? app.settings.followLogs : tab.followed === true;
  }

  /** Brings the active tab in line with the app.settings. */
  function applyLogSwitches(tab: DocumentTab): void {
    const fold = isLog(tab) && app.settings.foldTraces;
    if (fold !== (tab.tracesFolded ?? false)) {
      tab.tracesFolded = fold;
      void foldTraces(fold);
    }
    const follow = shouldFollow(tab);
    if (follow !== (tab.follower !== undefined)) {
      if (follow) startFollowing(tab);
      else stopFollowing(tab);
      refreshView(tab);
      showDocument(tab);
      tabs.render();
    } else refreshView(tab);
    updateStatus();
  }

  const { applyFilter, toggleFilter, filterAtCursor, showFilter, goToLine, goToTime, closeFilter, replaceContent, appendLines } = lens;
  return {
    applyFilter, toggleFilter, filterAtCursor, showFilter, goToLine, goToTime, closeFilter, refreshView, toggleReadable, toggleTraces, toggleFollow, shouldFollow, applyLogSwitches, startFollowing, stopFollowing, openStream, replaceContent, appendLines,
  };
}

export { canFollow, isLog };

export type Logs = ReturnType<typeof createLogs>;
