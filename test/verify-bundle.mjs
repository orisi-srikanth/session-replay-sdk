import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { JSDOM, VirtualConsole } from "jsdom";

const fixturePath = fileURLToPath(new URL("./fixture.html", import.meta.url));
const bundlePath = fileURLToPath(new URL("../dist/replay.js", import.meta.url));
const bundle = await readFile(bundlePath, "utf8");
const bundleStats = await stat(bundlePath);
assert.ok(bundleStats.size > 0, "SDK bundle must not be empty.");
assert.ok(bundle.includes("sourceMappingURL=replay.js.map"), "Expected external source map.");

const requests = [];
const virtualConsole = new VirtualConsole();
const jsdomErrors = [];
virtualConsole.on("jsdomError", (error) => jsdomErrors.push(error));

const dom = await JSDOM.fromFile(fixturePath, {
  runScripts: "dangerously",
  resources: "usable",
  pretendToBeVisual: true,
  virtualConsole,
  beforeParse(window) {
    window.fetch = async (input, init = {}) => {
      requests.push({
        url: String(input),
        method: init.method ?? "GET",
        body: String(init.body ?? ""),
      });
      return { ok: true, status: 202 };
    };
  },
});

try {
  if (dom.window.document.readyState !== "complete") {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("HTML fixture did not finish loading.")), 5_000);
      dom.window.addEventListener("load", () => {
        clearTimeout(timeout);
        resolve();
      }, { once: true });
    });
  }

  assert.ok(dom.window.BrightconeReplay, "Script-tag loading should install the SDK API.");
  assert.ok(dom.window.__brightconeReplay, "The data-project-key should auto-initialize recording.");
  dom.window.document.querySelector("#test-action")?.dispatchEvent(
    new dom.window.MouseEvent("click", { bubbles: true, clientX: 12, clientY: 18 }),
  );
  dom.window.BrightconeReplay.stop();

  const deadline = Date.now() + 2_000;
  while (requests.length === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(requests.length > 0, "Stopping should flush captured SDK events.");
  const [request] = requests;
  assert.equal(request.url, "http://127.0.0.1:8000/api/v1/ingest/events");
  assert.equal(request.method, "POST");
  const batch = JSON.parse(request.body);
  assert.equal(batch.project_key, "bc_live_A12345678901234567890127");
  assert.match(batch.session_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.ok(batch.events.length > 0);
  assert.ok(!request.body.includes("must-not-be-recorded"), "Password values must remain masked.");
  assert.deepEqual(jsdomErrors, [], "The script-tag page should load without runtime errors.");

  console.log(`HTML script-tag smoke test passed (${bundleStats.size.toLocaleString("en-US")} bytes).`);
  console.log(`SDK initialized with the test key and generated session ${batch.session_id}.`);
  console.log("Event transport was stubbed; no request was sent to the real backend.");
} finally {
  dom.window.close();
}
