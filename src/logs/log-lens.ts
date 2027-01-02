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
import type { DocumentTab } from '../core/tabs';
import { monaco } from '../core/monaco-setup';
import type { LogFilter } from './log-filter';
import { createLogFormatter, type LogFormat } from './log-format';
import { boundText, parseBound, stampOf, timeRange } from './log-time';
import { FilteredView, NO_FILTER, toLogFilter, type FilterBar, type FilterInput } from './log-view';
import { isLog } from './log-state';

/** The readable view keeps a second text in memory. */
export const MAX_READABLE_LENGTH = 100 * 1024 * 1024;

/** What a text tab shows: the text itself, or a view of it through a filter and in a readable form. */
export function createLogLens(app: App, view: DocumentView, filterBar: FilterBar) {
  const { editor, statusBar, tabs, updateStatus } = app;
  const { showDocument, isAtEnd, scrollToEnd, foldTraces, foldNewTraces, keepTopLine } = view;

  function applyFilter(tab: DocumentTab, input: FilterInput): void {
    tab.filter = { input };
    buildView(tab);
  }

  /** The text of the tab through its filter and in a readable form. Without both, the text itself is shown. */
  function buildView(tab: DocumentTab): void {
    const old = tab.lens?.view;
    const growing = tab.follower !== undefined;
    statusBar.clear();
    let filter: LogFilter | undefined;
    try {
      filter = tab.filter && toLogFilter(tab.filter.input);
    } catch (error) {
      statusBar.error(error instanceof SyntaxError ? t('Ungültiger regulärer Ausdruck', 'Invalid regular expression') : errorText(error));
    }
    const format = formatOf(tab);
    tab.lens = filter || format
      ? {
          view: new FilteredView(tab.model, filter ?? { minLevel: undefined, matches: undefined }, growing, format ? createLogFormatter(logFormat()) : undefined),
          filtered: filter !== undefined,
          growing,
          format,
        }
      : undefined;
    if (tab === tabs.active) {
      showDocument(tab);
      if (tab.tracesFolded) void foldTraces(true);
      if (tab.filter) filterBar.showCount(tab);
      updateStatus();
    } else {
      tab.viewState = null;
    }
    old?.model.dispose();
  }

  const logFormat = (): LogFormat => ({ pattern: app.settings.logPattern, hidden: app.settings.logHidden, names: app.settings.logNames });

  /** Tells the readable forms apart. Undefined when the text is shown as it is. */
  function formatOf(tab: DocumentTab): string | undefined {
    if (!app.settings.readableLogs || !isLog(tab) || tab.model.getValueLength() > MAX_READABLE_LENGTH || !hasRecords(tab)) return undefined;
    return JSON.stringify(logFormat());
  }

  /** A log without structured lines needs no second text and stays editable. */
  function hasRecords({ model }: DocumentTab): boolean {
    const format = createLogFormatter(logFormat());
    const count = model.getLineCount();
    for (let line = 1; line <= count; line++) {
      // The start and the end have to do for a long log.
      if (line === 200 && count > 400) line = count - 200;
      if (format(model.getLineContent(line))) return true;
    }
    return false;
  }

  /** Brings what is shown in line with the settings and with following, and keeps the place. */
  function refreshView(tab: DocumentTab): void {
    const format = formatOf(tab);
    const { lens } = tab;
    if (lens ? lens.format === format && lens.growing === (tab.follower !== undefined) : !format) return;
    // When the tab is only about to be shown, the position of the old view would mean other lines.
    const isShown = editor.getModel() === (lens?.view.model ?? tab.model);
    if (!isShown && lens?.format !== format) tab.viewState = null;
    if (!isShown) return buildView(tab);
    const atEnd = isAtEnd();
    const source = (line: number) => lens?.view.sourceLine(line) ?? line;
    const top = source(editor.getVisibleRanges()[0]?.startLineNumber ?? 1);
    const cursor = source(editor.getPosition()?.lineNumber ?? 1);
    buildView(tab);
    const shown = (line: number) => tab.lens?.view.lineOf(line) ?? line;
    const restore = () => {
      if (tab !== tabs.active) return;
      editor.setPosition({ lineNumber: shown(cursor), column: 1 });
      if (atEnd) scrollToEnd();
      else editor.setScrollTop(editor.getTopForLineNumber(shown(top)));
    };
    restore();
    if (tab.tracesFolded) void foldTraces(true).then(restore);
  }

  function toggleFilter(): void {
    const tab = tabs.active;
    if (tab.kind !== 'document') return;
    if (!tab.filter) {
      tab.filter = { input: NO_FILTER };
      filterBar.show(tab);
      updateStatus();
    }
    filterBar.focus();
  }

  /** Lets the range start or end at the entry the cursor is in. */
  function filterAtCursor(edge: 'from' | 'to'): void {
    const tab = tabs.active;
    if (tab.kind !== 'document') return;
    let line = tab.lens?.view.sourceLine(editor.getPosition()?.lineNumber ?? 1) ?? editor.getPosition()?.lineNumber ?? 1;
    // A stack trace has its time in the line that logged it.
    const stop = Math.max(1, line - 1000);
    let stamp = stampOf(tab.model.getLineContent(line));
    while (!stamp && line > stop) stamp = stampOf(tab.model.getLineContent(--line));
    if (!stamp) return statusBar.info(t('In dieser Zeile steht keine Zeit.', 'This line has no time.'));
    showFilter(tab, { ...(tab.filter ? filterBar.input : NO_FILTER), [edge]: boundText(stamp) });
  }

  /** Filters the active tab and shows in the bar how. */
  function showFilter(tab: DocumentTab, input: FilterInput): void {
    tab.filter = { input };
    filterBar.show(tab);
    buildView(tab);
  }

  /** Goes to a line of the complete text in the active tab, or to the next one that is shown. */
  async function goToLine(tab: DocumentTab, line: number): Promise<void> {
    // A log that was just opened folds its traces and then goes to its end.
    if (tab.tracesFolded) await foldTraces(true);
    if (tab !== tabs.active) return;
    const lineNumber = tab.lens?.view.lineOf(line) ?? Math.min(Math.max(1, line), tab.model.getLineCount());
    editor.setPosition({ lineNumber, column: 1 });
    editor.revealLineInCenter(lineNumber);
  }

  /**
   * Goes to the first entry of the active tab at or after a time, written as in the filter. Returns false without going
   * anywhere when there is none and more lines may come.
   */
  async function goToTime(tab: DocumentTab, time: string, mayCome = false): Promise<boolean> {
    let isLater: ((line: string) => boolean) | undefined;
    try {
      isLater = timeRange(parseBound(time), undefined);
    } catch (error) {
      statusBar.error(errorText(error));
      return true;
    }
    if (!isLater) return true;
    const { model } = tab;
    let first: number | undefined;
    let last: number | undefined;
    let wasLater = true;
    for (let line = 1; line <= model.getLineCount(); line++) {
      const text = model.getLineContent(line);
      if (!stampOf(text)) continue;
      first ??= line;
      last = line;
      const later = isLater(text);
      // A log of several days can begin after a time of day and still reach it on the next one.
      if (later && !wasLater) {
        await goToLine(tab, line);
        return true;
      }
      wasLater = later;
    }
    if (mayCome && (first === undefined || !wasLater)) return false;
    if (first === undefined || last === undefined) {
      statusBar.info(t('In diesem Log stehen keine Zeiten.', 'This log has no times.'));
      return true;
    }
    await goToLine(tab, wasLater ? first : last);
    // The very first entry may have been written at that time.
    if (wasLater && timeRange(undefined, parseBound(time))!(model.getLineContent(first))) return true;
    statusBar.info(wasLater ? t(`Das Log beginnt erst nach ${time}.`, `The log only begins after ${time}.`) : t(`Das Log endet vor ${time}.`, `The log ends before ${time}.`));
    return true;
  }

  /** Returns to the complete text, at the line the cursor was on. */
  function closeFilter(tab: DocumentTab): void {
    const line = tab.lens?.view.sourceLine(editor.getPosition()?.lineNumber ?? 1);
    tab.filter = undefined;
    filterBar.hide();
    if (tab.lens) buildView(tab);
    else showDocument(tab);
    const reveal = () => {
      if (line === undefined || tab !== tabs.active) return;
      const lineNumber = tab.lens?.view.lineOf(line) ?? line;
      editor.setPosition({ lineNumber, column: 1 });
      editor.revealLineInCenter(lineNumber);
    };
    if (tab.tracesFolded) void foldTraces(true).then(reveal);
    else reveal();
    updateStatus();
    editor.focus();
  }

  /** Keeps the lines in view where they are, also when stack traces are folded again. */
  function replaceContent(tab: DocumentTab, text: string): void {
    const isActive = tab === tabs.active;
    const atEnd = isActive && isLog(tab) && isAtEnd();
    const viewState = isActive ? editor.saveViewState() : null;
    const restoreTop = isActive && !tab.lens ? keepTopLine() : undefined;
    tab.model.setValue(text);
    if (tab.lens) buildView(tab);
    else refreshView(tab);
    if (!isActive) return;
    editor.restoreViewState(viewState);
    const restore = () => {
      if (tab !== tabs.active) return;
      if (atEnd) scrollToEnd();
      else restoreTop?.();
    };
    restore();
    if (tab.tracesFolded) void foldTraces(true).then(restore);
  }

  /** Adds text at the end. The view only moves when it already showed the end of a log. Resolves once that is done. */
  async function appendLines(tab: DocumentTab, text: string, growing: boolean): Promise<void> {
    if (text === '') return;
    const isActive = tab === tabs.active;
    const atEnd = isActive && isLog(tab) && isAtEnd();
    const last = tab.model.getLineCount();
    const column = tab.model.getLineMaxColumn(last);
    const shownBefore = editor.getModel()?.getLineCount() ?? 1;
    tab.model.applyEdits([{ range: new monaco.Range(last, column, last, column), text }]);
    // A last line that was still incomplete may already be part of the filtered view.
    if (!tab.lens) refreshView(tab);
    else if (growing || column === 1) tab.lens.view.update(growing);
    else buildView(tab);
    if (!isActive) return;
    if (tab.filter) filterBar.showCount(tab);
    if (atEnd) scrollToEnd();
    if (!tab.tracesFolded) return;
    await foldNewTraces(shownBefore);
    if (atEnd && tab === tabs.active) scrollToEnd();
  }

  return { applyFilter, buildView, refreshView, toggleFilter, filterAtCursor, showFilter, goToLine, goToTime, closeFilter, replaceContent, appendLines };
}

export type LogLens = ReturnType<typeof createLogLens>;
