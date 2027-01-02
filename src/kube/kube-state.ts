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
import type { DocumentTab } from '../core/tabs';
import type { KubeSource } from './kube-text';

/** What Kubernetes keeps in a text tab. */
declare module '../core/tabs' {
  interface DocumentParts {
    /** Read from a cluster. Locked until the user asks to edit a single entry, and saved only as a file of its own. */
    origin?: KubeSource;
    /** Set while an entry is edited: the text in the cluster that the changes are based on. */
    editing?: { readonly text: string };
  }
}

/** Whether the tab shows something that cannot be changed now: from a cluster, or from a program that still sends more. */
export const isLocked = (tab: DocumentTab) => (tab.origin !== undefined && !tab.editing) || tab.stream?.open === true;

export const lockReason = (tab: DocumentTab) =>
  tab.stream
    ? t('Das Log kommt von einem anderen Programm und ist schreibgeschützt, bis es zu Ende ist.', 'The log comes from another program and is read-only until it ends.')
    : t('Das Objekt aus dem Cluster ist schreibgeschützt.', 'The object from the cluster is read-only.');

/** The name that tells what kind of document it is. An entry of a cluster object is often named like a file. */
export function fileNameOf(tab: DocumentTab): string {
  return tab.path?.split(/[\\/]/).pop() ?? tab.origin?.key ?? '';
}
