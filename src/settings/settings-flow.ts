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
import type { Appearance } from '../core/appearance';
import { chooseLocale, locale, t } from '../core/i18n';
import type { RecentFiles } from '../documents/recent';
import { readSettingsText, writeSettings } from '../documents/files';
import { monospaceFonts } from '../platform/fonts';
import type { SortFormats } from '../sort/sort-formats';
import { DEFAULT_SETTINGS, parseSettings, type Settings } from './settings';
import { editSettings } from './settings-dialog';

/** Reading, changing and storing the settings. */
export function createSettingsFlow(app: App, parts: { appearance: Appearance; sortFormats: SortFormats; recentFiles: () => RecentFiles; focus: () => void }) {
  const { statusBar } = app;
  const { appearance } = parts;

  async function load(): Promise<void> {
    try {
      const text = await readSettingsText();
      if (text === undefined) return appearance.applySettings({ ...DEFAULT_SETTINGS });
      const result = parseSettings(text);
      appearance.applySettings(result.settings);
      if (result.problems.length) statusBar.error(`${t('Einstellungen ungültig', 'Invalid settings')}: ${result.problems.join(', ')}`);
    } catch (error) {
      statusBar.error(t(`Einstellungen nicht lesbar: ${errorText(error)}`, `Settings cannot be read: ${errorText(error)}`));
    }
  }

  async function change(): Promise<void> {
    const next = await editSettings(app.settings, await monospaceFonts(), { sorting: await parts.sortFormats.panel() });
    if (next) {
      const newLanguage = chooseLocale(next.language, navigator.languages) !== locale();
      const stored = await store(next);
      appearance.applySettings(stored);
      if (!next.recentFiles) await parts.recentFiles().clear();
      if (stored !== next) statusBar.error(t('Gesichert, aber ohne die neuen Pfade für kubectl und kubeconfig.', 'Saved, but without the new paths for kubectl and the kubeconfig.'));
      else statusBar.info(
        newLanguage
          ? t('Die Sprache wechselt beim nächsten Start.', 'The language changes at the next start.')
          : t('Einstellungen gesichert', 'Settings saved'),
      );
    }
    parts.focus();
  }

  /** The backend asks before it stores new paths for programs. If the user refuses, the old ones stay. */
  async function store(next: Settings): Promise<Settings> {
    try {
      await writeSettings(next);
      return next;
    } catch (error) {
      const { kubectl, kubeconfig } = app.settings;
      if (next.kubectl === kubectl && next.kubeconfig === kubeconfig) throw error;
      const kept = { ...next, kubectl, kubeconfig };
      await writeSettings(kept);
      return kept;
    }
  }

  /** Changes settings and stores them. */
  function remember(change: Partial<Settings>): void {
    app.settings = { ...app.settings, ...change };
    writeSettings(app.settings).catch((error: unknown) => statusBar.error(errorText(error)));
  }

  return { load, change, remember };
}
