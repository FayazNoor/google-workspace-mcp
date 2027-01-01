/** Loaded into the real program before it starts, so that it talks to the stand-in instead of Google. */
import { writeFileSync } from "node:fs";

import { fakeGoogle } from "./fake-google.mjs";

const google = Object.assign(fakeGoogle(), JSON.parse(process.env.FAKE_GOOGLE));
globalThis.fetch = google.fetch;
// Like a connection to Google that hangs: it keeps the program running.
if (google.hangs) setInterval(() => {}, 1_000);
process.on("exit", () => writeFileSync(process.env.FAKE_GOOGLE_CALLS, JSON.stringify(google.calls)));
