import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const webtaskJson = JSON.parse(await readFile(new URL("../webtask.json", import.meta.url), "utf8"));

for (const key of ["title", "name", "version", "author", "repository", "keywords", "description", "category", "initialUrlPath"]) {
  assert.ok(webtaskJson[key], `webtask.json must define ${key}`);
}

assert.equal(webtaskJson.type, "application", "extension type must be application");
assert.equal(webtaskJson.runtime, "node22", "extension must use the Node 22 runtime");
assert.equal(webtaskJson.initialUrlPath, "/", "extension must expose a landing route");
assert.deepEqual(
  packageJson["auth0-extension"],
  {
    title: webtaskJson.title,
    useHashName: webtaskJson.useHashName,
    type: webtaskJson.type,
    category: webtaskJson.category,
    initialUrlPath: webtaskJson.initialUrlPath,
    auth0: webtaskJson.auth0,
    secrets: webtaskJson.secrets,
  },
  "package.json and webtask.json must expose the same extension configuration",
);
