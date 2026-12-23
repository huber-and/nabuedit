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
import { pickTabs } from './compare-picker';
import { confirmDiscard } from '../ui/dialogs';
import { clipboardSource, Comparison, formatBothSides, hexSource, snapshotSource, MAX_HEX_COMPARE_BYTES, sortBothSides, tabSource, type CompareDialog, type CompareSource } from './diff';
import type { Documents } from '../documents/documents';
import type { FormatOptions } from '../format/format';
import type { HexView } from '../hex/hex-view';
import { t } from '../core/i18n';
import { isLogRef, manifestText } from '../kube/kube-text';
import type { Logs } from '../logs/logs';
import { modelText } from '../core/monaco-setup';
import { currentVersion, hasUnsavedText, type DocumentTab, type FileTab } from '../core/tabs';
import { isLocked } from '../kube/kube-state';
import type { SortOrder } from '../sort/sort-orders';
import { describeOrders } from '../sort/sorting';
import { detectLanguage } from '../languages/detect';
import { call } from '../platform/backend';

/** A text that is in no tab. */
interface LooseText {
  readonly kind: 'text';
  readonly title: string;
  readonly text: string;
}
export type Compared = FileTab | LooseText;

/** Monaco computes no differences beyond this size. */
const MAX_COMPARE_LENGTH = 50 * 1024 * 1024;

/**
 * What is behind the dialog. The status bar moves into it. The content only ignores the mouse, because
 * Monaco puts the context menus of all editors into the first one, and they need the focus.
 */
const PAGE = ['toolbar', 'tabs', 'hexbar', 'filterbar', 'clusterbar'].map((id) => document.getElementById(id)!);

