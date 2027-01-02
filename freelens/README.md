# NabuEdit for Freelens

Opens Secrets, ConfigMaps and logs from [Freelens](https://freelens.app) in the text editor
[NabuEdit](https://github.com/huber-and/nabuedit).

- **Secrets and ConfigMaps:** *Open in NabuEdit* in the menu of the object shows it as a whole, Secrets decoded. The submenu opens a
  single entry. An entry can be edited: NabuEdit shows the difference, asks, makes a backup and writes it back to the cluster.
- **Logs:** *Log in NabuEdit* in the menu of a Pod, Deployment, StatefulSet or DaemonSet.

Freelens only passes on names and where the kubeconfig is. NabuEdit reads the content with your installed `kubectl`, and asks before it
decodes a Secret.

## Requirements

- Freelens 2.2 or later
- [NabuEdit](https://github.com/huber-and/nabuedit/releases) of the same version or later, in the usual folder of its installer, on
  macOS or Windows. There is no NabuEdit for Linux, so the extension adds no menu items there
- `kubectl`

A cluster that Freelens only reaches through a proxy from its own settings does not work, because NabuEdit connects directly.

## Installing

Download `huber-and-freelens-nabuedit-….tgz` from the [releases of NabuEdit](https://github.com/huber-and/nabuedit/releases). In
Freelens, open *Extensions*, enter the path of the file and press *Install*. The extension has the version of the NabuEdit it was
released with.

## Development

```sh
npm install
npm run check
npm test
npm run build
```

Enter the path of this folder in *Extensions* instead of a file. Freelens then loads the extension from here, and again after each
build. React, MobX and Electron have to stay at the versions of the Freelens release that `@freelensapp/extensions` belongs to.

## Licence

Apache License 2.0, see [LICENSE](LICENSE). `build/vite-plugin-host-modules.mjs` comes from the
[example extension of Freelens](https://github.com/freelensapp/freelens-example-extension) under the MIT licence, see
[build/LICENSE](build/LICENSE).
