/*
 * Copyright 2027 Andreas Huber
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

import { Renderer, type Common } from '@freelensapp/extensions';
import type { MouseEvent } from 'react';
import type { LogKind, ObjectKind, ShowRequest } from '../common/request';
import { show } from './show';

const { Icon, MenuItem, SubMenu } = Renderer.Component;

type Props<K extends Renderer.K8sApi.KubeObject> = Common.Types.KubeObjectMenuItemProps<K>;

/** A Secret or ConfigMap as a whole, or below it one of its entries. Only an entry can be edited in NabuEdit. */
export const objectMenuItem = (kind: ObjectKind) => ({ object, toolbar }: Props<Renderer.K8sApi.Secret | Renderer.K8sApi.ConfigMap>) => {
  // Only the names of the entries are used, never their values.
  const binary = 'binaryData' in object ? object.binaryData : undefined;
  const keys = Object.keys({ ...object.data, ...binary }).sort();
  return <Item title="Open in NabuEdit" toolbar={toolbar} request={{ kind, ...placeOf(object) }} parts={keys} />;
};

/** The common log of all pods. */
export const workloadMenuItem = (kind: LogKind) => ({ object, toolbar }: Props<Renderer.K8sApi.KubeObject>) => (
  <Item title="Log in NabuEdit" toolbar={toolbar} request={{ kind, ...placeOf(object) }} />
);

export const PodMenuItem = ({ object, toolbar }: Props<Renderer.K8sApi.Pod>) => {
  const main = (object.spec?.containers ?? []).map(({ name }) => name);
  const parts = [...main, ...(object.spec?.initContainers ?? []).map(({ name }) => name)];
  // NabuEdit cannot choose between several.
  return <Item title="Log in NabuEdit" toolbar={toolbar} request={{ kind: 'Pod', ...placeOf(object), part: main[0] }} parts={parts.length > 1 ? parts : []} />;
};

const placeOf = ({ metadata }: Renderer.K8sApi.KubeObject) => ({ name: metadata.name, namespace: metadata.namespace ?? 'default' });

function Item({ title, toolbar, request, parts = [] }: { title: string; toolbar?: boolean; request: Omit<ShowRequest, 'clusterId'>; parts?: string[] }) {
  // The click on a part must not count as one on the item around it as well.
  const open = (wanted: typeof request) => (event: MouseEvent) => {
    event.stopPropagation();
    void show(wanted);
  };
  return (
    <MenuItem onClick={open(request)}>
      {/* A tooltip would cover the submenu, which opens in the same place. */}
      <Icon material="edit_note" interactive={toolbar} tooltip={toolbar && parts.length === 0 && title} />
      <span className="title">{title}</span>
      {parts.length > 0 && (
        <>
          <Icon className="arrow" material="keyboard_arrow_right" />
          <SubMenu>
            {/* The toolbar only shows the icon, so the submenu says what it is. */}
            {toolbar && (
              <MenuItem onClick={open(request)}>
                <span>{title}</span>
              </MenuItem>
            )}
            {parts.map((part) => (
              <MenuItem key={part} onClick={open({ ...request, part })}>
                <span>{part}</span>
              </MenuItem>
            ))}
          </SubMenu>
        </>
      )}
    </MenuItem>
  );
}
