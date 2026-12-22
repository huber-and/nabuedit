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
import type { Documents } from '../documents/documents';
import { t } from '../core/i18n';
import type { Kube, KubeContent, KubeSource } from './kube';
import { pickKubeObjects } from './kube-picker';
import { isLogRef, sameObject, titleOf } from './kube-text';
import { detectLanguage, languageFromFileName } from '../languages/detect';
import { hasUnsavedText, type DocumentTab } from '../core/tabs';
import type { Logs } from '../logs/logs';

type Loaded = ReadonlyArray<{ readonly ref: KubeSource; readonly content: KubeContent }>;

/** Opens objects of a cluster, single entries of them, and logs of pods as tabs. */
export function createKubeTabs(app: App, kube: Kube, documents: Documents, logs: Logs) {
  const { statusBar, tabs } = app;
  let reading = false;

  /** Read from a cluster, so it counts as saved. Log, entry by its name, otherwise the YAML of the object. */
  function openObject(origin: KubeSource, { text, position }: KubeContent): DocumentTab {
    const { key } = origin;
    const language = isLogRef(origin) ? 'log' : key === undefined ? 'yaml' : (languageFromFileName(key) ?? detectLanguage(text));
    const tab = tabs.addSaved(text, titleOf(origin), language);
    tab.origin = origin;
    tab.position = position;
    return tab;
  }

  async function openKube(): Promise<void> {
    if (reading) return;
    reading = true;
    const config = await kube.contexts().finally(() => (reading = false));
    if (config.contexts.length === 0) return statusBar.error(t('Die kubeconfig enthält keinen Kontext.', 'The kubeconfig contains no context.'));
    // Another dialog or a comparison may have been opened meanwhile.
    if (document.querySelector('dialog[open]')) return;
    const loaded = await pickKubeObjects(kube, config, load);
    if (loaded) show(loaded);
  }

  /** Opens what is known by name. Of a log at least the given number of lines. */
  async function openRefs(refs: KubeSource[], lines?: number): Promise<DocumentTab[]> {
    return show(await load(refs, lines), lines !== undefined);
  }

  function load(refs: KubeSource[], lines?: number): Promise<Loaded> {
    return Promise.all(refs.map(async (ref) => ({ ref, content: await kube.read(ref, lines) })));
  }

  function show(loaded: Loaded, longer = false): DocumentTab[] {
    const replaced = tabs.active;
    const opened = loaded.map(({ ref, content }) => {
      const existing = tabs.all.find((tab) => tab.kind === 'document' && tab.origin && sameObject(tab.origin, ref));
      if (existing?.kind !== 'document') return openObject(ref, content);
      // Changes that are not written yet stay.
      // A followed log is up to date, and goes on from where it is. For more lines it has to begin again.
      if (longer) logs.stopFollowing(existing);
      if (!hasUnsavedText(existing) && !existing.follower) documents.showObject(existing, content);
      return existing;
    });
    // Of several, the first: comparing then suggests it and the one beside it.
    tabs.activate(opened[0]!);
    documents.removeBlank(replaced);
    if (longer) logs.applyLogSwitches(opened[0]!);
    return opened;
  }

  return { openKube, openRefs };
}

export type KubeTabs = ReturnType<typeof createKubeTabs>;
