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

import { isTauri } from '@tauri-apps/api/core';
import { appConfigDir, join } from '@tauri-apps/api/path';
import { exists, readFile } from '@tauri-apps/plugin-fs';
import { chooseLocale, locale, setLocale } from './core/i18n';

if (import.meta.env.DEV && !isTauri()) await import('../dev/mock-tauri');

/** Problems with the file are reported later, when the app reads all settings. */
async function storedLanguage(): Promise<unknown> {
  try {
    const path = await join(await appConfigDir(), 'settings.json');
    if (!(await exists(path))) return undefined;
    return (JSON.parse(new TextDecoder().decode(await readFile(path))) as { language?: unknown } | null)?.language;
  } catch {
    return undefined;
  }
}

setLocale(chooseLocale(await storedLanguage(), navigator.languages));
document.documentElement.lang = locale();
// Monaco looks up its texts while its modules load, so the translation has to be complete before.
// A plain import in main.ts is not enough: the bundler moves Monaco into chunks that run earlier.
if (locale() === 'de') await import('monaco-editor/nls/lang/de');

await import('./main');