/** Opens, closes and saves the comparison. There is at most one. */
export function createComparing(app: App, parts: {
  dialog: CompareDialog;
  logs: Logs;
  documents: Documents;
  hexView: HexView;
  formatOptions: () => FormatOptions;
  sortOrders: () => readonly SortOrder[];
}) {
  const { editor, statusBar, tabs, updateStatus } = app;
  const { dialog: compareDialog, logs, documents, hexView, formatOptions, sortOrders } = parts;
  let comparison: Comparison | undefined;
  /** Somebody waits for the comparison to be closed. */
  let waiting: string | undefined;

  async function formatComparison(): Promise<void> {
    if (!comparison) return;
    const problems = await formatBothSides(comparison, formatOptions());
    if (problems.length) statusBar.error(problems.join(' · '));
  }

  /** Also sorts what is read-only. That changes neither a file nor a cluster, so those tabs stay unchanged. */
  async function sortComparison(): Promise<void> {
    const sorting = comparison;
    if (!sorting) return;
    const { problems, orders } = await sortBothSides(sorting, formatOptions(), sortOrders());
    for (const tab of tabs.all) if (tab.kind === 'document' && isLocked(tab) && sorting.uses(tab.model)) tabs.markSaved(tab, currentVersion(tab));
    const used = describeOrders(orders);
    if (problems.length) statusBar.error(problems.join(' · '));
    else if (used) statusBar.info(used);
  }

  async function compareTabs(): Promise<void> {
    if (tabs.all.length < 2) return statusBar.info(t('Zum Vergleichen werden zwei offene Tabs benötigt.', 'Comparing needs two open tabs.'));
    const picked = await pickTabs(tabs.all, tabs.active);
    if (picked) await compareWith(...picked);
  }

  /** Returns false when the two cannot be compared. The token is released once the comparison is closed. */
  async function compareWith(left: Compared, right: Compared, token?: string): Promise<boolean> {
    if (left.kind !== 'hex' && right.kind !== 'hex') return openComparison(...(await textSources(left, right)), token);
    // As soon as one side is binary, both are compared byte by byte.
    const bytes = (side: Compared) => (side.kind === 'text' ? new TextEncoder().encode(side.text) : documents.contentBytes(side));
    const [leftBytes, rightBytes] = [bytes(left), bytes(right)];
    if (Math.max(leftBytes.length, rightBytes.length) > MAX_HEX_COMPARE_BYTES) {
      statusBar.info(t('Binärdateien lassen sich nur bis 10 MB vergleichen.', 'Binary files can only be compared up to 10 MB.'));
      return false;
    }
    return openComparison(hexSource(left.title, leftBytes), hexSource(right.title, rightBytes), token);
  }

  async function compareClipboard(): Promise<void> {
    const tab = tabs.active;
    if (tab.kind !== 'document') return statusBar.info(t('Bitte zuerst einen Text-Tab auswählen.', 'Please select a text tab first.'));
    const clipboard = await clipboardSource();
    if (!clipboard) return statusBar.info(t('Die Zwischenablage enthält keinen Text.', 'The clipboard contains no text.'));
    openComparison(lend(tab), clipboard);
  }

  async function textSources(left: DocumentTab | LooseText, right: DocumentTab | LooseText): Promise<[CompareSource, CompareSource]> {
    const source = async (side: DocumentTab | LooseText, other: DocumentTab | LooseText) => {
      const origin = side.kind === 'document' ? side.origin : undefined;
      const beside = other.kind === 'document' ? other.origin : undefined;
      // An object of a cluster only shows its content, so a manifest beside it is brought into the same form.
      if (beside && !isLogRef(beside) && beside.key === undefined && !origin) {
        const content = await manifestText(side.kind === 'text' ? side.text : modelText(side.model));
        if (content !== undefined) return snapshotSource(t(`${side.title} (Inhalt)`, `${side.title} (content)`), content, 'yaml');
      }
      if (side.kind === 'document') return lend(side);
      return snapshotSource(side.title, side.text, other.kind === 'document' ? other.model.getLanguageId() : detectLanguage(side.text));
    };
    return [await source(left, right), await source(right, left)];
  }

  function lend(tab: DocumentTab): CompareSource {
    const followed = logs.shouldFollow(tab);
    return tabSource(tab, isLocked(tab) || followed, followed);
  }

  function openComparison(left: CompareSource, right: CompareSource, token?: string): boolean {
    if ([left, right].some(({ model }) => model.getValueLength() > MAX_COMPARE_LENGTH)) {
      for (const source of [left, right]) if (source.ownedByComparison) source.model.dispose();
      statusBar.info(t('Vergleichen ist nur bis 50 MB je Seite möglich.', 'Comparing is only possible up to 50 MB per side.'));
      return false;
    }
    comparison = new Comparison(left, right);
    waiting = token;
    for (const { model, ownedByComparison } of comparison.sources) {
      // Quitting has to know about text that exists in the comparison only.
      if (ownedByComparison) model.onDidChangeContent(() => tabs.render());
    }
    for (const part of PAGE) part.inert = true;
    document.getElementById('compare')!.append(document.getElementById('statusbar')!);
    statusBar.clear();
    statusBar.showComparison(undefined);
    compareDialog.show(comparison);
    updateStatus();
    return true;
  }

  /** Returns false when the user wants to keep the comparison. */
  async function closeComparison(): Promise<boolean> {
    const closing = comparison;
    if (!closing) return true;
    if (closing.hasUnsavedText()) {
      const text = t('Der geänderte Text aus der Zwischenablage geht verloren.', 'The changed text from the clipboard will be lost.');
      if (!(await confirmDiscard(t('Vergleich schließen', 'Close Comparison'), text))) return false;
      if (comparison !== closing) return true;
    }
    comparison = undefined;
    compareDialog.hide();
    closing.dispose();
    // Lets `nabuedit --diff --wait` return.
    if (waiting) void call('release_waiters', { path: waiting });
    waiting = undefined;
    document.body.append(document.getElementById('statusbar')!);
    for (const part of PAGE) part.inert = false;
    statusBar.clear();
    tabs.render();
    updateStatus();
    if (tabs.active.kind === 'hex') hexView.focus();
    else editor.focus();
    return true;
  }

  /** Saves what the comparison changed in files. Texts without a file stay open in their tabs. */
  async function saveCompared(): Promise<void> {
    const changed = tabs.all.filter((tab) => tab.kind === 'document' && tab.path && comparison!.uses(tab.model) && hasUnsavedText(tab));
    if (changed.length === 0) return statusBar.info(t('Keine Datei wurde geändert.', 'No file was changed.'));
    for (const tab of changed) if (!(await documents.saveTab(tab, false))) return;
  }

  return {
    /** What the dialog shows while it is open. */
    get current() {
      return comparison;
    },
    formatComparison, sortComparison, compareTabs, compareWith, compareClipboard, openComparison, closeComparison, saveCompared,
  };
}

export type Comparing = ReturnType<typeof createComparing>;
