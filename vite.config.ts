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

import { defineConfig } from 'vite';

export default defineConfig({
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  // Monaco ships its own copy of DOMPurify. This replaces it with the package, whose version
  // `overrides` in package.json sets, so that security fixes reach the app.
  resolve: { alias: [{ find: /^\.\/dompurify\/dompurify\.js$/, replacement: 'dompurify' }] },
  worker: { format: 'es' },
  build: {
    // WKWebView on macOS 12+ and the evergreen WebView2.
    target: ['safari15.4', 'chrome111'],
    chunkSizeWarningLimit: 4000,
  },
});
