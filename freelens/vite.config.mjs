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

import { builtinModules, isBuiltin } from 'node:module';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { hostModules } from './build/vite-plugin-host-modules.mjs';

/**
 * Vite would replace a module of Node with an empty one and only warn.
 *
 * @type {import('vite').Plugin}
 */
const noNodeInRenderer = {
  name: 'no-node-in-renderer',
  enforce: 'pre',
  resolveId(source, importer) {
    if (isBuiltin(source) || source === 'electron') this.error(`"${source}" is imported by ${importer}, but the renderer has no Node or Electron`);
    return null;
  },
};

// Two bundles: the renderer runs in a page, main in Node. The renderer is built first and clears the folder.
export default defineConfig(({ mode }) => {
  const isMain = mode === 'main';
  return {
    plugins: [hostModules(isMain ? 'main' : 'renderer'), react(), ...(isMain ? [] : [noNodeInRenderer])],
    define: isMain ? {} : { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: {
      target: 'esnext',
      minify: false,
      sourcemap: true,
      emptyOutDir: !isMain,
      lib: {
        entry: isMain ? 'src/main/index.ts' : 'src/renderer/index.tsx',
        formats: ['es'],
        fileName: () => (isMain ? 'main.js' : 'renderer.js'),
      },
      rolldownOptions: {
        external: isMain ? ['electron', /^node:/, ...builtinModules] : [],
        platform: isMain ? 'node' : 'browser',
      },
    },
  };
});
