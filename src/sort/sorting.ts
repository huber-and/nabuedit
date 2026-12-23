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
import type { FormatOptions } from '../format/format';
import { sortKeys, type SortOptions } from '../format/transform';
import type { LanguageId } from '../languages/detect';
import { orderAt, type SortOrder } from './sort-orders';

export const canSort = (language: string | undefined): boolean => language === 'json' || language === 'jsonc' || language === 'yaml';

export interface Sorted {
  readonly text: string;
  /** What each document of the text was sorted by. Undefined where no format fits. */
  readonly orders: ReadonlyArray<SortOrder | undefined>;
}

/** Sorts a text. The format is asked for by the first level of each document and its number, from 0. */
export async function sortText(
  language: LanguageId,
  text: string,
  options: FormatOptions,
  find: (keys: readonly string[], index: number) => SortOrder | undefined,
  at?: SortOptions['at'],
): Promise<Sorted> {
  const orders: Array<SortOrder | undefined> = [];
  const sorted = await sortKeys(language, text, options, {
    order: (keys) => {
      const order = find(keys, orders.length);
      orders.push(order);
      return order ? (path) => orderAt(order, path) : () => [];
    },
    at,
  });
  return { text: sorted, orders };
}

/** Names the formats used, or undefined when everything was sorted by name. */
export function describeOrders(orders: ReadonlyArray<SortOrder | undefined>): string | undefined {
  const names = new Set(orders.flatMap((order) => (order ? [order.name] : [])));
  return names.size ? `${t('Sortierung', 'Sort order')}: ${[...names].join(', ')}` : undefined;
}
