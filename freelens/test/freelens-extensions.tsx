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

import type { ReactNode } from 'react';
import { vi } from 'vitest';

/** Stands in for Freelens, as far as the tests need it. */
const plain = ({ children, onClick }: { children?: ReactNode; onClick?: () => void }) => <div onClick={onClick}>{children}</div>;

export const Common = { App: { isLinux: false } };

export const Renderer = {
  Catalog: { getActiveCluster: vi.fn(() => ({ id: 'cluster-1' })) },
  Component: {
    Icon: ({ tooltip }: { tooltip?: string | false }) => (tooltip ? <i>{`tooltip: ${tooltip}`}</i> : null),
    MenuItem: plain,
    SubMenu: plain,
    Notifications: { error: vi.fn() },
  },
  Ipc: class {},
  K8sApi: { menuItemFor: vi.fn(() => ({})) },
  LensExtension: class {},
};
