/**
 * Rate UI with AI — application logic.
 *
 * Loaded as an ES module by index.html, and imported directly by the tests in
 * test/. Everything except the default image-decoding helpers is free of DOM
 * globals, so the rendering rules can be unit-tested without a model.
 */

/** Teachable Machine export. Swap this for your own model URL. */
export const MODEL_URL = "https://teachablemachine.withgoogle.com/models/DqxhBVL0Z/";

export const LIMITS = Object.freeze({
  /** Largest upload we will decode. Keeps mobile memory sane. */
  maxBytes: 10 * 1024 * 1024,
  /** Longest edge we hand to the model. */
  maxSide: 1024,
  /** Below this top-class probability we tell the user the rating is unreliable. */
  lowConfidence: 0.6,
  /** How many classes to show in the result list. */
  resultLimit: 5,
});

export const ALLOWED_TYPES = Object.freeze(["image/png", "image/jpeg", "image/webp"]);

/* -------------------------------------------------------------------------- */
/* Pure helpers                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Highest-probability prediction, or null when nothing usable is present.
 * A previous version read `prediction[0]` directly and threw on empty input.
 */
export function argmax(prediction) {
  if (!Array.isArray(prediction)) return null;
  let best = null;
  for (const item of prediction) {
    if (!item || !Number.isFinite(item.probability)) continue;
    if (best === null || item.probability > best.probability) best = item;
  }
  return best;
}

/** Predictions sorted by probability, best first, capped at `limit`. */
export function topPredictions(prediction, limit = LIMITS.resultLimit) {
  if (!Array.isArray(prediction)) return [];
  return prediction
    .filter(
      (item) =>
        item && Number.isFinite(item.probability) && typeof item.className === "string",
    )
    .sort((a, b) => b.probability - a.probability)
    .slice(0, Math.max(0, limit));
}

/** Percent string for display. Clamped so a stray 1.4 can't render "140%". */
export function formatPercent(probability) {
  if (!Number.isFinite(probability)) return "—";
  const clamped = Math.min(1, Math.max(0, probability));
  return `${Math.round(clamped * 100)}%`;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Validate an upload before touching the decoder.
 * Returns { ok: true } or { ok: false, reason } with a user-facing reason.
 */
export function validateImageFile(file, limits = LIMITS) {
  if (!file) return { ok: false, reason: "Choose an image first." };
  if (!ALLOWED_TYPES.includes(file.type)) {
    const shown = file.type ? ` (${file.type})` : "";
    return { ok: false, reason: `That file type${shown} isn't supported. Use PNG, JPEG or WebP.` };
  }
  if (!file.size) return { ok: false, reason: "That file is empty." };
  if (file.size > limits.maxBytes) {
    return {
      ok: false,
      reason: `That image is ${formatBytes(file.size)}. The limit is ${formatBytes(limits.maxBytes)}.`,
    };
  }
  return { ok: true };
}

/**
 * Scaled dimensions that fit inside a maxSide square. Never upscales.
 * Returns null for degenerate input (0×0, NaN) instead of a 0-pixel canvas.
 */
export function fitDimensions(width, height, maxSide = LIMITS.maxSide) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    scale,
  };
}

/** How much the single top score should be trusted. */
export function describeConfidence(probability, threshold = LIMITS.lowConfidence) {
  if (!Number.isFinite(probability)) return { tone: "unknown", message: "" };
  const percent = formatPercent(probability);
  if (probability >= 0.85) {
    return { tone: "high", message: `The model is confident (${percent} top class).` };
  }
  if (probability >= threshold) {
    return {
      tone: "medium",
      message: `Moderate confidence (${percent} top class) — treat this as a hint, not a verdict.`,
    };
  }
  return {
    tone: "low",
    message: `Low confidence (${percent} top class) — the classes score close together, so this rating is unreliable.`,
  };
}

/* -------------------------------------------------------------------------- */
/* Default browser-side adapters (overridable in tests)                       */
/* -------------------------------------------------------------------------- */

async function defaultLoadModel(url = MODEL_URL) {
  const tm = globalThis.tmImage;
  if (!tm || typeof tm.load !== "function") {
    throw new Error("vendor/teachablemachine-image.min.js didn't load.");
  }
  return tm.load(`${url}model.json`, `${url}metadata.json`);
}

/** Decode a File into a drawable image via an object URL (no base64 copy). */
export async function decodeFileWithObjectURL(file) {
  const url = URL.createObjectURL(file);
  const image = new Image();
  image.decoding = "async";
  image.src = url;
  try {
    if (typeof image.decode === "function") {
      await image.decode();
    } else {
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = () => reject(new Error("decode failed"));
      });
    }
  } catch {
    URL.revokeObjectURL(url);
    throw new Error("That file isn't an image the browser can decode.");
  }

  const { naturalWidth: width, naturalHeight: height } = image;
  if (!width || !height) {
    URL.revokeObjectURL(url);
    throw new Error("That image has no usable dimensions (0×0).");
  }
  return { url, image, width, height, release: () => URL.revokeObjectURL(url) };
}

