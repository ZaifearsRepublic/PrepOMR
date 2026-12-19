/**
 * omr-core.js - Pure, deterministic OMR scoring, orientation detection, quad validation,
 * CSV formula-injection hardening, and safe storage/HTML utilities.
 *
 * Dual-environment module (browser global `window.OmrCore` + Node.js `module.exports`)
 * so unit tests run directly against production logic.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  if (typeof root !== "undefined") {
    root.OmrCore = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const DEFAULT_SCORING_THRESHOLDS = {
    markedFill: 0.36, // >= 36% of local paper-to-ink contrast => confident mark
    faintFill: 0.16, // 16%..36% => faint/partial mark doubt band (never silently blank)
    secondaryFill: 0.22, // runner-up >= 22% => overwritten / double-marked doubt
    separationMin: 0.14, // min normalized gap between darkest and runner-up
    minContrastRange: 24, // floor on (localPaper - sheetInk) to avoid noise amplification
  };

  /**
   * Computes a locally-normalized fill score for a single bubble.
   * 0.0 = blank paper, 1.0 = solid marker ink.
   */
  function computeNormalizedFill(
    meanGray,
    localPaper,
    sheetInk,
    minRange = DEFAULT_SCORING_THRESHOLDS.minContrastRange,
  ) {
    const range = Math.max(localPaper - sheetInk, minRange);
    const fill = (localPaper - meanGray) / range;
    return Math.max(0, Math.min(1.5, fill));
  }

  /**
   * Bad-print / toner-speck / glare-resilient bubble fill metric computed from
   * raw pixel intensities inside a circular interior mask (excluding printed ring).
   * - Trims 10% darkest (toner specks) and 10% brightest (paper glare) pixels
   * - Blends normalized trimmed mean (65%) with dark-pixel area ratio (35%)
   */
  function computeCircularBubbleFill(
    pixels,
    localPaper,
    sheetInk,
    minRange = DEFAULT_SCORING_THRESHOLDS.minContrastRange,
  ) {
    if (!Array.isArray(pixels) || pixels.length === 0) {
      return { fill: 0, meanFill: 0, darkRatio: 0, trimmedMean: localPaper };
    }
    const sorted = [...pixels].sort((a, b) => a - b);
    const trim = Math.floor(sorted.length * 0.1);
    const slice =
      sorted.length > trim * 2 + 2
        ? sorted.slice(trim, sorted.length - trim)
        : sorted;
    const trimmedMean =
      slice.reduce((acc, v) => acc + v, 0) / Math.max(1, slice.length);

    const range = Math.max(localPaper - sheetInk, minRange);
    const meanFill = computeNormalizedFill(
      trimmedMean,
      localPaper,
      sheetInk,
      minRange,
    );

    const darkCutoff = localPaper - 0.35 * range;
    let darkCount = 0;
    for (let i = 0; i < sorted.length; i++) {
      if (sorted[i] < darkCutoff) darkCount++;
    }
    const darkRatio = darkCount / sorted.length;
    const fill = Math.max(0, Math.min(1.5, 0.65 * meanFill + 0.35 * darkRatio));

    return { fill, meanFill, darkRatio, trimmedMean };
  }

  /**
   * Resolves effective normalized thresholds from user settings or defaults.
   * Supports both modern normalized settings (0..1) and legacy 0..255 settings.
   */
  function resolveThresholds(settings = {}) {
    const t = { ...DEFAULT_SCORING_THRESHOLDS };
    if (
      typeof settings.markedFill === "number" &&
      Number.isFinite(settings.markedFill)
    ) {
      t.markedFill = Math.max(0.18, Math.min(0.85, settings.markedFill));
    }
    if (
      typeof settings.faintFill === "number" &&
      Number.isFinite(settings.faintFill)
    ) {
      t.faintFill = Math.max(0.08, Math.min(t.markedFill - 0.05, settings.faintFill));
    } else {
      t.faintFill = Math.max(0.1, Math.min(0.22, t.markedFill * 0.45));
    }
    if (
      typeof settings.secondaryFill === "number" &&
      Number.isFinite(settings.secondaryFill)
    ) {
      t.secondaryFill = Math.max(0.12, Math.min(0.6, settings.secondaryFill));
    }
    if (
      typeof settings.separationMin === "number" &&
      Number.isFinite(settings.separationMin)
    ) {
      // Accept either normalized (0..1) or legacy percentage-like (1..100)
      const sep =
        settings.separationMin > 1
          ? settings.separationMin / 100
          : settings.separationMin;
      t.separationMin = Math.max(0.04, Math.min(0.5, sep));
    }
    return t;
  }

  /**
   * Scores one question row (e.g. A/B/C/D) using local paper & sheet ink calibration.
   * Safely catches:
   * - clean marks on faded B&W photocopies or shadowed pages
   * - overwritten / double-marked rows (even with a large darkness gap)
   * - all-marked rows (never cancelled to blank)
   * - lightly shaded / hesitant marks (doubt band instead of silently blank)
   */
  function scoreQuestionRow(options, calibration, thresholds = {}) {
    const t = resolveThresholds(thresholds);
    const localPaper = calibration.localPaper;
    const sheetInk = calibration.sheetInk;

    const scored = options.map((opt) => {
      if (Array.isArray(opt.pixels) && opt.pixels.length > 0) {
        const m = computeCircularBubbleFill(
          opt.pixels,
          localPaper,
          sheetInk,
          t.minContrastRange,
        );
        return {
          ...opt,
          fill: m.fill,
          darkRatio: m.darkRatio,
          meanGray: m.trimmedMean,
        };
      }
      return {
        ...opt,
        fill: computeNormalizedFill(
          opt.meanGray,
          localPaper,
          sheetInk,
          t.minContrastRange,
        ),
      };
    });

    const sorted = [...scored].sort((a, b) => b.fill - a.fill);
    const darkest = sorted[0];
    const second = sorted[1] || { fill: 0 };
    const gap = darkest.fill - second.fill;

    // 1. Genuinely blank: even the darkest bubble is below the faint-mark floor
    if (darkest.fill < t.faintFill) {
      return {
        status: "blank",
        option: null,
        reason: "blank",
        bubbles: scored,
      };
    }

    // 2. Multiple / overwritten / all-marked: runner-up is also meaningfully dark
    if (second.fill >= t.secondaryFill) {
      return {
        status: "doubt",
        option: null,
        reason: "multiple",
        bubbles: scored,
      };
    }

    // 3. Faint / partial shading: above blank noise, below confident mark threshold
    if (darkest.fill < t.markedFill) {
      return {
        status: "doubt",
        option: darkest.option,
        reason: "faint",
        bubbles: scored,
      };
    }

    // 4. Low separation between darkest and runner-up
    if (gap < t.separationMin) {
      return {
        status: "doubt",
        option: darkest.option,
        reason: "low-gap",
        bubbles: scored,
      };
    }

    return {
      status: "answered",
      option: darkest.option,
      reason: "clear",
      bubbles: scored,
    };
  }

  /**
   * Decodes the 6-column Student ID / Roll Number bubble grid.
   * Each column contains 10 bubbles for digits '0'..'9'.
   */
  function scoreRollColumns(columns, calibration, thresholds = {}) {
    const t = resolveThresholds(thresholds);
    const digits = columns.map((colBubbles) => {
      const mapped = colBubbles.map((b) => ({
        option: String(b.digit),
        meanGray: b.meanGray,
        pixels: b.pixels,
      }));
      const res = scoreQuestionRow(mapped, calibration, t);
      return {
        digit: res.status === "answered" ? res.option : null,
        status: res.status,
        reason: res.reason,
        bubbles: res.bubbles,
      };
    });

    const isEmpty = digits.every((d) => d.status === "blank");
    const hasDoubt = digits.some((d) => d.status === "doubt");
    const hasPartialBlanks =
      !isEmpty && digits.some((d) => d.status === "blank");

    const value = isEmpty
      ? ""
      : digits
          .map((d) => {
            if (d.status === "answered") return d.digit;
            if (d.status === "doubt") return "?";
            return "";
          })
          .join("");

    return {
      value,
      digits,
      hasDoubt: hasDoubt || hasPartialBlanks,
      isEmpty,
    };
  }

  /**
   * Decodes the 3-column Course Code bubble grid (Col 0: A/B/C, Col 1-2: 0..9).
   */
  function scoreCourseCodeColumns(columns, calibration, thresholds = {}) {
    const t = resolveThresholds(thresholds);
    const chars = columns.map((colBubbles) => {
      const mapped = colBubbles.map((b) => ({
        option: String(b.value ?? b.digit),
        meanGray: b.meanGray,
        pixels: b.pixels,
      }));
      const res = scoreQuestionRow(mapped, calibration, t);
      return {
        char: res.status === "answered" ? res.option : null,
        status: res.status,
        reason: res.reason,
        bubbles: res.bubbles,
      };
    });

    const isEmpty = chars.every((c) => c.status === "blank");
    const hasDoubt = chars.some((c) => c.status === "doubt");
    const hasPartialBlanks = !isEmpty && chars.some((c) => c.status === "blank");

    const value = isEmpty
      ? ""
      : chars
          .map((c) => {
            if (c.status === "answered") return c.char;
            if (c.status === "doubt") return "?";
            return "";
          })
          .join("");

    return {
      value,
      chars,
      hasDoubt: hasDoubt || hasPartialBlanks,
      isEmpty,
    };
  }

  /**
   * Detects which of the 4 clockwise corner markers is the Top-Left hollow orientation marker.
   * Uses normalized contrast `(centerMean - ringMean) / max(paperMean - ringMean, 12)`
   * so faded B&W photocopies work just as reliably as crisp laser prints.
   *
   * @param {Array<{ringMean: number, centerMean: number, paperMean: number}>} stats
   * @returns {{ confident: boolean, tlIndex: number, rotationDeg: number, scores: number[] }}
   */
  function detectOrientationFromMarkerStats(stats) {
    if (!Array.isArray(stats) || stats.length !== 4) {
      return { confident: false, tlIndex: 0, rotationDeg: 0, scores: [] };
    }

    const scores = stats.map((s) => {
      const contrast = Math.max(s.paperMean - s.ringMean, 12);
      return (s.centerMean - s.ringMean) / contrast;
    });

    const ranked = scores
      .map((score, idx) => ({ idx, score }))
      .sort((a, b) => b.score - a.score);

    const best = ranked[0];
    const second = ranked[1];
    const gap = best.score - second.score;
    const confident = best.score >= 0.35 && gap >= 0.22;

    return {
      confident,
      tlIndex: confident ? best.idx : 0,
      rotationDeg: confident ? (best.idx * 90) % 360 : 0,
      scores,
    };
  }

  /**
   * Rotates a 4-point clockwise quad so `quad[tlIndex]` becomes index 0 (TL).
   */
  function rotateQuadToTopLeft(quad, tlIndex) {
    const idx = ((tlIndex % 4) + 4) % 4;
    return [
      quad[idx],
      quad[(idx + 1) % 4],
      quad[(idx + 2) % 4],
      quad[(idx + 3) % 4],
    ];
  }

  /**
   * Validates that 4 candidate corner markers form a plausible convex A4 sheet quad
   * (either portrait or 90-degree landscape) and that no stray logo/badge hijacked a corner.
   */
  function validateMarkerQuad(quad) {
    if (!Array.isArray(quad) || quad.length !== 4) {
      return { valid: false, reason: "missing-corners" };
    }

    for (const p of quad) {
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
        return { valid: false, reason: "invalid-point" };
      }
    }

    // 1. Convexity check via cross products of consecutive edges
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const p0 = quad[i];
      const p1 = quad[(i + 1) % 4];
      const p2 = quad[(i + 2) % 4];
      const cross =
        (p1.x - p0.x) * (p2.y - p1.y) - (p1.y - p0.y) * (p2.x - p1.x);
      if (Math.abs(cross) < 1e-3) {
        return { valid: false, reason: "collinear" };
      }
      const curSign = cross > 0 ? 1 : -1;
      if (sign === 0) sign = curSign;
      else if (curSign !== sign) {
        return { valid: false, reason: "non-convex" };
      }
    }

    // 2. Relative marker area consistency (prevents dark logo/badge hijack)
    const areas = quad
      .map((p) => p.area)
      .filter((a) => typeof a === "number" && a > 0);
    if (areas.length === 4) {
      const minA = Math.min(...areas);
      const maxA = Math.max(...areas);
      if (maxA / minA > 2.8) {
        return { valid: false, reason: "area-mismatch" };
      }
    }

    // 3. Edge lengths & A4 aspect ratio (portrait ~0.67 or landscape ~1.49)
    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const topW = dist(quad[0], quad[1]);
    const botW = dist(quad[3], quad[2]);
    const leftH = dist(quad[0], quad[3]);
    const rightH = dist(quad[1], quad[2]);

    if (Math.min(topW, botW, leftH, rightH) < 20) {
      return { valid: false, reason: "too-small" };
    }

    // Opposite edge perspective balance
    const wBalance = Math.max(topW, botW) / Math.min(topW, botW);
    const hBalance = Math.max(leftH, rightH) / Math.min(leftH, rightH);
    if (wBalance > 1.65 || hBalance > 1.65) {
      return { valid: false, reason: "severe-perspective" };
    }

    const avgW = (topW + botW) / 2;
    const avgH = (leftH + rightH) / 2;
    const aspect = avgW / avgH;

    const isPortrait = aspect >= 0.45 && aspect <= 0.92;
    const isLandscape = aspect >= 1.08 && aspect <= 2.2;
    if (!isPortrait && !isLandscape) {
      return { valid: false, reason: "bad-aspect" };
    }

    return {
      valid: true,
      orientation: isLandscape ? "landscape" : "portrait",
      aspect,
    };
  }

  /**
   * Escapes a cell value for CSV export and neutralizes spreadsheet formula injection
   * (=, +, -, @, tab, carriage return — including after leading whitespace).
   */
  function csvEscape(v) {
    let s = String(v ?? "");
    if (/^[\s\t\r]*[=+\-@]/.test(s) || /^[\t\r]/.test(s)) {
      s = "'" + s;
    }
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  /**
   * Safely parses JSON without conflating corrupted data with empty/missing data.
   */
  function parseJsonSafe(raw, fallback) {
    if (raw === null || raw === undefined || raw === "") {
      return { ok: true, value: fallback, corrupted: false };
    }
    try {
      return { ok: true, value: JSON.parse(raw), corrupted: false };
    } catch (err) {
      return { ok: false, value: fallback, corrupted: true, error: err };
    }
  }

  /**
   * Pure-JS HTML escaping (works identically in DOM and Node.js without creating elements).
   */
  function escapeHtmlText(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  /**
   * Computes an overall geometric alignment confidence score (0..1) from the
   * 5 interim calibration anchors and the 25 per-row timing-bar pairs.
   */
  function computeAlignmentConfidence(anchorResults = [], timingResults = []) {
    const totalAnchors = anchorResults.length || 5;
    const detectedAnchors = anchorResults.filter((a) => a && a.detected);
    const lockedAnchors = detectedAnchors.length;
    const anchorRatio = lockedAnchors / totalAnchors;

    const maxDriftPx = detectedAnchors.length
      ? Math.max(
          ...detectedAnchors.map((a) => Math.hypot(a.dx || 0, a.dy || 0)),
        )
      : Infinity;

    const totalTimingSides = timingResults.length * 2;
    const lockedTimingSides = timingResults.reduce(
      (acc, r) => acc + (r.leftDetected ? 1 : 0) + (r.rightDetected ? 1 : 0),
      0,
    );
    const timingRatio =
      totalTimingSides > 0 ? lockedTimingSides / totalTimingSides : 0;

    // Penalize large residual drift (> 6px = 1.5mm)
    const driftFactor = !Number.isFinite(maxDriftPx)
      ? 0
      : maxDriftPx <= 4
        ? 1
        : Math.max(0, 1 - (maxDriftPx - 4) / 10);

    const score = Math.max(
      0,
      Math.min(1, 0.65 * anchorRatio + 0.25 * timingRatio + 0.1 * driftFactor),
    );
    const reliable =
      lockedAnchors >= 3 && maxDriftPx <= 10 && score >= 0.72;

    return {
      score,
      percent: Math.round(score * 100),
      lockedAnchors,
      totalAnchors,
      lockedTimingSides,
      totalTimingSides,
      maxDriftPx: Number.isFinite(maxDriftPx) ? maxDriftPx : null,
      reliable,
    };
  }

  /**
   * Computes a clamped local (dx, dy) sampling offset for a bubble at (x, y)
   * using inverse-distance weighting over detected interim anchors, blended with
   * exact left/right timing-bar vertical tracking for that question row.
   */
  function interpolateLocalDrift(x, y, anchors = [], rowTiming = null) {
    const MAX_SHIFT_PX = 10; // ±2.5 mm safety clamp
    const clamp = (v) => Math.max(-MAX_SHIFT_PX, Math.min(MAX_SHIFT_PX, v));

    const validAnchors = anchors.filter(
      (a) =>
        a &&
        a.detected &&
        Number.isFinite(a.x) &&
        Number.isFinite(a.y) &&
        Number.isFinite(a.dx) &&
        Number.isFinite(a.dy),
    );

    let anchorDx = 0;
    let anchorDy = 0;
    if (validAnchors.length > 0) {
      let wSum = 0;
      let dxSum = 0;
      let dySum = 0;
      for (const a of validAnchors) {
        const d2 = (x - a.x) * (x - a.x) + (y - a.y) * (y - a.y);
        const w = 1 / (d2 + 400); // smooth weighting (20px regularization)
        wSum += w;
        dxSum += w * a.dx;
        dySum += w * a.dy;
      }
      anchorDx = dxSum / wSum;
      anchorDy = dySum / wSum;
    }

    let finalDy = anchorDy;
    if (rowTiming && (rowTiming.leftDetected || rowTiming.rightDetected)) {
      let timingDy;
      if (rowTiming.leftDetected && rowTiming.rightDetected) {
        const span = Math.max(1, rowTiming.xRight - rowTiming.xLeft);
        const t = Math.max(0, Math.min(1, (x - rowTiming.xLeft) / span));
        timingDy = rowTiming.dyLeft * (1 - t) + rowTiming.dyRight * t;
      } else if (rowTiming.leftDetected) {
        timingDy = rowTiming.dyLeft;
      } else {
        timingDy = rowTiming.dyRight;
      }
      finalDy = validAnchors.length > 0 ? 0.7 * timingDy + 0.3 * anchorDy : timingDy;
    }

    return {
      dx: clamp(anchorDx),
      dy: clamp(finalDy),
    };
  }

  /**
   * Maps PrepAcademy quiz question rows (`{ sort_order, correct_index }`)
   * into a 1-indexed PrepOMR answerKey (`{ "1": "A", "2": "C", ... }`), capped at maxQuestions.
   */
  function mapQuizQuestionsToAnswerKey(questions = [], maxQuestions = 40) {
    const letters = ["A", "B", "C", "D"];
    const ordered = [...(Array.isArray(questions) ? questions : [])].sort(
      (a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0),
    );
    const truncated = ordered.length > maxQuestions;
    const slice = ordered.slice(0, maxQuestions);
    const answerKey = {};
    let totalMapped = 0;

    slice.forEach((q, idx) => {
      const opt = letters[Number(q.correct_index)];
      if (opt) {
        answerKey[idx + 1] = opt;
        totalMapped++;
      }
    });

    return { answerKey, totalMapped, truncated };
  }

  return {
    DEFAULT_SCORING_THRESHOLDS,
    computeNormalizedFill,
    computeCircularBubbleFill,
    resolveThresholds,
    scoreQuestionRow,
    scoreRollColumns,
    scoreCourseCodeColumns,
    detectOrientationFromMarkerStats,
    rotateQuadToTopLeft,
    validateMarkerQuad,
    computeAlignmentConfidence,
    interpolateLocalDrift,
    mapQuizQuestionsToAnswerKey,
    csvEscape,
    parseJsonSafe,
    escapeHtmlText,
  };
});
