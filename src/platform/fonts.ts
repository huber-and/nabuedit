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

import { call } from './backend';

/**
 * Installed fixed-width fonts. The flag for it in the font files is unreliable, it is missing even in
 * Monaco, so the widths are measured. That also leaves out fonts the WebView cannot use.
 */
export async function monospaceFonts(): Promise<string[]> {
  const families = await call('font_families');
  const context = document.createElement('canvas').getContext('2d')!;
  return families.filter((family) => {
    // The fallback is proportional, so a font without these letters fails the test.
    context.font = `40px "${family.replace(/["\\]/g, '')}", serif`;
    const [narrow, ...wide] = ['iiii', 'WWWW', 'm0.l'].map((text) => context.measureText(text).width);
    return wide.every((width) => Math.abs(width - narrow!) < 0.5);
  });
}
