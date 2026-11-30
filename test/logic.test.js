import { describe, it, expect } from "vitest";
import {
  argmax,
  topPredictions,
  formatPercent,
  formatBytes,
  validateImageFile,
  fitDimensions,
  describeConfidence,
  LIMITS,
} from "../app.js";

const p = (className, probability) => ({ className, probability });

describe("argmax", () => {
  it("returns null for an empty array instead of throwing", () => {
    // The original displayResults() read prediction[0].probability and blew up.
    expect(argmax([])).toBeNull();
    expect(argmax(null)).toBeNull();
    expect(argmax(undefined)).toBeNull();
    expect(argmax("nope")).toBeNull();
  });

  it("picks the highest probability regardless of order", () => {
    expect(argmax([p("a", 0.2), p("b", 0.8), p("c", 0.5)]).className).toBe("b");
    expect(argmax([p("a", 0.9), p("b", 0.1)]).className).toBe("a");
  });

  it("handles a single prediction", () => {
    expect(argmax([p("only", 0.42)]).className).toBe("only");
  });

  it("skips entries with missing or non-finite probabilities", () => {
    const result = argmax([p("broken", NaN), { className: "no-prob" }, p("good", 0.3)]);
    expect(result.className).toBe("good");
  });

  it("returns null when nothing is usable", () => {
    expect(argmax([p("a", NaN), { className: "b" }])).toBeNull();
  });
});

describe("topPredictions", () => {
  const prediction = [p("low", 0.1), p("high", 0.7), p("mid", 0.2)];

  it("sorts by probability, best first", () => {
    expect(topPredictions(prediction).map((x) => x.className)).toEqual(["high", "mid", "low"]);
  });

  it("does not mutate the caller's array", () => {
    topPredictions(prediction);
    expect(prediction.map((x) => x.className)).toEqual(["low", "high", "mid"]);
  });

  it("respects the limit", () => {
    expect(topPredictions(prediction, 2)).toHaveLength(2);
    expect(topPredictions(prediction, 0)).toHaveLength(0);
  });

  it("drops malformed entries", () => {
    expect(topPredictions([p("ok", 0.5), { className: "no-prob" }, null, p("bad", NaN)])).toEqual([
      p("ok", 0.5),
    ]);
  });

  it("returns an empty array for non-arrays", () => {
    expect(topPredictions(undefined)).toEqual([]);
  });
});

describe("formatPercent", () => {
  it("rounds to whole percent", () => {
    expect(formatPercent(0.426)).toBe("43%");
    expect(formatPercent(0)).toBe("0%");
    expect(formatPercent(1)).toBe("100%");
  });

  it("clamps out-of-range probabilities so a bar can't overflow", () => {
    expect(formatPercent(1.4)).toBe("100%");
    expect(formatPercent(-0.2)).toBe("0%");
  });

  it("degrades gracefully for non-numbers", () => {
    expect(formatPercent(NaN)).toBe("—");
    expect(formatPercent(undefined)).toBe("—");
  });
});

describe("formatBytes", () => {
  it("formats B, KB and MB", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
  });

  it("handles junk input", () => {
    expect(formatBytes(-1)).toBe("—");
    expect(formatBytes(NaN)).toBe("—");
  });
});

describe("validateImageFile", () => {
  it("accepts a supported image within the size limit", () => {
    expect(validateImageFile({ type: "image/png", size: 1024 })).toEqual({ ok: true });
    expect(validateImageFile({ type: "image/jpeg", size: 1024 })).toEqual({ ok: true });
    expect(validateImageFile({ type: "image/webp", size: 1024 })).toEqual({ ok: true });
  });

  it("rejects a missing file", () => {
    expect(validateImageFile(null)).toMatchObject({ ok: false });
  });

  it("rejects unsupported types such as SVG and GIF", () => {
    // SVG can decode to a 0x0 canvas and silently break prediction.
    expect(validateImageFile({ type: "image/svg+xml", size: 100 }).reason).toMatch(/isn't supported/);
    expect(validateImageFile({ type: "image/gif", size: 100 }).ok).toBe(false);
    expect(validateImageFile({ type: "application/pdf", size: 100 }).ok).toBe(false);
  });

  it("names the offending type so the message is actionable", () => {
    expect(validateImageFile({ type: "image/gif", size: 100 }).reason).toContain("image/gif");
  });

  it("rejects empty files", () => {
    expect(validateImageFile({ type: "image/png", size: 0 }).reason).toMatch(/empty/);
  });

  it("rejects files over the byte limit and reports both sizes", () => {
    const result = validateImageFile({ type: "image/png", size: LIMITS.maxBytes + 1 });
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("10.0 MB");
  });

  it("honours a custom limit", () => {
    const limits = { maxBytes: 10 };
    expect(validateImageFile({ type: "image/png", size: 11 }, limits).ok).toBe(false);
    expect(validateImageFile({ type: "image/png", size: 10 }, limits).ok).toBe(true);
  });
});

describe("fitDimensions", () => {
  it("never upscales", () => {
    expect(fitDimensions(800, 600, 1024)).toEqual({ width: 800, height: 600, scale: 1 });
  });

  it("scales the longest edge down to maxSide", () => {
    expect(fitDimensions(2048, 1024, 1024)).toEqual({ width: 1024, height: 512, scale: 0.5 });
    expect(fitDimensions(1024, 2048, 1024)).toEqual({ width: 512, height: 1024, scale: 0.5 });
  });

  it("rounds and keeps at least one pixel", () => {
    const fit = fitDimensions(3000, 100, 1024);
    expect(fit.width).toBe(1024);
    expect(fit.height).toBe(34);
    expect(fitDimensions(1, 5000, 1024).width).toBe(1);
  });

  it("returns null for degenerate images instead of a 0x0 canvas", () => {
    expect(fitDimensions(0, 0)).toBeNull();
    expect(fitDimensions(0, 500)).toBeNull();
    expect(fitDimensions(NaN, 500)).toBeNull();
    expect(fitDimensions(Infinity, 500)).toBeNull();
  });
});

describe("describeConfidence", () => {
  it("flags a dominant top class as confident", () => {
    expect(describeConfidence(0.9).tone).toBe("high");
  });

  it("qualifies a middling score", () => {
    const note = describeConfidence(0.7);
    expect(note.tone).toBe("medium");
    expect(note.message).toMatch(/hint/);
  });

  it("warns when the classes are close together", () => {
    const note = describeConfidence(0.34);
    expect(note.tone).toBe("low");
    expect(note.message).toMatch(/Low confidence/);
    expect(note.message).toContain("34%");
  });

  it("is silent when there is no usable probability", () => {
    expect(describeConfidence(NaN)).toEqual({ tone: "unknown", message: "" });
  });

  it("honours a custom threshold", () => {
    expect(describeConfidence(0.5).tone).toBe("low"); // default threshold is 0.6
    expect(describeConfidence(0.5, 0.4).tone).toBe("medium");
  });
});