/** Draw the decoded image down to the target size on a fresh canvas. */
export function drawToCanvas(source, fit, doc = globalThis.document) {
  const canvas = doc.createElement("canvas");
  canvas.width = fit.width;
  canvas.height = fit.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D isn't available in this browser.");
  ctx.drawImage(source.image, 0, 0, fit.width, fit.height);
  return canvas;
}

/* -------------------------------------------------------------------------- */
/* Controller                                                                 */
/* -------------------------------------------------------------------------- */

export const MODEL_STATUS = Object.freeze({
  IDLE: "idle",
  LOADING: "loading",
  READY: "ready",
  ERROR: "error",
});

/**
 * Wire the page up to a model.
 *
 * deps:
 *   document   – DOM to render into (defaults to the global document)
 *   loadModel  – () => Promise<model with .predict()>            (defaults to tmImage.load)
 *   decodeFile – (file) => Promise<{url,image,width,height,release}> (defaults to object URL)
 *   toInput    – (source, fit) => model input                     (defaults to a downscaled canvas)
 *   limits     – overrides for LIMITS
 *   onError    – (error) => void, for diagnostics only
 */
export function createApp(deps = {}) {
  const doc = deps.document ?? globalThis.document;
  const limits = { ...LIMITS, ...(deps.limits ?? {}) };
  const loadModel = deps.loadModel ?? (() => defaultLoadModel(MODEL_URL));
  const decodeFile = deps.decodeFile ?? decodeFileWithObjectURL;
  const toInput = deps.toInput ?? ((source, fit) => drawToCanvas(source, fit, doc));
  const onError = deps.onError ?? ((error) => console.error(error));

  const els = {
    input: doc.getElementById("upload-input"),
    preview: doc.getElementById("image-preview"),
    process: doc.getElementById("process-button"),
    retry: doc.getElementById("retry-button"),
    spinner: doc.getElementById("loading-spinner"),
    status: doc.getElementById("status"),
    error: doc.getElementById("error"),
    results: doc.getElementById("result-container"),
    summary: doc.getElementById("result-summary"),
    bars: doc.getElementById("result-bars"),
    note: doc.getElementById("result-note"),
  };
  const missing = Object.entries(els)
    .filter(([, node]) => !node)
    .map(([name]) => name);
  if (missing.length) {
    throw new Error(`index.html is missing required elements: ${missing.join(", ")}`);
  }

  const state = {
    modelStatus: MODEL_STATUS.IDLE,
    model: null,
    source: null,
    fit: null,
    busy: false,
  };

  /* --- rendering ---------------------------------------------------------- */

  function setStatus(message, tone = "") {
    els.status.textContent = message;
    els.status.dataset.tone = tone;
  }

  function showError(message) {
    els.error.textContent = message;
    els.error.hidden = false;
  }

  function clearError() {
    els.error.textContent = "";
    els.error.hidden = true;
  }

  function clearPreview() {
    state.source?.release?.();
    state.source = null;
    state.fit = null;
    els.preview.hidden = true;
    els.preview.removeAttribute("src");
  }

  function clearResults() {
    els.results.hidden = true;
    els.summary.textContent = "";
    els.note.textContent = "";
    els.note.dataset.tone = "";
    els.bars.replaceChildren();
  }

  function syncProcessButton() {
    els.process.disabled = !(
      state.modelStatus === MODEL_STATUS.READY &&
      state.source &&
      !state.busy
    );
    els.process.setAttribute("aria-busy", String(state.busy));
  }

  function renderResults(prediction) {
    const ranked = topPredictions(prediction, limits.resultLimit);
    if (ranked.length === 0) {
      // argmax() is looser than topPredictions(): e.g. a class name that isn't
      // a string gets this far, so fail loudly rather than reading ranked[0].
      throw new Error("The model returned no usable predictions.");
    }
    const top = ranked[0];
    const className = top.className; // shown verbatim: no re-casing, no HTML

    els.summary.textContent = `Your UI is rated as: ${className}`;
    els.bars.replaceChildren();

    for (const item of ranked) {
      const row = doc.createElement("li");
      row.className = "result-row";

      const label = doc.createElement("span");
      label.className = "result-label";
      label.textContent = item.className;

      const percent = doc.createElement("span");
      percent.className = "result-percent";
      percent.textContent = formatPercent(item.probability);

      const track = doc.createElement("span");
      track.className = "result-track";
      track.setAttribute("aria-hidden", "true");
      const fill = doc.createElement("span");
      fill.className = "result-fill";
      fill.style.width = formatPercent(item.probability);
      track.append(fill);

      row.append(label, percent, track);
      els.bars.append(row);
    }

    const confidence = describeConfidence(top.probability, limits.lowConfidence);
    els.note.textContent = confidence.message;
    els.note.dataset.tone = confidence.tone;

    els.results.hidden = false;
  }

  /* --- model lifecycle ---------------------------------------------------- */

  async function start() {
    if (state.modelStatus === MODEL_STATUS.LOADING) return;
    state.modelStatus = MODEL_STATUS.LOADING;
    state.model = null;
    els.retry.hidden = true;
    clearError();
    setStatus("Loading the rating model…");
    syncProcessButton();

    try {
      const model = await loadModel();
      if (!model || typeof model.predict !== "function") {
        throw new Error("The model loaded but exposes no predict().");
      }
      if (typeof model.getTotalClasses === "function" && model.getTotalClasses() < 1) {
        throw new Error("The model reports zero classes.");
      }
      state.model = model;
      state.modelStatus = MODEL_STATUS.READY;
      setStatus(
        state.source ? "Model ready. Rate the image when you're ready." : "Model ready. Choose an image.",
        "ready",
      );
    } catch (error) {
      state.model = null;
      state.modelStatus = MODEL_STATUS.ERROR;
      setStatus("");
      showError(
        "Couldn't load the rating model. Check your connection and try again — the demo needs to fetch the model from Google once.",
      );
      els.retry.hidden = false;
      onError(error);
    } finally {
      syncProcessButton();
    }
  }

  /* --- image selection ---------------------------------------------------- */

  async function selectFile(file) {
    clearError();
    clearResults();

    const check = validateImageFile(file, limits);
    if (!check.ok) {
      clearPreview();
      syncProcessButton();
      showError(check.reason);
      return false;
    }

    try {
      const source = await decodeFile(file);
      state.source?.release?.(); // release the previous object URL
      const fit = fitDimensions(source.width, source.height, limits.maxSide);
      if (!fit) {
        source.release?.();
        throw new Error("That image has no usable dimensions (0×0).");
      }
      state.source = source;
      state.fit = fit;
      els.preview.src = source.url;
      els.preview.hidden = false;
      if (state.modelStatus === MODEL_STATUS.READY) {
        setStatus("Image ready. Rate it when you're ready.");
      }
      return true;
    } catch (error) {
      clearPreview();
      showError(error?.message ?? "That image couldn't be read. Try another file.");
      onError(error);
      return false;
    } finally {
      syncProcessButton();
    }
  }

  /* --- prediction --------------------------------------------------------- */

  async function predict() {
    if (state.busy) return; // guards double clicks

    if (state.modelStatus !== MODEL_STATUS.READY) {
      showError(
        state.modelStatus === MODEL_STATUS.LOADING
          ? "The model is still loading — one moment."
          : "The model isn't ready. Retry loading it first.",
      );
      return;
    }
    if (!state.source) {
      showError("Choose an image first.");
      return;
    }

    state.busy = true;
    clearError();
    els.spinner.hidden = false;
    syncProcessButton();

    try {
      const input = toInput(state.source, state.fit);
      const prediction = await state.model.predict(input);
      if (!argmax(prediction)) {
        throw new Error("The model returned no usable predictions.");
      }
      renderResults(prediction);
    } catch (error) {
      clearResults();
      showError("Couldn't rate that image. Try a different screenshot.");
      onError(error);
    } finally {
      state.busy = false;
      els.spinner.hidden = true;
      syncProcessButton();
    }
  }

  /* --- event wiring ------------------------------------------------------- */

  function bind() {
    els.input.addEventListener("change", (event) => {
      const file = event.target?.files?.[0];
      if (file) void selectFile(file);
    });

    // Clearing on click means re-picking the *same* file still fires "change".
    els.input.addEventListener("click", () => {
      els.input.value = "";
    });

    els.process.addEventListener("click", () => void predict());
    els.retry.addEventListener("click", () => void start());
  }

  function getState() {
    return {
      modelStatus: state.modelStatus,
      hasSource: Boolean(state.source),
      busy: state.busy,
      fit: state.fit,
    };
  }

  syncProcessButton();

  return { bind, start, selectFile, predict, getState, elements: els };
}

/* -------------------------------------------------------------------------- */
/* Browser bootstrap                                                          */
/* -------------------------------------------------------------------------- */

function isBrowserEntryPoint() {
  return (
    typeof window !== "undefined" &&
    typeof document !== "undefined" &&
    Boolean(document.getElementById("upload-input"))
  );
}

if (isBrowserEntryPoint()) {
  const app = createApp();
  app.bind();
  void app.start();
}
