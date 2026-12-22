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
import { hasUnsavedText } from '../core/tabs';
import type { Command } from '../ui/commands';
import type { KubeEdit } from './kube-edit';
import type { KubeTabs } from './kube-tabs';

/** Opening objects of a cluster and changing single entries. */
export function kubeCommands(kubeTabs: KubeTabs, kubeEdit: KubeEdit): Command[] {
  return [
    {
      id: 'openKube', label: t('Aus Kubernetes öffnen …', 'Open from Kubernetes …'), run: kubeTabs.openKube,
      menu: { in: 'kube', group: 0, order: 10 }, toolbar: { icon: 'cloud-download', group: 0, order: 30 },
    },
    {
      id: 'editEntry', label: t('Eintrag bearbeiten / Bearbeiten beenden', 'Edit Entry / Stop Editing'), run: kubeEdit.toggleEdit,
      enabled: ({ document }) => document?.origin?.key !== undefined, menu: { in: 'kube', group: 1, order: 10 },
    },
    {
      id: 'writeEntry', label: t('In den Cluster schreiben …', 'Write to Cluster …'), run: kubeEdit.writeActive,
      enabled: ({ document }) => document?.editing !== undefined && hasUnsavedText(document), menu: { in: 'kube', group: 1, order: 20 },
    },
    { id: 'kubeBackups', label: t('Cluster-Backups …', 'Cluster Backups …'), run: kubeEdit.showBackups, menu: { in: 'kube', group: 2, order: 10 } },
  ];
}
