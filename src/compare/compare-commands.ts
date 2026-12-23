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

import { t } from '../core/i18n';
import type { Command } from '../ui/commands';
import type { Comparing } from './comparing';
import type { CompareDialog } from './diff';

/** Starting a comparison and moving through it. */
export function compareCommands(comparing: Comparing, dialog: CompareDialog): Command[] {
  const never = () => false;
  return [
    {
      id: 'compareTabs', label: t('Tabs vergleichen …', 'Compare Tabs …'), keys: 'CmdOrCtrl+Shift+D', enabled: ({ tabCount }) => tabCount > 1,
      run: comparing.compareTabs, menu: { in: 'compare', group: 0, order: 10 }, toolbar: { icon: 'diff', group: 4, order: 10 },
    },
    {
      id: 'compareClipboard', label: t('Mit Zwischenablage vergleichen', 'Compare with Clipboard'), keys: 'CmdOrCtrl+Alt+D',
      enabled: ({ document }) => document !== undefined, run: comparing.compareClipboard,
      menu: { in: 'compare', group: 0, order: 20 }, toolbar: { icon: 'clippy', group: 4, order: 20 },
    },
    {
      id: 'nextDiff', label: t('Nächster Unterschied', 'Next Difference'), keys: 'F7', enabled: never, inComparison: true,
      run: () => comparing.current && dialog.go('next'), menu: { in: 'compare', group: 1, order: 10 },
    },
    {
      id: 'previousDiff', label: t('Vorheriger Unterschied', 'Previous Difference'), keys: 'Shift+F7', enabled: never, inComparison: true,
      run: () => comparing.current && dialog.go('previous'), menu: { in: 'compare', group: 1, order: 20 },
    },
    {
      id: 'toggleLayout', label: t('Nebeneinander / Inline umschalten', 'Toggle Side by Side / Inline'), enabled: never, inComparison: true,
      run: () => comparing.current && dialog.toggleLayout(), menu: { in: 'compare', group: 2, order: 10 },
    },
    {
      id: 'formatBoth', label: t('Beide Seiten formatieren', 'Format Both Sides'), enabled: never, inComparison: ({ canFormat }) => canFormat,
      run: comparing.formatComparison, menu: { in: 'compare', group: 2, order: 20 },
    },
    {
      id: 'sortBoth', label: t('Beide Seiten sortieren (JSON, YAML)', 'Sort Both Sides (JSON, YAML)'), enabled: never, inComparison: ({ canSort }) => canSort,
      run: comparing.sortComparison, menu: { in: 'compare', group: 2, order: 30 },
    },
  ];
}
