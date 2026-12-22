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
import { t } from '../core/i18n';
import type { Command } from '../ui/commands';
import { canFollow, type Logs } from './logs';

/** Filtering, reading and following logs. */
export function logCommands(app: App, logs: Logs): Command[] {
  return [
    {
      id: 'filter', label: t('Zeilen filtern …', 'Filter Lines …'), keys: 'CmdOrCtrl+Shift+L', run: logs.toggleFilter,
      enabled: ({ document }) => document !== undefined, pressed: ({ document }) => document?.filter !== undefined,
      menu: { in: 'log', group: 0, order: 10 }, toolbar: { icon: 'filter', group: 3, order: 10 },
    },
    {
      id: 'filterFrom', label: t('Ab dieser Zeit filtern', 'Filter From This Time'), run: () => logs.filterAtCursor('from'),
      enabled: ({ document }) => document !== undefined, menu: { in: 'log', group: 0, order: 12 },
      editorAction: { contextMenu: { precondition: 'editorLangId == log' } },
    },
    {
      id: 'filterTo', label: t('Bis zu dieser Zeit filtern', 'Filter Up to This Time'), run: () => logs.filterAtCursor('to'),
      enabled: ({ document }) => document !== undefined, menu: { in: 'log', group: 0, order: 14 },
      editorAction: { contextMenu: { precondition: 'editorLangId == log' } },
    },
    {
      id: 'readableLog', label: t('Lesbare Ansicht (logfmt, JSON, klog)', 'Readable View (logfmt, JSON, klog)'), run: logs.toggleReadable,
      enabled: ({ language }) => language === 'log', pressed: ({ language }) => language === 'log' && app.settings.readableLogs,
      menu: { in: 'log', group: 0, order: 20 }, toolbar: { icon: 'eye', group: 3, order: 20 },
    },
    {
      id: 'foldTraces', label: t('Stacktraces ein-/ausklappen', 'Fold/Unfold Stack Traces'), run: logs.toggleTraces,
      enabled: ({ language }) => language === 'log', pressed: ({ language, document }) => language === 'log' && document?.tracesFolded === true,
      menu: { in: 'log', group: 0, order: 30 }, toolbar: { icon: 'collapse-all', group: 3, order: 30 },
    },
    {
      id: 'follow', label: t('Live mitlesen', 'Follow'), run: logs.toggleFollow,
      enabled: ({ document }) => document !== undefined && canFollow(document), pressed: ({ document }) => document?.follower !== undefined,
      menu: { in: 'log', group: 0, order: 40 }, toolbar: { icon: 'pulse', group: 3, order: 40 },
    },
  ];
}
