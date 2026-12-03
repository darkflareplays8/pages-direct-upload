import { deployFiles } from "../dist/index.js";

try {
  process.loadEnvFile(new URL("../.env", import.meta.url));
} catch {}

const token = process.env.CF_API_TOKEN;
const accountId = process.env.CF_ACCOUNT_ID;
const projectName = process.env.CF_PROJECT;

if (!token || !accountId || !projectName) {
  console.error("Set CF_API_TOKEN, CF_ACCOUNT_ID and CF_PROJECT before running.");
  process.exit(1);
}

const nonce = Math.random().toString(16).slice(2, 10);
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array.from({ length: 64 }, (_, i) => i * 3)]);

const files = {
  "index.html": `<h1>live check ${nonce}</h1>\n`,
  "docs/hello.txt": `hello ${nonce}\n`,
  "scripts/a.lua": `print("${nonce}")\n`,
  "img/pixel.png": png,
  "noext": `no extension ${nonce}\n`,
  "_headers": "/\n  X-Live-Check: yes\n",
  "_redirects": "/old /index.html 302\n",
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitReady(id) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects/${projectName}/deployments/${id}`;
  for (let i = 0; i < 30; i++) {
    await sleep(3000);
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    const json = await res.json();
    const stage = json?.result?.latest_stage;
    if (stage?.name === "deploy" && stage?.status === "success") return true;
    if (stage?.status === "failure") return false;
  }
  return false;
}

async function check(base, path, headerNames = []) {
  const res = await fetch(base + path, { redirect: "manual" });
  const body = await res.arrayBuffer();
  const headers = Object.fromEntries(headerNames.map((name) => [name, res.headers.get(name)]));
  console.log(`  ${path}:`, res.status, "|", res.headers.get("content-type"), "|", headers, "|", body.byteLength, "bytes");
}

function summarize(label, result) {
  console.log(`${label}: id=${result.id} environment=${result.environment}`);
  console.log(`  url=${result.url}`);
  console.log(`  files=${result.fileCount} uploaded=${result.uploaded} skipped=${result.skipped} hashesUpserted=${result.hashesUpserted}`);
}

const options = {
  accountId,
  projectName,
  apiToken: token,
  branch: "probe",
  contentTypes: { lua: "text/plain" },
  onProgress: (done, total) => console.log(`  progress ${done}/${total}`),
};

console.log("first deploy");
const first = await deployFiles(files, options);
summarize("first", first);

console.log("second deploy, same files");
const second = await deployFiles(files, options);
summarize("second", second);

console.log("waiting for the second deployment to go live");
if (await waitReady(second.id)) {
  await sleep(5000);
  await check(second.url, "/", ["x-live-check"]);
  await check(second.url, "/docs/hello.txt");
  await check(second.url, "/scripts/a.lua");
  await check(second.url, "/img/pixel.png");
  await check(second.url, "/noext");
  await check(second.url, "/old", ["location"]);
} else {
  console.log("deployment did not become ready");
}
