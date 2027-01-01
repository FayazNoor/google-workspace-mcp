import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** What Windows answers while another program replaces the same file. It is over after some milliseconds. */
const BUSY = new Set(["EPERM", "EACCES", "EBUSY"]);

async function swapIn(draft: string, file: string): Promise<void> {
  for (let tries = 1; ; tries++) {
    try {
      return await rename(draft, file);
    } catch (error) {
      if (tries === 20 || !BUSY.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
      await sleep(5 * tries);
    }
  }
}

/** Writes a file that only the user can read. It is swapped in, so another program never sees half a file. */
export async function writePrivate(file: string, content: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const draft = `${file}.${randomUUID()}`;
  try {
    await writeFile(draft, JSON.stringify(content, null, 2), { flag: "wx", mode: 0o600 });
    await swapIn(draft, file);
  } catch (error) {
    // The draft can hold a sign-in. It must not stay behind.
    await rm(draft, { force: true });
    throw error;
  }
}
