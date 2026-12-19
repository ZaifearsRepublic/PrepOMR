const test = require("node:test");
const assert = require("node:assert/strict");

const LayoutUtils = require("../js/layout.js");
const OmrCore = require("../js/omr-core.js");

// ================= 1. LAYOUT GEOMETRY (18 mm MARKERS + ROLL GRID) =================

test("layout uses 18mm photocopy-proof corner markers with orientation cutout", () => {
  const { marker, page } = LayoutUtils.LAYOUT_MM;
  assert.equal(marker.size, 18);
  assert.equal(marker.inset, 7);
  assert.ok(
    marker.orientationCutoutRatio >= 0.35 &&
      marker.orientationCutoutRatio <= 0.5,
    "TL marker must define a clear white inner cutout ratio",
  );

  const centers = LayoutUtils.getCanonicalMarkerCenters();
  assert.equal(centers.length, 4);
  const expectedOffset = LayoutUtils.mmToPx(marker.inset + marker.size / 2);
  assert.deepEqual(centers[0], { x: expectedOffset, y: expectedOffset });
  assert.deepEqual(centers[1], {
    x: LayoutUtils.mmToPx(page.width - marker.inset - marker.size / 2),
    y: expectedOffset,
  });
});

test("40-question grid, 5-digit ID grid, and 3-char course code grid never overlap corner markers or each other", () => {
  const { page, marker, grid, rollGrid, courseGrid } = LayoutUtils.LAYOUT_MM;
  assert.equal(grid.numQuestions, 40);
  const bubbles = LayoutUtils.getBubbleGrid();
  assert.equal(bubbles.length, 40 * 4);

  assert.equal(rollGrid.digits, 5);
  const rollBubbles = LayoutUtils.getRollGrid();
  assert.equal(rollBubbles.length, 5 * 10);

  const courseBubbles = LayoutUtils.getCourseCodeGrid();
  // Col 0: A/B/C (3 bubbles), Col 1: 0-9 (10), Col 2: 0-9 (10) => 23 bubbles
  assert.equal(courseBubbles.length, 23);
  const col0Labels = courseBubbles
    .filter((b) => b.col === 0)
    .map((b) => b.value);
  assert.deepEqual(col0Labels, ["A", "B", "C"]);
  assert.equal(courseBubbles.filter((b) => b.col === 1).length, 10);
  assert.equal(courseBubbles.filter((b) => b.col === 2).length, 10);

  const mOuter = marker.inset + marker.size;
  const markerBoxes = [
    { x0: marker.inset, y0: marker.inset, x1: mOuter, y1: mOuter },
    {
      x0: page.width - mOuter,
      y0: marker.inset,
      x1: page.width - marker.inset,
      y1: mOuter,
    },
    {
      x0: page.width - mOuter,
      y0: page.height - mOuter,
      x1: page.width - marker.inset,
      y1: page.height - marker.inset,
    },
    {
      x0: marker.inset,
      y0: page.height - mOuter,
      x1: mOuter,
      y1: page.height - marker.inset,
    },
  ];

  const allCircles = [
    ...bubbles.map((b) => ({
      x: b.xMm,
      y: b.yMm,
      r: grid.bubbleDiameter / 2,
      tag: `Q${b.question}${b.option}`,
    })),
    ...rollBubbles.map((b) => ({
      x: b.xMm,
      y: b.yMm,
      r: rollGrid.bubbleDiameter / 2,
      tag: `ID${b.col}_${b.digit}`,
    })),
    ...courseBubbles.map((b) => ({
      x: b.xMm,
      y: b.yMm,
      r: courseGrid.bubbleDiameter / 2,
      tag: `CC${b.col}_${b.value}`,
    })),
  ];

  for (const c of allCircles) {
    for (const box of markerBoxes) {
      const overlaps =
        c.x + c.r + 2 > box.x0 &&
        c.x - c.r - 2 < box.x1 &&
        c.y + c.r + 2 > box.y0 &&
        c.y - c.r - 2 < box.y1;
      assert.equal(
        overlaps,
        false,
        `${c.tag} must stay at least 2mm clear of corner markers`,
      );
    }
  }

  // Ensure ID & Course grids sit cleanly above question grid and do not overlap each other
  const maxTopGridY = Math.max(
    ...rollBubbles.map((b) => b.yMm + rollGrid.bubbleDiameter / 2),
    ...courseBubbles.map((b) => b.yMm + courseGrid.bubbleDiameter / 2),
  );
  const minQuestionY =
    Math.min(...bubbles.map((b) => b.yMm)) - grid.bubbleDiameter / 2;
  assert.ok(
    maxTopGridY + 4 < minQuestionY,
    `Top grids bottom (${maxTopGridY}mm) must clear question grid top (${minQuestionY}mm)`,
  );

  const maxRollX = Math.max(...rollBubbles.map((b) => b.xMm)) + rollGrid.bubbleDiameter / 2;
  const minCourseX = Math.min(...courseBubbles.map((b) => b.xMm)) - courseGrid.bubbleDiameter / 2;
  assert.ok(
    maxRollX + 4 < minCourseX,
    `Student ID grid (${maxRollX}mm) must stay clear of Course Code grid (${minCourseX}mm)`,
  );
});

