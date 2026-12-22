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
import { element, labelled } from '../ui/dom';
import { Modal } from '../ui/modal';
import type { FileTab } from '../core/tabs';

/** Asks for the two tabs to compare. Resolves to undefined when cancelled. */
export function pickTabs(
  documents: FileTab[],
  preferred: FileTab | undefined,
): Promise<[FileTab, FileTab] | undefined> {
  const modal = new Modal('compare-picker');
  const left = select(documents);
  const right = select(documents);
  const start = preferred ? documents.indexOf(preferred) : 0;
  left.selectedIndex = start;
  right.selectedIndex = (start + 1) % documents.length;

  const submit = modal.submit(t('Vergleichen', 'Compare'));
  const validate = () => (submit.disabled = left.value === right.value);
  left.addEventListener('change', validate);
  right.addEventListener('change', validate);

  return modal.show(t('Tabs vergleichen', 'Compare Tabs'), [labelled(t('Links', 'Left'), left), labelled(t('Rechts', 'Right'), right), modal.actions(modal.cancel(), submit)], {
    focus: () => left.focus(),
    result: (value) => (value === 'ok' ? [documents[left.selectedIndex]!, documents[right.selectedIndex]!] : undefined),
  });
}

function select(documents: FileTab[]): HTMLSelectElement {
  const node = element('select');
  documents.forEach((tab, index) => node.add(new Option(tab.title, String(index))));
  return node;
}
