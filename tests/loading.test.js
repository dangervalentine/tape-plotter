import { test } from "node:test";
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { execSync } from "node:child_process";
import { TOOL_FILES, toolBytes, fmtMB, combinedProgress, contentLength } from "../docs/draw/loading.js";

test("fmtMB shows one decimal of megabytes", () => {
  assert.equal(fmtMB(0), "0.0");
  assert.equal(fmtMB(12_400_000), "12.4");
  assert.equal(fmtMB(-5), "0.0");
});

test("combinedProgress sums files and never passes 100%", () => {
  const seen = [];
  const update = combinedProgress([100, 300], (loaded, total) => seen.push([loaded, total]));
  update(0, 50, null);
  assert.deepEqual(seen.at(-1), [50, 400]);
  update(1, 150, 600);             // the server's size replaces the expected one
  assert.deepEqual(seen.at(-1), [200, 700]);
  update(0, 140, null);            // bigger than expected: the total grows with it
  assert.deepEqual(seen.at(-1), [290, 740]);
});

test("contentLength ignores compressed responses", () => {
  const h = (o) => new Headers(o);
  assert.equal(contentLength(h({ "content-length": "1234" })), 1234);
  assert.equal(contentLength(h({ "content-length": "1234", "content-encoding": "gzip" })), null);
  assert.equal(contentLength(h({})), null);
});

test("the expected download sizes match the files as committed", () => {
  // Sizes of the blobs git stores (what GitHub Pages serves), not the working copy, which
  // line-ending conversion may have changed.
  for (const [tool, files] of Object.entries(TOOL_FILES)) {
    for (const f of files) {
      const path = "docs/draw/" + f.path;
      let size;
      try { size = +execSync(`git cat-file -s HEAD:${path.replace("docs/draw/../", "docs/")}`, { stdio: ["ignore", "pipe", "ignore"] }).toString(); }
      catch { size = statSync(new URL("../" + path, import.meta.url)).size; }
      assert.equal(f.bytes, size, `${tool}: ${f.path}`);
    }
  }
  assert.equal(toolBytes("sketch"), 14848852 + 17217765);
  assert.equal(toolBytes("subject"), 14848852 + 4574861 + 8882165 + 4903810);
});
