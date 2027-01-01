# Contributing

Thanks for looking. Issues, questions and pull requests are welcome, also a plain "this file does not open properly". For
security issues, see [SECURITY.md](SECURITY.md). For a larger feature, please open an issue first.

Never attach real secrets, kubeconfig files or logs with personal data to an issue.

## Building

The [README](README.md#development) lists the requirements and commands. `npm run dev` is enough for most work on the page: it
runs in a normal browser, with a stand-in for the backend.

## Where things are

| Folder | What it holds |
| :--- | :--- |
| `src` | the page, one folder per area such as `logs`, `kube` or `compare` |
| `src-tauri` | the backend in Rust: files, `kubectl`, the terminal command and the MCP server |
| `freelens` | the extension for Freelens, with dependencies and tests of its own |
| `dev` | the stand-in for the backend, also used by the tests |
| `test` | tests of single modules; `test/app` drives the whole page |
| `docs` | the architecture documentation (arc42), published at <https://huber-and.github.io/nabuedit/> |

A feature lives in the folder of its area, together with its commands. All calls to the backend go through
`src/platform/backend.ts`.

## Tests

New behaviour comes with a test in the same pull request. Before you open it:

```bash
npm run build    # also checks the types
npm test
cargo fmt --manifest-path src-tauri/Cargo.toml
cargo clippy --all-targets --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
```

The tests need neither a network nor a cluster. The backend embeds the built page, so `npm run build` comes first. GitHub runs
the same checks, the Rust tests on macOS and Windows.

## Code

* Follow the style of the surrounding code. Comments say *why*, not *what*.
* Every new source file begins with the Apache 2.0 licence header; copy it from a neighbouring file.
* Texts of the interface exist in English and German.
* Never write the user's text to the disk unasked, and never put values from a cluster into the arguments of a process. See the
  threat model in [SECURITY.md](SECURITY.md).

## Dependencies

* Run `npm run licenses` after every change and commit `THIRD-PARTY-NOTICES.txt`. It ships with the app. This also goes for the
  pull requests of Dependabot, which do not do it.
* The npm packages and the crates of Tauri and its plugins must have the same major and minor version, otherwise
  `npm run tauri build` stops. The tests do not notice.

## Documentation

A decision that shapes the app gets a record in `docs/architecture/modules/09`: a new way to access files or clusters, a new
exception to an existing rule, a new library of weight. If you change behaviour the documentation or the README describes, update it in the same pull
request.

## Pull requests

* One topic per pull request.
* Commit messages in English and in the imperative, with a first line under about 72 characters.

Contributions are licensed under the [Apache License 2.0](LICENSE), like the project.
