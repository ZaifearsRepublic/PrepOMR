/**
 * layout.js - Defines the PreAcademy A4 OMR sheet geometry in millimeters and canonical pixels.
 * Shared by exam.js (print), sheet.html (standalone print), scan.js (CV), and tests.
 *
 * Fiducial system:
 * - 4x 18 mm corner markers (Top-Left has a 42% white inner cutout for 0/90/180/270° orientation)
 * - 5x 7 mm interim calibration anchors (midLeft, midRight, spineTop, spineMid, spineBot)
 * - 40x per-row Scantron timing bars (20 left + 20 right, aligned to every question row)
 *
 * Grids:
 * - 5-digit Student ID bubble grid (0..9 x 5 cols)
 * - 3-char Course Code bubble grid (Col 0: A/B/C, Col 1: 0..9, Col 2: 0..9)
 * - Up to 40 questions (2 columns x 20 spacious rows, A/B/C/D)
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  if (typeof root !== "undefined") {
    root.LayoutUtils = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const LAYOUT_MM = {
    page: { width: 210, height: 297 }, // A4

    // Large 18 mm photocopy-proof corner markers.
    // Top-left marker has a concentric white inner square for orientation detection.
    marker: {
      size: 18, // mm edge length
      inset: 7, // mm from page edge to marker outer edge
      orientationCutoutRatio: 0.42, // inner white square = 42% of marker size (~7.56 mm)
    },

    // 5 interim calibration anchors (mid-edges + center spine) to verify alignment & track paper bow
    interimAnchor: {
      size: 7, // mm solid black square
    },

    // Per-row timing bars on left and right margins aligned with every question row
    timingMark: {
      width: 5.5, // mm
      height: 2.4, // mm
      leftX: 11.5, // mm center X on left margin
      rightX: 198.5, // mm center X on right margin
    },

    // PreAcademy branded header (sits cleanly between TL and TR markers)
    header: {
      top: 7.5,
      left: 30,
      right: 30,
      height: 18,
    },

    // Student info fields [Name, Batch/Sec, Signature] on the left of the top section
    studentInfo: {
      top: 28,
      left: 18,
      width: 72,
      height: 37,
    },

    // Visual marking guide below student info on the left
    noteBox: {
      top: 68,
      left: 18,
      width: 72,
      height: 21,
    },

    // 5-digit Student ID bubble grid (middle of top section)
    rollGrid: {
      boxLeft: 94,
      boxTop: 28,
      boxWidth: 54,
      boxHeight: 61,
      digits: 5,
      firstColX: 102, // mm center of first digit column
      colGap: 9.5, // mm center-to-center horizontal spacing (102..140mm)
      firstRowY: 43.0, // mm center of digit '0' row
      rowGap: 4.7, // mm center-to-center vertical spacing (0..9 -> 43.0..85.3mm)
      bubbleDiameter: 3.6, // mm
    },

    // 3-char Course Code bubble grid (right of top section: Col 0 = A/B/C, Col 1-2 = 0..9)
    courseGrid: {
      boxLeft: 152,
      boxTop: 28,
      boxWidth: 40,
      boxHeight: 61,
      columns: [
        ["A", "B", "C"],
        ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"],
        ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"],
      ],
      firstColX: 161, // mm center of col 0 (161, 172, 183mm)
      colGap: 11.0, // mm center-to-center horizontal spacing
      firstRowY: 43.0, // aligned with Student ID rows
      rowGap: 4.7, // aligned with Student ID rows
      bubbleDiameter: 3.6, // mm
    },

    // 40-question spacious answer bubble grid (2 columns x 20 rows)
    grid: {
      top: 104,
      headerY: 97.5, // mm Y for column "A  B  C  D" headers
      bottom: 26, // mm reserved at bottom below the grid (clears 18mm bottom markers)
      sideMargin: 29,
      numQuestions: 40,
      columns: 2,
      optionsPerQuestion: 4,
      optionLabels: ["A", "B", "C", "D"],
      colGap: 20, // mm gap between the two column blocks (clears center-spine anchors)
      rowHeight: 8.2, // mm spacious pitch (20 rows -> y=104.0..259.8mm)
      bubbleDiameter: 4.8, // mm generous bubble size for clean shading
      bubbleGap: 12.5, // mm center-to-center spacing between option bubbles
      questionLabelWidth: 11, // mm reserved for question number ("1.", "40.")
    },

    footer: {
      top: 280,
      left: 30,
      right: 30,
    },
  };

  // Canonical pixels per millimeter after perspective de-warp (840 x 1188 px for A4).
  const PX_PER_MM = 4;

  function mmToPx(mm) {
    if (typeof mm !== "number" || !Number.isFinite(mm)) {
      throw new TypeError(`Expected a finite millimeter value, got: ${mm}`);
    }
    return Math.round(mm * PX_PER_MM);
  }

  function safeMm(mm) {
    if (typeof mm !== "number" || !Number.isFinite(mm)) {
      throw new TypeError(`Expected a finite millimeter value, got: ${mm}`);
    }
    return `${mm}mm`;
  }

  function getCanonicalMarkerCenters() {
    const { page, marker } = LAYOUT_MM;
    const half = marker.size / 2;
    const left = marker.inset + half;
    const right = page.width - marker.inset - half;
    const top = marker.inset + half;
    const bottom = page.height - marker.inset - half;
    return [
      { x: mmToPx(left), y: mmToPx(top) }, // top-left (orientation marker)
      { x: mmToPx(right), y: mmToPx(top) }, // top-right
      { x: mmToPx(right), y: mmToPx(bottom) }, // bottom-right
      { x: mmToPx(left), y: mmToPx(bottom) }, // bottom-left
    ];
  }

  function getCanonicalSize() {
    return {
      width: mmToPx(LAYOUT_MM.page.width),
      height: mmToPx(LAYOUT_MM.page.height),
    };
  }

  function getInterimAnchors() {
    const g = LAYOUT_MM.grid;
    const rowsPerCol = Math.ceil(g.numQuestions / g.columns);
    const topRowY = g.top;
    const midRowY = g.top + Math.floor((rowsPerCol - 1) / 2) * g.rowHeight;
    const botRowY = g.top + (rowsPerCol - 1) * g.rowHeight;
    const spineX = 98; // centered cleanly in the 79.9..115mm gap between Col 0 & Col 1

    return [
      { id: "midLeft", xMm: LAYOUT_MM.timingMark.leftX, yMm: 95.5 },
      { id: "midRight", xMm: LAYOUT_MM.timingMark.rightX, yMm: 95.5 },
      { id: "spineTop", xMm: spineX, yMm: topRowY },
      { id: "spineMid", xMm: spineX, yMm: midRowY },
      { id: "spineBot", xMm: spineX, yMm: botRowY },
    ];
  }

  function getInterimAnchorsPx() {
    return getInterimAnchors().map((a) => ({
      id: a.id,
      x: mmToPx(a.xMm),
      y: mmToPx(a.yMm),
    }));
  }

  function getTimingMarks() {
    const g = LAYOUT_MM.grid;
    const tm = LAYOUT_MM.timingMark;
    const rowsPerCol = Math.ceil(g.numQuestions / g.columns);
    const marks = [];
    for (let row = 0; row < rowsPerCol; row++) {
      const yMm = g.top + row * g.rowHeight;
      marks.push({ row, side: "left", xMm: tm.leftX, yMm });
      marks.push({ row, side: "right", xMm: tm.rightX, yMm });
    }
    return marks;
  }

  function getTimingMarksPx() {
    return getTimingMarks().map((m) => ({
      row: m.row,
      side: m.side,
      x: mmToPx(m.xMm),
      y: mmToPx(m.yMm),
    }));
  }

  function getBubbleGrid() {
    const g = LAYOUT_MM.grid;
    const rowsPerCol = Math.ceil(g.numQuestions / g.columns);
    const colWidth =
      (LAYOUT_MM.page.width - 2 * g.sideMargin - (g.columns - 1) * g.colGap) /
      g.columns;

    const bubbles = [];
    for (let q = 1; q <= g.numQuestions; q++) {
      const col = Math.floor((q - 1) / rowsPerCol);
      const rowInCol = (q - 1) % rowsPerCol;
      const colLeft = g.sideMargin + col * (colWidth + g.colGap);
      const yMm = g.top + rowInCol * g.rowHeight;
      for (let o = 0; o < g.optionsPerQuestion; o++) {
        const xMm = colLeft + g.questionLabelWidth + o * g.bubbleGap;
        bubbles.push({ question: q, option: g.optionLabels[o], xMm, yMm });
      }
    }
    return bubbles;
  }

  function getBubbleGridPx() {
    return getBubbleGrid().map((b) => ({
      question: b.question,
      option: b.option,
      x: mmToPx(b.xMm),
      y: mmToPx(b.yMm),
    }));
  }

  function getRollGrid() {
    const r = LAYOUT_MM.rollGrid;
    const bubbles = [];
    for (let col = 0; col < r.digits; col++) {
      const xMm = r.firstColX + col * r.colGap;
      for (let digit = 0; digit <= 9; digit++) {
        const yMm = r.firstRowY + digit * r.rowGap;
        bubbles.push({ col, digit: String(digit), xMm, yMm });
      }
    }
    return bubbles;
  }

  function getRollGridPx() {
    return getRollGrid().map((b) => ({
      col: b.col,
      digit: b.digit,
      x: mmToPx(b.xMm),
      y: mmToPx(b.yMm),
    }));
  }

  function getCourseCodeGrid() {
    const c = LAYOUT_MM.courseGrid;
    const bubbles = [];
    c.columns.forEach((values, col) => {
      const xMm = c.firstColX + col * c.colGap;
      values.forEach((value, rowIdx) => {
        const yMm = c.firstRowY + rowIdx * c.rowGap;
        bubbles.push({ col, row: rowIdx, value, xMm, yMm });
      });
    });
    return bubbles;
  }

  function getCourseCodeGridPx() {
    return getCourseCodeGrid().map((b) => ({
      col: b.col,
      row: b.row,
      value: b.value,
      x: mmToPx(b.xMm),
      y: mmToPx(b.yMm),
    }));
  }

  return {
    LAYOUT_MM,
    PX_PER_MM,
    mmToPx,
    safeMm,
    getCanonicalMarkerCenters,
    getCanonicalSize,
    getInterimAnchors,
    getInterimAnchorsPx,
    getTimingMarks,
    getTimingMarksPx,
    getBubbleGrid,
    getBubbleGridPx,
    getRollGrid,
    getRollGridPx,
    getCourseCodeGrid,
    getCourseCodeGridPx,
  };
});
