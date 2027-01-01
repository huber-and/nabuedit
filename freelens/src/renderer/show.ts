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
import { SHOW_CHANNEL, type ShowRequest } from '../common/request';

export class NabuEditIpc extends Renderer.Ipc {}

/** Asks main to start NabuEdit, and tells the user if that failed. */
export async function show(request: Omit<ShowRequest, 'clusterId'>): Promise<void> {
  const clusterId = Renderer.Catalog.getActiveCluster()?.id;
  if (clusterId === undefined) return;
  try {
    const problem: string | null = await NabuEditIpc.getInstance().invoke(SHOW_CHANNEL, { ...request, clusterId } satisfies ShowRequest);
    if (problem) Renderer.Component.Notifications.error(`NabuEdit: ${problem}`);
  } catch (error) {
    Renderer.Component.Notifications.error(`NabuEdit: ${String(error)}`);
  }
}
