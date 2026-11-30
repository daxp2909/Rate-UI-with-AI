// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { JSDOM } from "jsdom";
import { createApp, LIMITS } from "../app.js";

// Drive the real markup, so a renamed id or a dropped element fails the suite.
const ROOT = process.cwd();
const html = readFileSync(resolve(ROOT, "index.html"), "utf8");

const GOOD = [
  { className: "Good", probability: 0.8 },
  { className: "Bad", probability: 0.2 },
];

function fakeModel(prediction = GOOD) {
  return { predict: vi.fn(async () => prediction), getTotalClasses: () => 2 };
}

function setup(overrides = {}) {
  const dom = new JSDOM(html);
  const model = overrides.model ?? fakeModel();
  const loadModel = overrides.loadModel ?? vi.fn(async () => model);
  const decodeFile =
    overrides.decodeFile ??
    vi.fn(async () => ({ url: "blob:preview", image: {}, width: 1600, height: 900, release: vi.fn() }));
  const toInput = overrides.toInput ?? vi.fn(() => ({ kind: "fake-input" }));
  const onError = overrides.onError ?? vi.fn();

  const app = createApp({
    document: dom.window.document,
    loadModel,
    decodeFile,
    toInput,
    onError,
  });
  app.bind();

  const $ = (id) => dom.window.document.getElementById(id);
  const file = (type = "image/png", size = 2048) => ({ type, size });

  /** Simulate the user picking a file in the real (jsdom) input element. */
  async function pickFile(selected = file()) {
    const input = $("upload-input");
    Object.defineProperty(input, "files", { value: [selected], configurable: true });
    input.dispatchEvent(new dom.window.Event("change"));
    await vi.waitFor(() => expect(app.getState().busy).toBe(false));
  }

  return { dom, app, $, model, loadModel, decodeFile, toInput, onError, file, pickFile };
}

describe("model lifecycle", () => {
  it("starts disabled and becomes usable once the model is ready", async () => {
    const { app, $ } = setup();

    expect($("process-button").disabled).toBe(true);

    await app.start();

    expect(app.getState().modelStatus).toBe("ready");
    expect($("status").textContent).toMatch(/Model ready/);
    expect($("status").dataset.tone).toBe("ready");
    expect($("error").hidden).toBe(true);
  });

  it("shows an actionable error and a retry button when loading fails", async () => {
    const model = fakeModel();
    const loadModel = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementation(async () => model);

    const { app, $, onError } = setup({ loadModel, model });
    await app.start();

    expect(app.getState().modelStatus).toBe("error");
    expect($("error").hidden).toBe(false);
    expect($("error").textContent).toMatch(/Couldn't load the rating model/);
    expect($("retry-button").hidden).toBe(false);
    expect($("process-button").disabled).toBe(true);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: "offline" }));
  });

  it("recovers when the user retries", async () => {
    const model = fakeModel();
    const loadModel = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementation(async () => model);

    const { dom, app, $ } = setup({ loadModel, model });
    await app.start();

    $("retry-button").dispatchEvent(new dom.window.Event("click"));
    await vi.waitFor(() => expect(app.getState().modelStatus).toBe("ready"));

    expect($("retry-button").hidden).toBe(true);
    expect($("error").hidden).toBe(true);
  });

  it("rejects a model that loads but cannot predict", async () => {
    const { app, $ } = setup({ loadModel: vi.fn(async () => ({ getTotalClasses: () => 2 })) });
    await app.start();

    expect(app.getState().modelStatus).toBe("error");
    expect($("error").hidden).toBe(false);
  });

  it("never calls predict() when the model isn't ready", async () => {
    const { app, $, model } = setup();

    await app.predict();

    expect(model.predict).not.toHaveBeenCalled();
    expect($("process-button").disabled).toBe(true);
    expect($("error").textContent).toMatch(/isn't ready/);
    expect($("loading-spinner").hidden).toBe(true);
  });

  it("tells the user to wait while the model is still loading", async () => {
    let resolveLoad;
    const loadModel = vi.fn(() => new Promise((resolve) => (resolveLoad = resolve)));
    const { app, $ } = setup({ loadModel });

    const loading = app.start(); // don't await: model stays pending
    await app.predict();

    expect($("error").textContent).toMatch(/still loading/);
    resolveLoad(fakeModel());
    await loading;
  });
});

