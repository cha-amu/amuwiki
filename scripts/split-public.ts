import { createHash } from "node:crypto";
import {
  access,
  copyFile,
  mkdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { MAX_INDEX_BYTES, validateIndex } from "../src/domain/validation.ts";
import { splitSnapshot } from "../src/domain/split.ts";

// The published snapshot is one release asset holding every document. Readers
// should not download all of it to see a list or one document, so the build
// splits it into the files the blog and the map fetch:
//   wiki-index.json     the list (no bodies) - loaded by the blog and the map
//   docs/<name>.json    one document's body and sources - loaded when it is opened
//   wiki-search.json    every body and source - loaded when a reader searches
//   wiki-manifest.json  which snapshot these files were made from
const MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024;
const snapshotFile = new URL("../data/wiki.json", import.meta.url);
const publicDir = new URL("../public/", import.meta.url);

try {
  await access(snapshotFile);
} catch {
  throw new Error(
    'data/wiki.json is missing. Run "gh release download wiki-data --pattern wiki.json --dir data --clobber" or copy tests/fixtures/public-wiki.json there for local checks.',
  );
}
const buffer = await readFile(snapshotFile);
if (buffer.byteLength > MAX_SNAPSHOT_BYTES)
  throw new Error("The published snapshot exceeds the size limit.");
const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
const index = validateIndex(JSON.parse(text));
const parts = splitSnapshot(
  index,
  createHash("sha256").update(buffer).digest("hex"),
);

const list = JSON.stringify(parts.list);
if (Buffer.byteLength(list) > MAX_INDEX_BYTES)
  throw new Error("The list exceeds the size the map and the blog accept.");
const docsDir = new URL("docs/", publicDir);
await rm(docsDir, { recursive: true, force: true });
await mkdir(docsDir, { recursive: true });
await writeFile(new URL("wiki-index.json", publicDir), list);
for (const [name, file] of parts.documents)
  await writeFile(new URL(name, docsDir), JSON.stringify(file));
await writeFile(
  new URL("wiki-search.json", publicDir),
  JSON.stringify(parts.search),
);
await writeFile(
  new URL("wiki-manifest.json", publicDir),
  JSON.stringify(parts.manifest),
);
// Still served for readers that have not moved to the split files (the blog
// before 2026-12 and the publishing tool's site check). Remove once nothing reads it.
await copyFile(snapshotFile, new URL("wiki.json", publicDir));
console.log(
  "Published snapshot split: " +
    index.documents.length +
    " documents, " +
    index.resources.length +
    " resources, list " +
    Buffer.byteLength(list) +
    " bytes.",
);
