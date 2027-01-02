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

import { describe, expect, it } from 'vitest';
import { detectLanguage, languageFromFileName, languageOfFile } from '../src/languages/detect';

describe('detectLanguage', () => {
  it.each([
    ['{"a":1}', 'json'],
    ['  [1, 2]\n', 'json'],
    ['123', 'plaintext'],
    ['{"a": 1,}', 'json'],
    ['{}', 'json'],
    ['[Note] call back', 'plaintext'],
    ['{{ .Values.name }}', 'plaintext'],
    ['<root/>', 'xml'],
    ['<?xml version="1.0"?>\n<a/>', 'xml'],
    ['a: 1\nb:\n  - x\n', 'yaml'],
    ['a: 1\r\nb: 2\r\n', 'yaml'],
    ['# comment\nkey: |\n  free text here\n', 'yaml'],
    ['---\n- one\n- two\n', 'yaml'],
    ['- name: x\n  image: y\n', 'yaml'],
    ['- one\n- two\n', 'plaintext'],
    ['key: value\nThis is a plain sentence.', 'plaintext'],
    ['https://example.com/path', 'plaintext'],
    ['2026-01-01 12:00:00 INFO started', 'log'],
    ['2026-01-01T12:00:00Z ERROR x\njava.lang.Error: y\n\tat a.B(C.java:1)\n', 'log'],
    ['{"level":"info","msg":"a"}\n{"level":"warn","msg":"b"}\n', 'log'],
    ['10.0.0.1 - - [10/Oct/2026:13:55:36 +0000] "GET / HTTP/1.1" 200 12', 'log'],
    ['02-Dec-2026 15:16:45.830 INFORMATION [main] a.B.c started\n\tx.Y: z\n', 'log'],
    ['= Title\n:toc:\n\nText', 'asciidoc'],
    ['Intro\n\n== Section\n', 'asciidoc'],
    ['[source,yaml]\n----\na: 1\n----', 'asciidoc'],
    ['a: 1\nb: |\n  == no section\n', 'yaml'],
    ['x == y', 'plaintext'],
    ['#!/usr/bin/env bash\nset -e\n', 'shell'],
    ['#!/bin/sh\n', 'shell'],
    ['#!/usr/bin/env python3\nprint(1)\n', 'plaintext'],
    ['', 'plaintext'],
  ])('%j -> %s', (text, expected) => expect(detectLanguage(text)).toBe(expected));
});

it('maps file extensions', () => {
  expect(languageFromFileName('Values.YML')).toBe('yaml');
  expect(languageFromFileName('a.b.json')).toBe('json');
  expect(languageFromFileName('deploy.sh')).toBe('shell');
  expect(languageFromFileName('V1__init.sql')).toBe('sql');
  expect(languageFromFileName('php.ini')).toBe('ini');
  expect(languageFromFileName('Cargo.toml')).toBe('toml');
  expect(languageFromFileName('application.properties')).toBe('properties');
  expect(languageFromFileName('Makefile')).toBeUndefined();
});

describe('languageOfFile', () => {
  it('looks at many short lines only once', () => {
    const start = performance.now();
    expect(languageOfFile('/a/b.json', `[\n${'1,\n'.repeat(33_000)}1]`)).toBe('json');
    // It took seconds when every line was a new start.
    expect(performance.now() - start).toBeLessThan(500);
  });

  it.each([
    ['/a/Dockerfile', '', 'dockerfile'],
    ['/a/Dockerfile.dev', '', 'dockerfile'],
    ['/a/main.tf', '', 'hcl'],
    ['/a/.env.local', '', 'properties'],
    ['/a/.gitignore', '', 'ini'],
    ['/a/tsconfig.json', '{}', 'jsonc'],
    ['/a/tsconfig.base.json', '{}', 'jsonc'],
    ['/a/b.json', '{\n  // note\n  "a": 1\n}', 'jsonc'],
    ['/a/b.json', '{"url": "https://x/y"}', 'json'],
    ['/a/b.json', '{\n"a": "\\" // x", "b": "/* y */"\n}', 'json'],
    ['/a/b.json', '{"a": "broken // x\n}', 'json'],
    ['/a/b.json', '{"a": 1} /* y */', 'jsonc'],
    ['/a/b.json5', '{a: 1}', 'json5'],
    ['/chart/templates/deployment.yaml', 'kind: Deployment', 'helm'],
    ['/a/values.yaml', 'name: {{ .Release.Name }}', 'helm'],
    ['/a/values.yaml', 'name: x', 'yaml'],
    ['/chart/templates/_helpers.tpl', '', 'helm'],
    ['C:\\a\\data.CSV', '', 'csv'],
    ['/a/b.tsv', '', 'tsv'],
    ['/a/b.mjs', '', 'javascript'],
    ['/a/b.tsx', '', 'typescript'],
    ['/a/b.ps1', '', 'powershell'],
    ['/a/b.proto', '', 'proto'],
    ['/a/unknown', 'a: 1\n', 'yaml'],
  ])('%s', (path, text, language) => {
    expect(languageOfFile(path, text)).toBe(language);
  });
});
