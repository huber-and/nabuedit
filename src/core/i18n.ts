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

export type Locale = 'de' | 'en';

let current: Locale = 'de';

/**
 * Many texts are read while their module loads, so this has to run before any of those modules.
 * That is why another language takes effect at the next start.
 */
export function setLocale(locale: Locale): void {
  current = locale;
}

export function locale(): Locale {
  return current;
}

/** Both texts side by side, so that none can be forgotten. */
export function t(de: string, en: string): string {
  return current === 'de' ? de : en;
}

/** `setting` comes from the settings file and may be anything. */
export function chooseLocale(setting: unknown, preferred: readonly string[]): Locale {
  if (setting === 'de' || setting === 'en') return setting;
  const match = preferred.map((tag) => tag.slice(0, 2).toLowerCase()).find((tag) => tag === 'de' || tag === 'en');
  return match === 'de' ? 'de' : 'en';
}
