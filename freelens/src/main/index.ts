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

import { Main } from '@freelensapp/extensions';
import { SHOW_CHANNEL, type ShowRequest } from '../common/request';
import { argumentsFor, findNabuEdit, run } from './nabuedit';

class NabuEditIpc extends Main.Ipc {}

/** Starts NabuEdit, which a page of Freelens cannot do itself. */
export default class NabuEditMain extends Main.LensExtension {
  onActivate() {
    NabuEditIpc.createInstance(this).handle(SHOW_CHANNEL, (_event, request: ShowRequest) => show(request));
  }
}

async function show(request: ShowRequest): Promise<string | null> {
  const cluster = Main.Catalog.getClusterById(request.clusterId);
  if (!cluster) return 'Freelens does not know the cluster any more.';
  const program = findNabuEdit(process.platform, process.env);
  if (!program) return 'NabuEdit is not installed. Get it from https://github.com/huber-and/nabuedit/releases';
  // With the PATH of the user's shell, so that programs for signing in are found.
  return run(program, argumentsFor(request, cluster), await Main.Shell.getEnvironment());
}