test("safeMm rejects NaN/undefined so sheet layout never outputs NaNmm", () => {
  assert.equal(LayoutUtils.safeMm(12.5), "12.5mm");
  assert.throws(() => LayoutUtils.safeMm(NaN), /finite/i);
  assert.throws(() => LayoutUtils.safeMm(undefined), /finite/i);
});

// ================= 2. ORIENTATION DETECTION (FADED B&W & 90/180/270 ROTATION) =================

test("detectOrientationFromMarkerStats detects TL hollow marker on faded B&W photocopies", () => {
  // Faded photocopy: paper ~205, black marker ink ~158 (above old 155 threshold!),
  // TL center is hollow white paper (~200), other 3 centers are dark ink (~160).
  const stats = [
    { ringMean: 160, centerMean: 162, paperMean: 205 }, // idx 0 (solid)
    { ringMean: 159, centerMean: 201, paperMean: 205 }, // idx 1 (hollow TL -> rotated 90 deg CW!)
    { ringMean: 158, centerMean: 161, paperMean: 205 }, // idx 2 (solid)
    { ringMean: 161, centerMean: 160, paperMean: 205 }, // idx 3 (solid)
  ];

  const res = OmrCore.detectOrientationFromMarkerStats(stats);
  assert.equal(res.confident, true);
  assert.equal(res.tlIndex, 1);
  assert.equal(res.rotationDeg, 90);
});

test("detectOrientationFromMarkerStats detects 180 and 270 degree rotations and reorders quad", () => {
  const quad = [
    { x: 10, y: 10 },
    { x: 200, y: 10 },
    { x: 200, y: 280 },
    { x: 10, y: 280 },
  ];

  // Hollow marker at index 2 (bottom-right -> 180 deg)
  const stats180 = [
    { ringMean: 40, centerMean: 42, paperMean: 230 },
    { ringMean: 38, centerMean: 40, paperMean: 230 },
    { ringMean: 41, centerMean: 220, paperMean: 230 },
    { ringMean: 39, centerMean: 43, paperMean: 230 },
  ];
  const r180 = OmrCore.detectOrientationFromMarkerStats(stats180);
  assert.equal(r180.confident, true);
  assert.equal(r180.tlIndex, 2);
  assert.equal(r180.rotationDeg, 180);

  const reordered = OmrCore.rotateQuadToTopLeft(quad, r180.tlIndex);
  assert.deepEqual(reordered, [quad[2], quad[3], quad[0], quad[1]]);

  // Hollow marker at index 3 (bottom-left -> 270 deg)
  const stats270 = [
    { ringMean: 80, centerMean: 82, paperMean: 210 },
    { ringMean: 79, centerMean: 84, paperMean: 210 },
    { ringMean: 81, centerMean: 80, paperMean: 210 },
    { ringMean: 80, centerMean: 204, paperMean: 210 },
  ];
  const r270 = OmrCore.detectOrientationFromMarkerStats(stats270);
  assert.equal(r270.confident, true);
  assert.equal(r270.tlIndex, 3);
  assert.equal(r270.rotationDeg, 270);
});