describe("image selection", () => {
  it("previews a valid image and enables the button", async () => {
    const { app, $, decodeFile } = setup();
    await app.start();

    await app.selectFile({ type: "image/png", size: 2048 });

    expect(decodeFile).toHaveBeenCalledOnce();
    expect($("image-preview").hidden).toBe(false);
    expect($("image-preview").src).toBe("blob:preview");
    expect($("process-button").disabled).toBe(false);
  });

  it("rejects an oversized file without decoding it", async () => {
    const { app, $, decodeFile } = setup();
    await app.start();

    await app.selectFile({ type: "image/png", size: LIMITS.maxBytes + 1 });

    expect(decodeFile).not.toHaveBeenCalled();
    expect($("error").hidden).toBe(false);
    expect($("error").textContent).toMatch(/limit is 10\.0 MB/);
    expect($("process-button").disabled).toBe(true);
    expect($("image-preview").hidden).toBe(true);
  });

  it("rejects an unsupported type", async () => {
    const { app, $ } = setup();
    await app.start();

    await app.selectFile({ type: "image/svg+xml", size: 100 });

    expect($("error").textContent).toMatch(/isn't supported/);
    expect($("process-button").disabled).toBe(true);
  });

  it("reports an image with no usable dimensions and releases the object URL", async () => {
    const release = vi.fn();
    const decodeFile = vi.fn(async () => ({ url: "blob:x", image: {}, width: 0, height: 0, release }));
    const { app, $, onError } = setup({ decodeFile });
    await app.start();

    const ok = await app.selectFile({ type: "image/png", size: 2048 });

    expect(ok).toBe(false);
    expect(release).toHaveBeenCalled();
    expect($("error").textContent).toMatch(/no usable dimensions/);
    expect($("image-preview").hidden).toBe(true);
    expect(onError).toHaveBeenCalled();
  });

  it("surfaces a decode failure as a message rather than a console-only error", async () => {
    const decodeFile = vi.fn(async () => {
      throw new Error("That file isn't an image the browser can decode.");
    });
    const { app, $ } = setup({ decodeFile });
    await app.start();

    await app.selectFile({ type: "image/png", size: 2048 });

    expect($("error").textContent).toMatch(/isn't an image/);
    expect($("process-button").disabled).toBe(true);
  });

  it("releases the previous object URL when a new image replaces it", async () => {
    const firstRelease = vi.fn();
    const decodeFile = vi
      .fn()
      .mockResolvedValueOnce({ url: "blob:1", image: {}, width: 10, height: 10, release: firstRelease })
      .mockResolvedValueOnce({ url: "blob:2", image: {}, width: 10, height: 10, release: vi.fn() });

    const { app } = setup({ decodeFile });
    await app.start();

    await app.selectFile({ type: "image/png", size: 100 });
    await app.selectFile({ type: "image/png", size: 100 });

    expect(firstRelease).toHaveBeenCalled();
  });

  it("clears a stale error once a good file arrives", async () => {
    const { app, $ } = setup();
    await app.start();

    await app.selectFile({ type: "image/gif", size: 10 });
    expect($("error").hidden).toBe(false);

    await app.selectFile({ type: "image/png", size: 10 });
    expect($("error").hidden).toBe(true);
  });
});

describe("prediction and results", () => {
  it("renders the top rating through the real button click", async () => {
    const { dom, app, $, model, pickFile } = setup();
    await app.start();

    await pickFile();
    $("process-button").dispatchEvent(new dom.window.Event("click"));

    await vi.waitFor(() => expect($("result-container").hidden).toBe(false));

    expect(model.predict).toHaveBeenCalledOnce();
    expect($("result-summary").textContent).toBe("Your UI is rated as: Good");
    const rows = $("result-bars").querySelectorAll("li");
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector(".result-label").textContent).toBe("Good");
    expect(rows[0].querySelector(".result-percent").textContent).toBe("80%");
    expect(rows[0].querySelector(".result-fill").style.width).toBe("80%");
    expect(rows[1].querySelector(".result-label").textContent).toBe("Bad");
    expect($("loading-spinner").hidden).toBe(true);
  });

  it("hands the model a downscaled input, not the full-size image", async () => {
    const { app, toInput } = setup();
    await app.start();

    await app.selectFile({ type: "image/png", size: 2048 });
    await app.predict();

    expect(toInput).toHaveBeenCalledWith(
      expect.objectContaining({ width: 1600, height: 900 }),
      { width: 1024, height: 576, scale: 0.64 },
    );
  });

  it("shows class names verbatim instead of re-casing them", async () => {
    const model = fakeModel([
      { className: "UI/UX", probability: 0.7 },
      { className: "OK", probability: 0.3 },
    ]);
    const { app, $ } = setup({ model });
    await app.start();

    await app.selectFile({ type: "image/png", size: 2048 });
    await app.predict();

    const labels = [...$("result-bars").querySelectorAll(".result-label")].map((n) => n.textContent);
    expect(labels).toEqual(["UI/UX", "OK"]); // not "Ui/Ux" / "Ok"
    expect($("result-summary").textContent).toContain("UI/UX");
  });

  it("treats model-supplied class names as text, never as markup", async () => {
    const payload = '<img src=x onerror="window.pwned=true">';
    const model = fakeModel([{ className: payload, probability: 0.9 }]);
    const { app, $ } = setup({ model });
    await app.start();

    await app.selectFile({ type: "image/png", size: 2048 });
    await app.predict();

    expect($("result-bars").querySelector("img")).toBeNull();
    expect($("result-bars").querySelector(".result-label").textContent).toBe(payload);
    expect($("result-summary").textContent).toContain(payload);
  });

  it("warns when the top class is only marginally ahead", async () => {
    const model = fakeModel([
      { className: "Good", probability: 0.4 },
      { className: "Bad", probability: 0.35 },
    ]);
    const { app, $ } = setup({ model });
    await app.start();

    await app.selectFile({ type: "image/png", size: 2048 });
    await app.predict();

    expect($("result-note").dataset.tone).toBe("low");
    expect($("result-note").textContent).toMatch(/Low confidence/);
    expect($("result-note").textContent).toContain("40%");
  });

  it("caps the visible list at the result limit", async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      className: `Class ${i}`,
      probability: (12 - i) / 100,
    }));
    const { app, $ } = setup({ model: fakeModel(many) });
    await app.start();

    await app.selectFile({ type: "image/png", size: 2048 });
    await app.predict();

    expect($("result-bars").querySelectorAll("li")).toHaveLength(LIMITS.resultLimit);
  });

  it("copes with a prediction whose class name isn't a string", async () => {
    // argmax() accepts this; topPredictions() filters it out. Must not throw.
    const model = fakeModel([{ className: 42, probability: 0.9 }]);
    const { app, $, onError } = setup({ model });
    await app.start();

    await app.selectFile({ type: "image/png", size: 2048 });
    await app.predict();

    expect($("result-container").hidden).toBe(true);
    expect($("error").textContent).toMatch(/Couldn't rate that image/);
    expect(onError).toHaveBeenCalled();
    expect($("process-button").disabled).toBe(false);
  });

  it("reports an empty prediction instead of crashing", async () => {
    const { app, $, onError } = setup({ model: fakeModel([]) });
    await app.start();

    await app.selectFile({ type: "image/png", size: 2048 });
    await app.predict();

    expect($("result-container").hidden).toBe(true);
    expect($("error").textContent).toMatch(/Couldn't rate that image/);
    expect(onError).toHaveBeenCalled();
  });

  it("reports a rejected predict call and re-enables the button", async () => {
    const model = { predict: vi.fn(async () => { throw new Error("backend lost"); }), getTotalClasses: () => 2 };
    const { app, $ } = setup({ model });
    await app.start();

    await app.selectFile({ type: "image/png", size: 2048 });
    await app.predict();

    expect($("error").hidden).toBe(false);
    expect($("process-button").disabled).toBe(false);
    expect($("loading-spinner").hidden).toBe(true);
  });

  it("ignores a second click while a prediction is in flight", async () => {
    let release;
    const predict = vi.fn(() => new Promise((resolve) => (release = resolve)));
    const model = { predict, getTotalClasses: () => 2 };
    const { app, $ } = setup({ model });
    await app.start();
    await app.selectFile({ type: "image/png", size: 2048 });

    const first = app.predict();
    const second = app.predict(); // double click

    expect($("process-button").disabled).toBe(true);
    expect($("loading-spinner").hidden).toBe(false);

    release(GOOD);
    await Promise.all([first, second]);

    expect(predict).toHaveBeenCalledOnce();
    expect($("process-button").disabled).toBe(false);
  });

  it("clears previous results when a new image is chosen", async () => {
    const { app, $ } = setup();
    await app.start();
    await app.selectFile({ type: "image/png", size: 2048 });
    await app.predict();
    expect($("result-container").hidden).toBe(false);

    await app.selectFile({ type: "image/png", size: 4096 });

    expect($("result-container").hidden).toBe(true);
    expect($("result-summary").textContent).toBe("");
    expect($("result-bars").children).toHaveLength(0);
  });
});

