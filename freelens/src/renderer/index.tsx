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

import { Common, Renderer } from '@freelensapp/extensions';
import { objectMenuItem, PodMenuItem, workloadMenuItem } from './menu-items';
import { NabuEditIpc } from './show';

const { ConfigMap, DaemonSet, Deployment, menuItemFor, Pod, Secret, StatefulSet } = Renderer.K8sApi;

export default class NabuEditRenderer extends Renderer.LensExtension {
  onActivate() {
    NabuEditIpc.createInstance(this);
  }

  // There is no NabuEdit for Linux.
  kubeObjectMenuItems = Common.App.isLinux
    ? []
    : [
        menuItemFor(Secret, { MenuItem: objectMenuItem('Secret') }),
        menuItemFor(ConfigMap, { MenuItem: objectMenuItem('ConfigMap') }),
        menuItemFor(Pod, { MenuItem: PodMenuItem }),
        menuItemFor(Deployment, { MenuItem: workloadMenuItem('Deployment') }),
        menuItemFor(StatefulSet, { MenuItem: workloadMenuItem('StatefulSet') }),
        menuItemFor(DaemonSet, { MenuItem: workloadMenuItem('DaemonSet') }),
      ];
}