test("detectOrientationFromMarkerStats flags non-confident when all markers look solid", () => {
  const stats = [
    { ringMean: 50, centerMean: 52, paperMean: 220 },
    { ringMean: 48, centerMean: 51, paperMean: 220 },
    { ringMean: 49, centerMean: 50, paperMean: 220 },
    { ringMean: 51, centerMean: 53, paperMean: 220 },
  ];
  const res = OmrCore.detectOrientationFromMarkerStats(stats);
  assert.equal(res.confident, false);
});

// ================= 3. QUAD & MARKER VALIDATION =================

test("validateMarkerQuad accepts portrait and landscape A4 quads and rejects logo hijack", () => {
  // Portrait A4 center-to-center ratio: (210-32)/(297-32) = 178/265 = 0.672
  const portraitQuad = [
    { x: 64, y: 64, area: 420 },
    { x: 420, y: 64, area: 430 },
    { x: 420, y: 594, area: 410 },
    { x: 64, y: 594, area: 425 },
  ];
  assert.equal(OmrCore.validateMarkerQuad(portraitQuad).valid, true);

  // Landscape (90 deg rotated) A4 quad
  const landscapeQuad = [
    { x: 64, y: 64, area: 420 },
    { x: 594, y: 64, area: 430 },
    { x: 594, y: 420, area: 410 },
    { x: 64, y: 420, area: 425 },
  ];
  assert.equal(OmrCore.validateMarkerQuad(landscapeQuad).valid, true);

  // Logo hijack: one marker has 5x larger area than the others
  const hijackedQuad = [
    { x: 64, y: 64, area: 2100 },
    { x: 420, y: 64, area: 420 },
    { x: 420, y: 594, area: 410 },
    { x: 64, y: 594, area: 425 },
  ];
  assert.equal(OmrCore.validateMarkerQuad(hijackedQuad).valid, false);
});

// ================= 4. BUBBLE SCORING (MESSY, OVERWRITTEN, FAINT, FADED) =================

test("scoreQuestionRow reads clean mark on faded photocopy using local normalization", () => {
  // Faded photocopy with shadow: localPaper = 175, sheetInk = 115 (range = 60)
  // B is marked at gray 130 => normalized fill = (175 - 130) / 60 = 0.75
  const row = OmrCore.scoreQuestionRow(
    [
      { option: "A", meanGray: 173 },
      { option: "B", meanGray: 130 },
      { option: "C", meanGray: 174 },
      { option: "D", meanGray: 172 },
    ],
    { localPaper: 175, sheetInk: 115 },
  );
  assert.equal(row.status, "answered");
  assert.equal(row.option, "B");
});

test("scoreQuestionRow flags double-marked / overwritten row as doubt even with large gap", () => {
  // Student marked A lightly/crossed out (fill ~0.42), then darkly marked C (fill ~0.88).
  // Gap is 0.46 (huge!), but BOTH bubbles are clearly marked -> MUST be 'doubt'!
  const row = OmrCore.scoreQuestionRow(
    [
      { option: "A", meanGray: 158 }, // (220-158)/150 = 0.413
      { option: "B", meanGray: 216 }, // 0.026
      { option: "C", meanGray: 88 },  // (220-88)/150 = 0.88
      { option: "D", meanGray: 218 }, // 0.013
    ],
    { localPaper: 220, sheetInk: 70 },
  );
  assert.equal(row.status, "doubt");
  assert.equal(row.reason, "multiple");
});

