# @qajitsu/adapter-knowledge-lancedb

## 0.7.0

### Patch Changes

- Updated dependencies [309d9eb]
- Updated dependencies [ff4d5af]
  - @qajitsu/core@0.7.0

## 0.6.0

### Patch Changes

- Updated dependencies [bca9c5f]
- Updated dependencies [7264318]
- Updated dependencies [199f95d]
- Updated dependencies [6765aa2]
  - @qajitsu/core@0.6.0

## 0.5.0

### Patch Changes

- Updated dependencies [471a9cd]
  - @qajitsu/core@0.5.0

## 0.4.0

### Patch Changes

- Updated dependencies [d144201]
- Updated dependencies [5a6d2d6]
- Updated dependencies [bf0daac]
- Updated dependencies [9099bbc]
- Updated dependencies [d45199f]
- Updated dependencies [2b8d9e0]
- Updated dependencies [bb47de9]
- Updated dependencies [9138364]
- Updated dependencies [139750e]
- Updated dependencies [c06c070]
- Updated dependencies [a3368b0]
- Updated dependencies [75e25c5]
- Updated dependencies [cadb4b8]
- Updated dependencies [46bfe4d]
- Updated dependencies [0521d91]
- Updated dependencies [2fe5564]
- Updated dependencies [6ed19d2]
- Updated dependencies [930d976]
- Updated dependencies [b47e6a4]
  - @qajitsu/core@0.4.0

## 0.3.0

### Patch Changes

- Updated dependencies [cb7c374]
- Updated dependencies [5d8dd94]
- Updated dependencies [51fc3c7]
- Updated dependencies [fb7628a]
  - @qajitsu/core@0.3.0

## 0.2.0

### Patch Changes

- @qajitsu/core@0.2.0

## 0.1.0

### Minor Changes

- d5a352c: `qj knowledge add|sync|remove|reset|reindex|list|search`: a per-project knowledge base with incremental sync by content hash, full or hybrid retrieval by size, embedding model checks, masking of secrets (including test account passwords from environment profiles) and a one-time confirmation for cloud embedding models. `qj status` shows its sources, mode and last sync.
- de3be18: Knowledge base foundations (ADR-0007): `VectorStore` and `Embedder` interfaces with a shared contract suite, document extraction (Markdown, text, HTML, DOCX, OpenAPI per operation) with credential masking and never-indexed files, the `knowledge` section of `qa.project.yaml`, `createEmbedder` in the models layer, and `@qajitsu/adapter-knowledge-lancedb`, the default store embedded in the process.
- 9876a31: LanceDB, the default knowledge store, is no longer part of the CLI installation (REQ-GEN-11/AC1). It is installed
  with `qj plugin add knowledge-lancedb`, or by `qj setup` for a project with a knowledge base. This takes the
  published CLI from 389 MB to 141 MB. The adapter takes `@qajitsu/core` as a peer dependency. Plugin manifests can
  list `omit_optional`: optional dependencies the plugin never loads, which are installed as empty packages. LanceDB
  uses it for its own embedding helpers, so the installed plugin is 245 MB instead of 607 MB. A plugin's manifest is
  read from its tarball and checked before npm runs.

### Patch Changes

- 248cbe1: PDF documents with a text layer are added to the knowledge base page by page (scans are skipped with the reason). The LanceDB store selects its score columns explicitly; a scale benchmark (`bench/knowledge-scale.mjs`) measures search on 1 million chunks.
- 1384f6e: Plugins installed on demand (REQ-GEN-11). `@qajitsu/core` adds `PLUGIN_API_VERSION`, `PLUGIN_TYPES`,
  `parsePluginManifest` and `PluginError`. Every adapter package now carries its plugin manifest under
  `qajitsu.plugin`. The CLI adds `qj plugin list|add|remove`, which installs the version a release pins from the npm
  registry, checked against its published checksum and without install scripts. `qj doctor` names missing plugins and
  `--fix` installs them, `qj setup` installs the plugins a project needs, runs record the plugin versions they used,
  and `qj knowledge` loads its stores and sources through the plugin loader.
- Updated dependencies [322dcb3]
- Updated dependencies [18f9746]
- Updated dependencies [6da421c]
- Updated dependencies [fbf85d7]
- Updated dependencies [c3aea49]
- Updated dependencies [aabdb96]
- Updated dependencies [44e4d71]
- Updated dependencies [016d940]
- Updated dependencies [7384885]
- Updated dependencies [f65a8a4]
- Updated dependencies [9a6d3dc]
- Updated dependencies [f3cf459]
- Updated dependencies [7a85b02]
- Updated dependencies [71f8b88]
- Updated dependencies [f431a44]
- Updated dependencies [e6bc0fd]
- Updated dependencies [b85692f]
- Updated dependencies [8125f74]
- Updated dependencies [a3ab148]
- Updated dependencies [cb3a977]
- Updated dependencies [068ee8d]
- Updated dependencies [4585559]
- Updated dependencies [e387a21]
- Updated dependencies [20ae077]
- Updated dependencies [730f710]
- Updated dependencies [5661a8c]
- Updated dependencies [ac46226]
- Updated dependencies [47fac1e]
- Updated dependencies [7de9efc]
- Updated dependencies [c268171]
- Updated dependencies [693612b]
- Updated dependencies [b17d302]
- Updated dependencies [1b0fc13]
- Updated dependencies [f26a0ad]
- Updated dependencies [1595612]
- Updated dependencies [1049e36]
- Updated dependencies [0a4b201]
- Updated dependencies [59cba3d]
- Updated dependencies [856f330]
- Updated dependencies [44af6d7]
- Updated dependencies [9e47208]
- Updated dependencies [2abbf5d]
- Updated dependencies [2acbc70]
- Updated dependencies [0efd727]
- Updated dependencies [d5a352c]
- Updated dependencies [1d4802f]
- Updated dependencies [de3be18]
- Updated dependencies [e27cccf]
- Updated dependencies [2d298c8]
- Updated dependencies [dcca1a0]
- Updated dependencies [3c66a3b]
- Updated dependencies [112d074]
- Updated dependencies [b13168a]
- Updated dependencies [69a6c09]
- Updated dependencies [52ebfb2]
- Updated dependencies [8a03150]
- Updated dependencies [adb1475]
- Updated dependencies [24d21c4]
- Updated dependencies [be9804d]
- Updated dependencies [3ec9d51]
- Updated dependencies [9876a31]
- Updated dependencies [1384f6e]
- Updated dependencies [016c6f1]
- Updated dependencies [a22d313]
- Updated dependencies [df9aa5c]
- Updated dependencies [ea69cf8]
- Updated dependencies [32c1b62]
- Updated dependencies [254a8c8]
- Updated dependencies [6fb3db3]
- Updated dependencies [6f00289]
- Updated dependencies [353a30c]
- Updated dependencies [7bdae8c]
- Updated dependencies [28ab015]
- Updated dependencies [5c6c8f2]
- Updated dependencies [cbd6fbb]
- Updated dependencies [5c6c8f2]
- Updated dependencies [5c6c8f2]
- Updated dependencies [b447614]
- Updated dependencies [76edd93]
- Updated dependencies [ef6861b]
- Updated dependencies [15a7965]
- Updated dependencies [ee9111a]
- Updated dependencies [b5b577c]
- Updated dependencies [0ecb802]
- Updated dependencies [fc55fef]
- Updated dependencies [08e6842]
- Updated dependencies [5cd2348]
- Updated dependencies [24308e8]
- Updated dependencies [c2d6ffe]
- Updated dependencies [1fc2482]
  - @qajitsu/core@0.1.0
