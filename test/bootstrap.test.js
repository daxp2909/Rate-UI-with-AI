// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const html = readFileSync(resolve(process.cwd(), "index.html"), "utf8");

/** Put the real page markup into the global document, as a browser would. */
function hydrateDocument() {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  document.body.innerHTML = parsed.body.innerHTML;
}

const model = { predict: vi.fn(async () => [{ className: "Good", probability: 0.9 }]), getTotalClasses: () => 1 };

describe("browser bootstrap", () => {
  beforeEach(() => {
    vi.resetModules();
    hydrateDocument();
    // The app reports load failures through onError -> console.error on purpose;
    // keep the test output readable.
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete globalThis.tmImage;
  });

  it("auto-starts and reports readiness when the vendored library is present", async () => {
    globalThis.tmImage = { load: vi.fn(async () => model) };

    await import("../app.js");

    await vi.waitFor(() =>
      expect(document.getElementById("status").textContent).toMatch(/Model ready/),
    );
    expect(globalThis.tmImage.load).toHaveBeenCalledWith(
      expect.stringContaining("/model.json"),
      expect.stringContaining("/metadata.json"),
    );
    // Still disabled: no image chosen yet.
    expect(document.getElementById("process-button").disabled).toBe(true);
  });

  it("shows the retry affordance when the library itself failed to load", async () => {
    // Simulates vendor/teachablemachine-image.min.js 404ing or being blocked.
    await import("../app.js");

    await vi.waitFor(() => expect(document.getElementById("retry-button").hidden).toBe(false));
    expect(document.getElementById("error").textContent).toMatch(/Couldn't load the rating model/);
    expect(document.getElementById("process-button").disabled).toBe(true);
  });

  it("does not boot when the page markup is absent", async () => {
    document.body.innerHTML = "";
    globalThis.tmImage = { load: vi.fn(async () => model) };

    await expect(import("../app.js")).resolves.toBeDefined();

    expect(globalThis.tmImage.load).not.toHaveBeenCalled();
  });
});