test("scoreQuestionRow flags all-marked row as doubt rather than cancelling to blank", () => {
  const row = OmrCore.scoreQuestionRow(
    [
      { option: "A", meanGray: 95 },
      { option: "B", meanGray: 98 },
      { option: "C", meanGray: 92 },
      { option: "D", meanGray: 100 },
    ],
    { localPaper: 225, sheetInk: 65 },
  );
  assert.equal(row.status, "doubt");
  assert.equal(row.reason, "multiple");
});

test("scoreQuestionRow flags light/partial shading as doubt instead of silently blank", () => {
  // Student barely shaded D (fill ~0.24): too faint to trust as answered, too dark to ignore as blank
  const row = OmrCore.scoreQuestionRow(
    [
      { option: "A", meanGray: 220 },
      { option: "B", meanGray: 219 },
      { option: "C", meanGray: 221 },
      { option: "D", meanGray: 184 }, // (220-184)/150 = 0.24
    ],
    { localPaper: 220, sheetInk: 70 },
  );
  assert.equal(row.status, "doubt");
  assert.equal(row.reason, "faint");
});

test("scoreQuestionRow reads genuinely blank row as blank", () => {
  const row = OmrCore.scoreQuestionRow(
    [
      { option: "A", meanGray: 218 },
      { option: "B", meanGray: 220 },
      { option: "C", meanGray: 217 },
      { option: "D", meanGray: 221 },
    ],
    { localPaper: 220, sheetInk: 70 },
  );
  assert.equal(row.status, "blank");
  assert.equal(row.option, null);
});

test("scoreRollColumns decodes 5-digit student ID and flags ambiguous columns", () => {
  const makeCol = (markedDigits) =>
    Array.from({ length: 10 }, (_, d) => ({
      digit: String(d),
      meanGray: markedDigits.includes(d) ? 80 : 220,
    }));

  // Clean 5-digit Student ID: 04291
  const clean = OmrCore.scoreRollColumns(
    [
      makeCol([0]),
      makeCol([4]),
      makeCol([2]),
      makeCol([9]),
      makeCol([1]),
    ],
    { localPaper: 220, sheetInk: 70 },
  );
  assert.equal(clean.value, "04291");
  assert.equal(clean.hasDoubt, false);
  assert.equal(clean.isEmpty, false);

  // Ambiguous column 2 (both 3 and 7 shaded)
  const messy = OmrCore.scoreRollColumns(
    [
      makeCol([1]),
      makeCol([3, 7]),
      makeCol([0]),
      makeCol([2]),
      makeCol([8]),
    ],
    { localPaper: 220, sheetInk: 70 },
  );
  assert.equal(messy.value, "1?028");
  assert.equal(messy.hasDoubt, true);
});

test("scoreCourseCodeColumns decodes 3-char course code (A/B/C + 2 digits) and flags doubt", () => {
  const makeAlphaCol = (marked) =>
    ["A", "B", "C"].map((ch) => ({
      value: ch,
      meanGray: marked.includes(ch) ? 80 : 220,
    }));
  const makeDigitCol = (marked) =>
    Array.from({ length: 10 }, (_, d) => ({
      value: String(d),
      meanGray: marked.includes(d) ? 80 : 220,
    }));

  const clean = OmrCore.scoreCourseCodeColumns(
    [makeAlphaCol(["B"]), makeDigitCol([0]), makeDigitCol([7])],
    { localPaper: 220, sheetInk: 70 },
  );
  assert.equal(clean.value, "B07");
  assert.equal(clean.hasDoubt, false);
  assert.equal(clean.isEmpty, false);

  // Double-marked letter column (A and C)
  const messy = OmrCore.scoreCourseCodeColumns(
    [makeAlphaCol(["A", "C"]), makeDigitCol([1]), makeDigitCol([4])],
    { localPaper: 220, sheetInk: 70 },
  );
  assert.equal(messy.value, "?14");
  assert.equal(messy.hasDoubt, true);
});

// ================= 5. CSV INJECTION & STORAGE RESILIENCE =================

