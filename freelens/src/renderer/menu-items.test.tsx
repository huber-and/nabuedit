// @vitest-environment jsdom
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

import { Renderer } from '@freelensapp/extensions';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { objectMenuItem, PodMenuItem, workloadMenuItem } from './menu-items';
import { NabuEditIpc } from './show';

const invoke = vi.fn();
const metadata = { name: 'db', namespace: 'shop' };
const sent = () => invoke.mock.lastCall;
const Secret = objectMenuItem('Secret');

beforeEach(() => {
  invoke.mockReset().mockResolvedValue(null);
  NabuEditIpc.getInstance = (() => ({ invoke })) as never;
});
afterEach(cleanup);

test('opens a Secret, or one entry of it, and passes no value on', () => {
  render(<Secret object={{ metadata, data: { user: 'czNjcmV0', password: 'czNjcmV0' } } as never} />);
  fireEvent.click(screen.getByText('Open in NabuEdit'));
  expect(sent()).toEqual(['show', { clusterId: 'cluster-1', kind: 'Secret', name: 'db', namespace: 'shop' }]);
  fireEvent.click(screen.getByText('password'));
  expect(sent()).toEqual(['show', { clusterId: 'cluster-1', kind: 'Secret', name: 'db', namespace: 'shop', part: 'password' }]);
  // Not the item around it as well.
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(invoke.mock.calls)).not.toContain('czNjcmV0');
});

test('lists the binary entries of a ConfigMap, and copes with an empty one', () => {
  const ConfigMap = objectMenuItem('ConfigMap');
  render(<ConfigMap object={{ metadata, data: { b: '' }, binaryData: { a: '' } } as never} />);
  expect(screen.getAllByText(/^[ab]$/).map((item) => item.textContent)).toEqual(['a', 'b']);
  cleanup();
  render(<ConfigMap object={{ metadata } as never} />);
  expect(screen.getByText('Open in NabuEdit')).toBeDefined();
});

test('shows the log of a workload and of the containers of a pod', () => {
  const Deployment = workloadMenuItem('Deployment');
  render(<Deployment object={{ metadata } as never} />);
  fireEvent.click(screen.getByText('Log in NabuEdit'));
  expect(sent()![1]).toMatchObject({ kind: 'Deployment', name: 'db' });
  cleanup();
  render(<PodMenuItem object={{ metadata, spec: { containers: [{ name: 'app' }, { name: 'proxy' }], initContainers: [{ name: 'init' }] } } as never} />);
  fireEvent.click(screen.getByText('Log in NabuEdit'));
  expect(sent()![1]).toMatchObject({ kind: 'Pod', part: 'app' });
  fireEvent.click(screen.getByText('init'));
  expect(sent()![1]).toMatchObject({ kind: 'Pod', part: 'init' });
});

test('has a tooltip in the toolbar only where no submenu opens', () => {
  render(<Secret toolbar object={{ metadata, data: { user: '' } } as never} />);
  expect(screen.queryByText(/^tooltip/)).toBeNull();
  // The title of the item, which the toolbar hides, and the first line of the submenu.
  fireEvent.click(screen.getAllByText('Open in NabuEdit')[1]!);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(sent()![1]).not.toHaveProperty('part');
  cleanup();
  render(<Secret toolbar object={{ metadata } as never} />);
  expect(screen.getByText('tooltip: Open in NabuEdit')).toBeDefined();
});

test('tells the user what went wrong', async () => {
  invoke.mockResolvedValue('no context x');
  render(<Secret object={{ metadata } as never} />);
  fireEvent.click(screen.getByText('Open in NabuEdit'));
  await vi.waitFor(() => expect(Renderer.Component.Notifications.error).toHaveBeenCalledWith('NabuEdit: no context x'));
});
