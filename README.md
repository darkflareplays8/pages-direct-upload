# pages-direct-upload

[![npm version](https://img.shields.io/npm/v/pages-direct-upload)](https://www.npmjs.com/package/pages-direct-upload)
[![bundle size](https://img.shields.io/bundlephobia/minzip/pages-direct-upload)](https://bundlephobia.com/package/pages-direct-upload)
[![license](https://img.shields.io/npm/l/pages-direct-upload)](./LICENSE)

Deploy static files to Cloudflare Pages using the Direct Upload API, from anywhere `fetch` exists — Cloudflare Workers, Node, Deno, Bun. No filesystem access, no Node built-ins.

**~17 kB minified (7 kB gzipped) • One dependency (`@noble/hashes`) • Works inside a Worker**

By [ProfessionalFlare](https://proflare.dev).

## Why `pages-direct-upload`?

* **Edge-native:** Takes files as in-memory strings or `Uint8Array`s. No `fs`, no `path`, nothing that fails to bundle for Workers.
* **Handles the hard parts:** Skips assets Cloudflare already has, batches and parallelizes uploads, retries transient failures, and refreshes the upload token when it expires.
* **Matches wrangler's hashing:** Uses the same BLAKE3-based asset hash wrangler does, checked against its implementation.

## Install

```bash
npm install pages-direct-upload
```

## Usage

```js
import { deployFiles } from "pages-direct-upload";

const result = await deployFiles(
  {
    "index.html": "<h1>hello</h1>",
    "img/logo.png": logoBytes,
    "_headers": "/*\n  X-Frame-Options: DENY\n",
  },
  {
    accountId: env.CF_ACCOUNT_ID,
    projectName: "my-site",
    apiToken: env.CF_API_TOKEN,
    branch: "main",
  }
);

console.log(result.url);
```

Create an API token with **Account → Cloudflare Pages → Edit**. The Pages project must already exist.

## API

### `deployFiles(files, options)`

Uploads the files and creates a deployment. `files` is a plain object or `Map` of path to `string` or `Uint8Array`. `_headers` and `_redirects` are sent as special form parts, not served as files.

| option | type | default | required |
| :--- | :--- | :--- | :--- |
| `accountId` | `string` | — | yes |
| `projectName` | `string` | — | yes |
| `apiToken` | `string` | — | yes |
| `branch` | `string` | — | no |
| `contentTypes` | `object` | built-in table | no |
| `maxBatchChars` | `number` | `4000000` | no |
| `concurrency` | `number` | `3` | no |
| `retries` | `number` | `5` | no |
| `skipCaching` | `boolean` | `false` | no |
| `skipIfInFlight` | `boolean` | `false` | no |
| `signal` | `AbortSignal` | — | no |
| `fetch` | `function` | global `fetch` | no |
| `baseUrl` | `string` | Cloudflare's API | no |
| `onProgress` | `function` | — | no |

Returns `{ id, url, environment, aliases, fileCount, uploaded, skipped, hashesUpserted, raw }`.

### `CloudflareApiError`

Thrown on API failures, with `label`, `status`, `code`, and `body`.

```js
import { CloudflareApiError, deployFiles } from "pages-direct-upload";

try {
  await deployFiles(files, options);
} catch (error) {
  if (error instanceof CloudflareApiError) {
    console.error(error.label, error.status, error.code);
  }
}
```

### `DeploymentInFlightError`

Thrown instead of deploying when `skipIfInFlight` is `true` and the project's latest deployment hasn't finished yet. Has a `deploymentId` property. Useful for scheduled deploys (cron) where two runs could overlap: catch it and back off instead of queueing a second deployment.

```js
import { DeploymentInFlightError, deployFiles, buildManifest, hashManifest } from "pages-direct-upload";

try {
  const result = await deployFiles(files, { ...options, skipIfInFlight: true });
} catch (error) {
  if (error instanceof DeploymentInFlightError) {
    console.log("already deploying", error.deploymentId);
  } else {
    throw error;
  }
}
```

`hashManifest(buildManifest(files).manifest)` returns a fingerprint of the file set with no network calls, so you can skip calling `deployFiles` at all when nothing changed since the last successful deploy. See the [overlap and dedup example](https://docs.proflare.dev/npm/pages-direct-upload/examples/#scheduled-deploys-without-overlap) for a complete pattern.

This check is a look-then-act against Cloudflare's own deployments list, not an atomic lock, so it narrows the overlap window rather than closing it completely.

## Browsers

Cloudflare's API does not send CORS headers, so browsers can't call it directly. Point `baseUrl` at your own proxy.

## Documentation

Full API reference, Worker and Node examples, and notes on the undocumented Cloudflare endpoints available at **[docs.proflare.dev/npm/pages-direct-upload](https://docs.proflare.dev/npm/pages-direct-upload)**.

## License

MIT