test("csvEscape neutralizes spreadsheet formula injection including leading whitespace", () => {
  assert.equal(OmrCore.csvEscape("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0");
  assert.equal(OmrCore.csvEscape("+SUM(A1:A2)"), "'+SUM(A1:A2)");
  assert.equal(OmrCore.csvEscape("-2+3"), "'-2+3");
  assert.equal(OmrCore.csvEscape("@HYPERLINK(\"http://evil\")"), "\"'@HYPERLINK(\"\"http://evil\"\")\"");
  assert.equal(OmrCore.csvEscape("  =1+1"), "'  =1+1");
  assert.equal(OmrCore.csvEscape("\t=1+1"), "'\t=1+1");
  assert.equal(OmrCore.csvEscape("Alice, Bob"), "\"Alice, Bob\"");
  assert.equal(OmrCore.csvEscape("1042"), "1042");
});

test("parseJsonSafe distinguishes corrupted storage from empty storage", () => {
  assert.deepEqual(OmrCore.parseJsonSafe(null, []), {
    ok: true,
    value: [],
    corrupted: false,
  });
  assert.deepEqual(OmrCore.parseJsonSafe('[{"id":"1"}]', []), {
    ok: true,
    value: [{ id: "1" }],
    corrupted: false,
  });
  const bad = OmrCore.parseJsonSafe("{corrupted json", []);
  assert.equal(bad.ok, false);
  assert.equal(bad.corrupted, true);
});

test("escapeHtmlText escapes all dangerous HTML characters", () => {
  assert.equal(
    OmrCore.escapeHtmlText('<img src=x onerror="alert(1)"> & \'test\''),
    "&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39;test&#39;",
  );
});

// ================= 6. INTERIM ANCHORS, TIMING TRACKS & LOCAL DRIFT CORRECTION =================

test("layout defines 5 interim anchors and 40 per-row timing bars clear of all bubbles and corners", () => {
  const { page, marker, grid, rollGrid, courseGrid, interimAnchor, timingMark } =
    LayoutUtils.LAYOUT_MM;
  const anchors = LayoutUtils.getInterimAnchors();
  const timing = LayoutUtils.getTimingMarks();

  assert.equal(anchors.length, 5, "Expected 5 interim calibration anchors");
  assert.equal(timing.length, 40, "Expected 20 left + 20 right per-row timing bars");
  assert.ok(interimAnchor.size >= 6, "Interim anchors should be at least 6mm");
  assert.ok(timingMark.width >= 4 && timingMark.height >= 2);

  const bubbles = LayoutUtils.getBubbleGrid();
  const rollBubbles = LayoutUtils.getRollGrid();
  const courseBubbles = LayoutUtils.getCourseCodeGrid();

  const mOuter = marker.inset + marker.size;
  const cornerBoxes = [
    { x0: marker.inset, y0: marker.inset, x1: mOuter, y1: mOuter },
    { x0: page.width - mOuter, y0: marker.inset, x1: page.width - marker.inset, y1: mOuter },
    { x0: page.width - mOuter, y0: page.height - mOuter, x1: page.width - marker.inset, y1: page.height - marker.inset },
    { x0: marker.inset, y0: page.height - mOuter, x1: mOuter, y1: page.height - marker.inset },
  ];

  for (const a of anchors) {
    const half = interimAnchor.size / 2;
    for (const c of cornerBoxes) {
      const overlaps =
        a.xMm + half + 1.5 > c.x0 &&
        a.xMm - half - 1.5 < c.x1 &&
        a.yMm + half + 1.5 > c.y0 &&
        a.yMm - half - 1.5 < c.y1;
      assert.equal(overlaps, false, `Interim anchor ${a.id} overlaps corner marker`);
    }
    for (const b of bubbles) {
      const dist = Math.hypot(a.xMm - b.xMm, a.yMm - b.yMm);
      assert.ok(
        dist > half + grid.bubbleDiameter / 2 + 2,
        `Interim anchor ${a.id} too close to Q${b.question}${b.option}`,
      );
    }
    for (const rb of rollBubbles) {
      const dist = Math.hypot(a.xMm - rb.xMm, a.yMm - rb.yMm);
      assert.ok(
        dist > half + rollGrid.bubbleDiameter / 2 + 2,
        `Interim anchor ${a.id} too close to ID bubble`,
      );
    }
    for (const cb of courseBubbles) {
      const dist = Math.hypot(a.xMm - cb.xMm, a.yMm - cb.yMm);
      assert.ok(
        dist > half + courseGrid.bubbleDiameter / 2 + 2,
        `Interim anchor ${a.id} too close to course bubble`,
      );
    }
  }

  // Every timing bar must align with a question row Y and stay clear of all bubbles
  const rowYs = new Set(bubbles.map((b) => b.yMm));
  for (const tm of timing) {
    assert.ok(rowYs.has(tm.yMm), `Timing mark row ${tm.row} must match question row Y`);
    for (const b of bubbles) {
      const dx = Math.abs(tm.xMm - b.xMm);
      const dy = Math.abs(tm.yMm - b.yMm);
      const overlaps =
        dx < timingMark.width / 2 + grid.bubbleDiameter / 2 + 2 &&
        dy < timingMark.height / 2 + grid.bubbleDiameter / 2 + 1;
      assert.equal(overlaps, false, `Timing mark overlaps Q${b.question}${b.option}`);
    }
  }
});

test("computeAlignmentConfidence scores locked sheets high and rejects drifted or missing anchors", () => {
  const lockedAnchors = [
    { id: "midLeft", detected: true, dx: 0.8, dy: -0.5 },
    { id: "midRight", detected: true, dx: -0.6, dy: 0.4 },
    { id: "spineTop", detected: true, dx: 0.2, dy: 0.3 },
    { id: "spineMid", detected: true, dx: 1.0, dy: -0.7 },
    { id: "spineBot", detected: true, dx: -0.4, dy: 0.5 },
  ];
  const lockedTiming = Array.from({ length: 25 }, (_, row) => ({
    row,
    leftDetected: true,
    rightDetected: true,
    dyLeft: 0.3,
    dyRight: -0.2,
  }));

  const high = OmrCore.computeAlignmentConfidence(lockedAnchors, lockedTiming);
  assert.equal(high.reliable, true);
  assert.ok(high.score >= 0.92, `Expected >= 0.92, got ${high.score}`);
  assert.equal(high.lockedAnchors, 5);

  // Badly warped / shifted sheet: only 1/5 anchors detected
  const badAnchors = [
    { id: "midLeft", detected: true, dx: 9.5, dy: 8.0 },
    { id: "midRight", detected: false, dx: 0, dy: 0 },
    { id: "spineTop", detected: false, dx: 0, dy: 0 },
    { id: "spineMid", detected: false, dx: 0, dy: 0 },
    { id: "spineBot", detected: false, dx: 0, dy: 0 },
  ];
  const low = OmrCore.computeAlignmentConfidence(badAnchors, []);
  assert.equal(low.reliable, false);
  assert.ok(low.score < 0.5);
});

test("interpolateLocalDrift corrects mid-page paper bow using interim anchors and row timing bars", () => {
  const anchors = [
    { id: "midLeft", x: 56, y: 356, detected: true, dx: 0, dy: 0 },
    { id: "midRight", x: 784, y: 356, detected: true, dx: 0, dy: 0 },
    { id: "spineTop", x: 420, y: 384, detected: true, dx: 1, dy: 1 },
    { id: "spineMid", x: 420, y: 712, detected: true, dx: 4, dy: 5 },
    { id: "spineBot", x: 420, y: 1036, detected: true, dx: 0, dy: 0 },
  ];

  const rowTiming = {
    leftDetected: true,
    rightDetected: true,
    xLeft: 46,
    xRight: 794,
    dyLeft: 2,
    dyRight: 6,
  };

  // Point near center-mid should pick up positive dx from spineMid and interpolated dy between left(2) and right(6)
  const drift = OmrCore.interpolateLocalDrift(420, 712, anchors, rowTiming);
  assert.ok(drift.dx > 2.5 && drift.dx <= 4.5, `Expected dx ~4, got ${drift.dx}`);
  assert.ok(drift.dy > 3.0 && drift.dy <= 5.5, `Expected dy ~4-5, got ${drift.dy}`);

  // Extreme outlier anchor drift must be safely clamped to <= 10px
  const wildAnchors = [
    { id: "spineMid", x: 420, y: 712, detected: true, dx: 40, dy: -40 },
  ];
  const clamped = OmrCore.interpolateLocalDrift(420, 712, wildAnchors, null);
  assert.ok(Math.abs(clamped.dx) <= 10 && Math.abs(clamped.dy) <= 10);
});

// ================= 7. BAD-PRINT / TONER-SPECK / GLARE-PROOF BUBBLE METRICS =================

test("computeCircularBubbleFill ignores isolated toner specks inside blank bubbles", () => {
  // 48 blank paper pixels (~218) + 2 dark photocopy toner specks (55)
  const pixels = [
    ...Array(48).fill(218),
    55,
    60,
  ];
  const res = OmrCore.computeCircularBubbleFill(pixels, 220, 70);
  assert.ok(
    res.fill < 0.12,
    `Isolated toner specks should stay blank (<0.12), got ${res.fill}`,
  );
  assert.ok(res.darkRatio < 0.1);
});

test("computeCircularBubbleFill stays confident on darkly marked bubble with paper glare", () => {
  // 42 dark pen/pencil pixels (~90) + 6 bright specular glare pixels (~210)
  const pixels = [
    ...Array(42).fill(90),
    ...Array(6).fill(210),
  ];
  const res = OmrCore.computeCircularBubbleFill(pixels, 220, 70);
  assert.ok(
    res.fill > 0.72,
    `Marked bubble with small glare should stay strongly marked (>0.72), got ${res.fill}`,
  );
  assert.ok(res.darkRatio > 0.8);
});

test("computeCircularBubbleFill detects faded B&W photocopy marks cleanly", () => {
  // Terrible photocopy: paper=185, marker ink=130, shaded bubble=145
  const pixels = Array(40).fill(145);
  const res = OmrCore.computeCircularBubbleFill(pixels, 185, 130);
  assert.ok(
    res.fill > 0.65,
    `Faded photocopy mark should normalize >0.65, got ${res.fill}`,
  );
});

// ================= 8. PREPACADEMY QUIZ ANSWER-KEY MAPPING =================

test("mapQuizQuestionsToAnswerKey converts 0-based correct_index to A/B/C/D and caps at 40", () => {
  const questions = [
    { sort_order: 2, correct_index: 2 }, // Q2 -> C
    { sort_order: 1, correct_index: 0 }, // Q1 -> A
    { sort_order: 3, correct_index: 3 }, // Q3 -> D
    { sort_order: 4, correct_index: 1 }, // Q4 -> B
    { sort_order: 5, correct_index: 9 }, // invalid index -> skipped
  ];

  const mapped = OmrCore.mapQuizQuestionsToAnswerKey(questions, 40);
  assert.deepEqual(mapped.answerKey, { 1: "A", 2: "C", 3: "D", 4: "B" });
  assert.equal(mapped.totalMapped, 4);
  assert.equal(mapped.truncated, false);

  // Verify cap at 40 questions
  const fiftyQs = Array.from({ length: 50 }, (_, i) => ({
    sort_order: i + 1,
    correct_index: i % 4,
  }));
  const capped = OmrCore.mapQuizQuestionsToAnswerKey(fiftyQs, 40);
  assert.equal(capped.totalMapped, 40);
  assert.equal(capped.truncated, true);
  assert.equal(capped.answerKey[40], "D");
  assert.equal(capped.answerKey[41], undefined);
});
