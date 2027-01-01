/** Loaded into the real program before it starts, so that it talks to the stand-in instead of Google. */
import { writeFileSync } from "node:fs";

import { fakeGoogle } from "./fake-google.mjs";

const google = Object.assign(fakeGoogle(), JSON.parse(process.env.FAKE_GOOGLE));
globalThis.fetch = google.fetch;
process.on("exit", () => writeFileSync(process.env.FAKE_GOOGLE_CALLS, JSON.stringify(google.calls)));