describe("keyboard and screen-reader affordances", () => {
  it("uses a real label for the file input", () => {
    const dom = new JSDOM(html);
    const label = dom.window.document.querySelector('label[for="upload-input"]');
    expect(label).not.toBeNull();
    expect(label.textContent.trim()).toMatch(/choose an image/i);
  });

  it("announces status, errors and results", () => {
    const dom = new JSDOM(html);
    const doc = dom.window.document;
    expect(doc.getElementById("status").getAttribute("role")).toBe("status");
    expect(doc.getElementById("status").getAttribute("aria-live")).toBe("polite");
    expect(doc.getElementById("error").getAttribute("role")).toBe("alert");
    expect(doc.getElementById("result-container").getAttribute("aria-live")).toBe("polite");
    expect(doc.getElementById("loading-spinner").getAttribute("role")).toBe("status");
    expect(doc.getElementById("loading-spinner").textContent).toMatch(/Analysing/);
  });

  it("does not suppress focus outlines", () => {
    expect(html).not.toMatch(/outline:\s*none/);
    expect(html).toMatch(/:focus-visible/);
  });

  it("keeps result bars decorative so the percent text carries the meaning", async () => {
    const { app, $ } = setup();
    await app.start();
    await app.selectFile({ type: "image/png", size: 2048 });
    await app.predict();

    expect($("result-bars").querySelector(".result-track").getAttribute("aria-hidden")).toBe("true");
  });
});

describe("dependency hygiene", () => {
  it("loads no third-party scripts from the network", () => {
    expect(html).not.toMatch(/cdn\.jsdelivr\.net/);
    expect(html).not.toMatch(/cdnjs\.cloudflare\.com/);
    expect(html).not.toMatch(/@latest/);
    expect(html).not.toMatch(/unpkg\.com/);
  });

  it("ships the pinned vendored libraries", () => {
    for (const file of ["tf.min.js", "teachablemachine-image.min.js"]) {
      const stat = statSync(resolve(ROOT, "vendor", file));
      expect(stat.size).toBeGreaterThan(100_000);
    }
    expect(html).toMatch(/vendor\/tf\.min\.js/);
    expect(html).toMatch(/vendor\/teachablemachine-image\.min\.js/);
  });

  it("does not ship the dead IE polyfills", () => {
    expect(html).not.toMatch(/promise-polyfill/);
    expect(html).not.toMatch(/ajax\/libs\/fetch/);
  });

  it("no longer ships an empty src on the preview image", () => {
    expect(html).not.toMatch(/<img[^>]*src=""/);
  });
});
