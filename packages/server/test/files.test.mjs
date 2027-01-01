import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile } from "node:fs/promises";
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

test("a draft that cannot be swapped in does not stay behind", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gwm-"));
  // A folder with content stands where the file should be.
  await mkdir(join(dir, "work.json", "inside"), { recursive: true });
  await assert.rejects(writePrivate(join(dir, "work.json"), { secret: 1 }));
  assert.deepEqual(await readdir(dir), ["work.json"]);
});
