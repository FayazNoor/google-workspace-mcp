import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { writePrivate } from "../dist/files.js";

test("many programs can write the same file at the same moment, and nothing is left behind", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gwm-"));
  const file = join(dir, "work.json");
  for (let round = 0; round < 20; round++) {
    await Promise.all(Array.from({ length: 10 }, (_, writer) => writePrivate(file, { round, writer })));
    assert.equal(JSON.parse(await readFile(file, "utf8")).round, round);
  }
  assert.deepEqual(await readdir(dir), ["work.json"]);
});
