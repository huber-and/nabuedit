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

import { errorText, type App } from '../core/app';
import { t } from '../core/i18n';
import { hasUnsavedText, type DocumentTab, type FileTab } from '../core/tabs';
import type { Compared, Comparing } from '../compare/comparing';
import { MAX_LOG_LINES } from '../kube/kube';
import type { KubeTabs } from '../kube/kube-tabs';
import { describeObject } from '../kube/kube-text';
import type { Logs } from '../logs/logs';
import type { FilterInput } from '../logs/log-view';
import { call, type OpenRequest, type OpenSource, type StreamSource } from '../platform/backend';
import { confirmSecrets } from '../ui/dialogs';
import type { Documents } from './documents';

type Request<T extends OpenRequest['type']> = Extract<OpenRequest, { type: T }>;

/**
 * Shows what came from outside: files from the Finder, the Dock or the terminal, comparisons from the terminal, and
 * whatever an AI assistant asks for through `nabuedit --mcp`. Nothing goes back to the one who asked.
 */
export function createOpenRequests(app: App, parts: { documents: Documents; comparing: Comparing; kubeTabs: KubeTabs; logs: Logs }) {
  const { statusBar, tabs } = app;
  const { documents, comparing, kubeTabs, logs } = parts;
  let queue: Promise<void> = Promise.resolve();

  /** One after the other, so that a comparison does not get in the way of the next request. */
  function handle(): Promise<void> {
    queue = queue.then(async () => {
      const requests = await call('take_open_requests');
      const files = requests.flatMap((request) => (isPlainFile(request) ? [request.source.path] : []));
      await documents.openPaths(files);
      for (const request of requests) if (!isPlainFile(request)) await show(request);
    }).catch((error: unknown) => statusBar.error(errorText(error)));
    return queue;
  }

  async function show(request: OpenRequest): Promise<void> {
    let shown = false;
    try {
      shown = (await mayShow(request)) && (await comparing.closeComparison()) && (await showNow(request));
    } catch (error) {
      statusBar.error(`${t('Öffnen fehlgeschlagen.', 'Opening failed.')} ${errorText(error)}`);
    }
    if (shown) return;
    if (request.type === 'compare' && request.token) void call('release_waiters', { path: request.token });
    if (request.type === 'log' && 'stream' in request.source) void call('close_stream', { address: request.source.stream.address });
  }

  /** The choice of the user is what allows to decode a Secret. Here another program has made it. */
  async function mayShow(request: OpenRequest): Promise<boolean> {
    const sources = request.type === 'compare' ? [request.left, request.right] : [request.source];
    const secrets = sources.flatMap((source) => ('kube' in source && source.kube.kind === 'Secret' ? [describeObject(source.kube)] : []));
    if (secrets.length === 0 || (await confirmSecrets(secrets))) return true;
    statusBar.info(t('Das Secret wurde nicht gelesen.', 'The Secret was not read.'));
    return false;
  }

  function showNow(request: OpenRequest): Promise<boolean> {
    switch (request.type) {
      case 'open': return showTab(request);
      case 'compare': return showComparison(request);
      case 'log': return showLog(request);
    }
  }

  async function showTab({ source, line }: Request<'open'>): Promise<boolean> {
    const tab = await open(source);
    if (line !== undefined && tab.kind === 'document') await logs.goToLine(tab, line);
    return true;
  }

  async function showComparison({ left, right, token }: Request<'compare'>): Promise<boolean> {
    const side = async (source: OpenSource): Promise<Compared> => ('text' in source ? { kind: 'text', ...source.text } : open(source));
    const sides = [await side(left), await side(right)] as const;
    return comparing.compareWith(...sides, token);
  }

  async function showLog({ source, at, from, to, level, query }: Request<'log'>): Promise<boolean> {
    // An earlier time is often beyond the lines that are read otherwise.
    const tab = 'stream' in source ? openStream(source.stream, at) : await open(source, at || from ? MAX_LOG_LINES : undefined);
    if (tab.kind !== 'document') {
      statusBar.error(t(`„${tab.title}“ ist kein Text.`, `“${tab.title}” is not a text.`));
      return false;
    }
    const input: FilterInput = { query, level, from, to };
    if (Object.values(input).some(Boolean)) logs.showFilter(tab, input);
    // It would hide what was asked for.
    else if (tab.filter) logs.closeFilter(tab);
    if (at && !('stream' in source)) await logs.goToTime(tab, at);
    return true;
  }

  /** Opens at once, with or without lines. */
  function openStream({ title, address }: StreamSource['stream'], at: string): DocumentTab {
    const replaced = tabs.active;
    const tab = tabs.addSaved('', title.trim() || t('Live-Log', 'Live Log'), 'log');
    tabs.activate(tab);
    logs.openStream(tab, address, at);
    documents.removeBlank(replaced);
    return tab;
  }

  async function open(source: Exclude<OpenSource, { text: unknown }>, lines?: number): Promise<FileTab> {
    if ('kube' in source) {
      statusBar.info(t(`${describeObject(source.kube)} wird gelesen …`, `Reading ${describeObject(source.kube)} …`));
      return (await kubeTabs.openRefs([source.kube], lines))[0]!;
    }
    const tab = await documents.openPath(source.path);
    // Often the assistant has just written the file. The user should see that, unless own changes would be lost.
    if (!(tab.kind === 'document' && tab.follower) && (await documents.changedOnDisk(tab))) {
      if (!hasUnsavedText(tab)) await documents.reloadTab(tab);
      else void documents.checkFiles();
    }
    return tab;
  }

  return { handle };
}

function isPlainFile(request: OpenRequest): request is Request<'open'> & { source: { path: string } } {
  return request.type === 'open' && 'path' in request.source && request.line === undefined;
}
