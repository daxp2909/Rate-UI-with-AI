import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import vm from "node:vm";

const ROOT = process.cwd();
const read = (file) => readFileSync(resolve(ROOT, "vendor", file), "utf8");

/**
 * Evaluate vendored scripts in a browser-shaped sandbox. This proves the
 * committed files are intact and that the page's load order (tfjs first)
 * produces the globals app.js relies on: `tf` and `tmImage`.
 */
function loadInSandbox(files) {
  const sandbox = { console, setTimeout, clearTimeout, performance };
  sandbox.self = sandbox;
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const file of files) {
    vm.runInContext(read(file), sandbox, { filename: file });
  }
  return sandbox;
}

const meta = JSON.parse(readFileSync(resolve(ROOT, "vendor", "versions.json"), "utf8"));

describe("vendored dependency integrity", () => {
  it("matches the hash recorded in vendor/versions.json", () => {
    for (const [name, entry] of Object.entries(meta)) {
      const actual = createHash("sha384")
        .update(readFileSync(resolve(ROOT, "vendor", entry.file)))
        .digest("hex");
      expect(actual, `${name} (${entry.file}) has changed — update versions.json`).toBe(entry.sha384);
    }
  });

  it("pins exact versions, not ranges or tags", () => {
    for (const entry of Object.values(meta)) {
      expect(entry.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(entry.version).not.toMatch(/latest|\^|~|\*/);
    }
  });

  it("exposes tf at the version the page expects", () => {
    const sandbox = loadInSandbox(["tf.min.js"]);
    expect(sandbox.tf).toBeDefined();
    expect(sandbox.tf.version.tfjs).toBe(meta["@tensorflow/tfjs"].version);
    // The API surface app.js and the TM wrapper actually touch.
    expect(typeof sandbox.tf.tidy).toBe("function");
    expect(typeof sandbox.tf.browser.fromPixels).toBe("function");
    expect(typeof sandbox.tf.loadGraphModel).toBe("function");
  });

  it("exposes tmImage.load once tf is on the global", () => {
    const sandbox = loadInSandbox(["tf.min.js", "teachablemachine-image.min.js"]);
    expect(sandbox.tmImage).toBeDefined();
    expect(typeof sandbox.tmImage.load).toBe("function");
  });

  it("documents both packages in vendor/README.md", () => {
    const readme = readFileSync(resolve(ROOT, "vendor", "README.md"), "utf8");
    for (const [name, entry] of Object.entries(meta)) {
      expect(readme).toContain(name);
      expect(readme).toContain(entry.version);
    }
  });
});
