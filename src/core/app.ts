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

import type { monaco } from './monaco-setup';
import type { Settings } from '../settings/settings';
import type { StatusBar } from '../ui/statusbar';
import type { Tabs } from './tabs';

/** What the parts of the page share. */
export interface App {
  settings: Settings;
  readonly editor: monaco.editor.IStandaloneCodeEditor;
  readonly statusBar: StatusBar;
  readonly tabs: Tabs;
  /** Brings the toolbar and the status bar in line with the active tab. */
  updateStatus(): void;
  /** Changes settings and stores them. */
  remember(change: Partial<Settings>): void;
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
