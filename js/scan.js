/**
 * scan.js - Handles the scanning workflow: persistent camera stream, photocopy-proof
 * 18 mm corner detection, 0/90/180/270-degree orientation detection, locally-normalized
 * bubble + roll-ID scoring, review annotations, and hardened CSV export.
 */

// ================= STATE =================
let scanCtx = { examId: null, exam: null };
let cvReady = false;
let cvLoadPromise = null;

let stream = null;
let cameraSessionId = 0; // monotonic token to prevent open/close race conditions
let camProcessing = false;
let lastStableQuad = null;
let stableFrameCount = 0;
const STABLE_FRAMES_REQUIRED = 3;
const STABLE_MOVE_PX = 8;
const PROCESS_INTERVAL_MS = 100;
let lastProcessTime = 0;

let pendingCapture = null; // { classified, roll, score, total, canvas, orientationConfident }

// ================= OPENCV LAZY LOAD =================

function ensureOpenCv() {
  if (window.cv && window.cv.Mat) {
    cvReady = true;
    return Promise.resolve();
  }
  if (cvLoadPromise) return cvLoadPromise;
  cvLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://docs.opencv.org/4.9.0/opencv.js";
    script.async = true;
    script.crossOrigin = "anonymous";
    script.onload = () => {
      if (window.cv && window.cv.Mat) {
        cvReady = true;
        resolve();
        return;
      }
      if (window.cv) {
        window.cv["onRuntimeInitialized"] = () => {
          cvReady = true;
          resolve();
        };
      } else {
        cvLoadPromise = null;
        reject(new Error("OpenCV.js loaded without exposing cv runtime."));
      }
    };
    script.onerror = () => {
      cvLoadPromise = null;
      reject(new Error("Could not load OpenCV.js — check your connection."));
    };
    document.head.appendChild(script);
  });
  return cvLoadPromise;
}

// ================= SCREEN ACTIVATION =================
document.addEventListener("screenshow", (e) => {
  const { name, param } = e.detail;
  if (name !== "scan") {
    teardownCamera();
    return;
  }
  if (param) {
    scanCtx.examId = param;
    scanCtx.exam = AppStorage.getExam(param);
    if (!scanCtx.exam) {
      toast("Exam not found");
      navigateTo("history");
      return;
    }
    showPhase("hub");
    renderHub();
  } else {
    teardownCamera();
    scanCtx = { examId: null, exam: null };
    showPhase("pick");
    renderScanPick();
  }
});

function showPhase(phase) {
  document.getElementById("scanPickPhase").style.display =
    phase === "pick" ? "block" : "none";
  document.getElementById("scanHubPhase").style.display =
    phase === "hub" ? "block" : "none";
  document.getElementById("scanAfterSavePhase").style.display =
    phase === "afterSave" ? "block" : "none";
}

// ================= EXAM PICKER =================

function renderScanPick() {
  const exams = AppStorage.getExams();
  const list = document.getElementById("scanPickList");
  const empty = document.getElementById("scanPickEmpty");
  list.innerHTML = "";
  empty.style.display = exams.length ? "none" : "block";
  exams.forEach((exam) => {
    const row = document.createElement("div");
    row.className = "card exam-row";
    row.innerHTML = `
      <div class="exam-icon">
        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="9" width="8" height="6" rx="1"/><path d="M4 8V6a2 2 0 0 1 2-2h2M4 16v2a2 2 0 0 0 2 2h2M20 8V6a2 2 0 0 0-2-2h-2M20 16v2a2 2 0 0 1-2 2h-2"/></svg>
      </div>
      <div class="exam-info">
        <div class="exam-title">${OmrCore.escapeHtmlText(exam.title)}</div>
        <div class="exam-meta">${exam.numQuestions} questions · ${exam.results.length} scanned</div>
      </div>
    `;
    row.addEventListener("click", () => navigateToWithParam("scan", exam.id));
    list.appendChild(row);
  });
}

// ================= HUB (exam summary + results + rank) =================

function renderHub() {
  const exam = scanCtx.exam;
  if (!exam) return;
  document.getElementById("hubTitle").textContent = exam.title;
  const dateStr = exam.date
    ? new Date(exam.date + "T00:00:00").toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : "—";
  document.getElementById("hubMeta").textContent =
    `${dateStr} · ${exam.numQuestions} questions · ${exam.results.length} scanned`;

  const tbody = document.querySelector("#hubResultsTable tbody");
  tbody.innerHTML = "";
  const sorted = [...exam.results].sort((a, b) => b.score - a.score);
  document.getElementById("hubResultsEmpty").style.display = sorted.length
    ? "none"
    : "block";
  document.getElementById("hubResultsWrap").style.display = sorted.length
    ? "block"
    : "none";
  sorted.forEach((r, i) => {
    const tr = document.createElement("tr");
    const editedTag = r.scoreEdited ? ' <span class="edited-tag" title="Manually adjusted">*</span>' : "";
    tr.innerHTML = `
      <td>${i + 1}</td>
      <td>${OmrCore.escapeHtmlText(r.name || "—")}</td>
      <td>${OmrCore.escapeHtmlText(r.index || "—")}</td>
      <td>${OmrCore.escapeHtmlText(r.courseCode || "—")}</td>
      <td>${r.score}/${r.total}${editedTag}</td>
      <td><button class="icon-btn sm" data-del="${OmrCore.escapeHtmlText(r.id)}" aria-label="Delete"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0-1 14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2L4 6"/></svg></button></td>
    `;
    tr.querySelector("[data-del]").addEventListener("click", () => {
      if (!confirm("Delete this result?")) return;
      AppStorage.deleteResultFromExam(exam.id, r.id);
      scanCtx.exam = AppStorage.getExam(exam.id);
      renderHub();
    });
    tbody.appendChild(tr);
  });
}

document.getElementById("hubScanBtn").addEventListener("click", openCamera);
document
  .getElementById("hubExportBtn")
  .addEventListener("click", exportExamCsv);

function exportExamCsv() {
  const exam = scanCtx.exam;
  if (!exam || !exam.results.length) {
    toast("No results to export yet");
    return;
  }
  const header = [
    "Name",
    "Student ID",
    "Course Code",
    "Score",
    "Total",
    "Edited",
    "Scanned At",
  ];
  const rows = exam.results.map((r) => [
    r.name || "",
    r.index || "",
    r.courseCode || "",
    r.score,
    r.total,
    r.scoreEdited ? "Yes" : "No",
    r.scannedAt ? new Date(r.scannedAt).toISOString() : "",
  ]);
  const csv = [header, ...rows]
    .map((row) => row.map(OmrCore.csvEscape).join(","))
    .join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${(exam.title || "exam").replace(/[^a-z0-9]+/gi, "_")}_results.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ================= CAMERA =================
const video = document.getElementById("video");
const cameraOverlay = document.getElementById("cameraOverlay");
const cameraToastEl = document.getElementById("cameraToast");
const cameraCaptureBtn = document.getElementById("cameraCaptureBtn");

function cameraStatus(msg) {
  cameraToastEl.textContent = msg;
}

function updateCornerGuides(quadrants) {
  const map = {
    guideTL: quadrants && quadrants.topLeft,
    guideTR: quadrants && quadrants.topRight,
    guideBR: quadrants && quadrants.bottomRight,
    guideBL: quadrants && quadrants.bottomLeft,
  };
  Object.entries(map).forEach(([id, locked]) => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle("locked", !!locked);
  });
}

function hasLiveCameraStream() {
  return (
    !!stream &&
    stream.getVideoTracks().some((track) => track.readyState === "live")
  );
}

async function openCamera() {
  if (!scanCtx.exam) return;
  const sessionId = ++cameraSessionId;

  document.getElementById("cameraExamName").textContent = scanCtx.exam.title;
  cameraOverlay.classList.add("open");
  cameraCaptureBtn.disabled = true;
  camProcessing = false;
  stableFrameCount = 0;
  lastStableQuad = null;
  updateCornerGuides(null);

  if (!cvReady) {
    cameraStatus("Loading detector…");
    try {
      await ensureOpenCv();
    } catch (err) {
      if (sessionId !== cameraSessionId) return;
      cameraStatus("Detector failed to load — you can still upload a photo.");
    }
  }
  if (sessionId !== cameraSessionId) return;

  if (hasLiveCameraStream()) {
    try {
      if (video.srcObject !== stream) video.srcObject = stream;
      await video.play();
      if (sessionId !== cameraSessionId) return;
      cameraStatus("Align all 4 corner squares");
      requestAnimationFrame(processLoop);
      return;
    } catch (err) {
      // Fall through and re-acquire stream
      teardownStreamOnly();
    }
  }

  try {
    const acquired = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: "environment",
        width: { ideal: 1280 },
        height: { ideal: 1280 },
      },
    });
    if (sessionId !== cameraSessionId) {
      // User closed camera while getUserMedia was pending — stop immediately!
      acquired.getTracks().forEach((t) => t.stop());
      return;
    }
    stream = acquired;
    video.srcObject = stream;
    await video.play();
    if (sessionId !== cameraSessionId) {
      teardownStreamOnly();
      return;
    }
    cameraStatus("Align all 4 corner squares");
    requestAnimationFrame(processLoop);
  } catch (err) {
    if (sessionId !== cameraSessionId) return;
    cameraStatus("Camera failed to open — you can still upload a photo.");
  }
}

/**
 * Hides camera UI and pauses frame scanning while keeping the MediaStream warm
 * so tapping "Scan next" or "Retake" resumes instantaneously.
 */
function pauseCamera() {
  cameraOverlay.classList.remove("open");
  camProcessing = false;
  stableFrameCount = 0;
  lastStableQuad = null;
  updateCornerGuides(null);
}

function teardownStreamOnly() {
  if (stream) {
    stream.getTracks().forEach((t) => t.stop());
    stream = null;
  }
  if (video && video.srcObject) {
    video.srcObject = null;
  }
}

function closeCamera() {
  teardownCamera();
  showPhase("hub");
}

function teardownCamera() {
  cameraSessionId++; // invalidates any in-flight openCamera() promises
  cameraOverlay.classList.remove("open");
  teardownStreamOnly();
  camProcessing = false;
  stableFrameCount = 0;
  lastStableQuad = null;
  updateCornerGuides(null);
}

document
  .getElementById("cameraCloseBtn")
  .addEventListener("click", closeCamera);
document
  .getElementById("cameraCaptureBtn")
  .addEventListener("click", () => captureAndProcess(searchScaleCache || 1));

const searchCanvas = document.createElement("canvas");
const SEARCH_WIDTH = 480;
let searchScaleCache = 1;

function processLoop(ts) {
  if (!cameraOverlay.classList.contains("open")) return;
  if (!camProcessing && cvReady && video.videoWidth) {
    if (!lastProcessTime || ts - lastProcessTime > PROCESS_INTERVAL_MS) {
      lastProcessTime = ts;
      runMarkerSearch();
    }
  }
  requestAnimationFrame(processLoop);
}

function runMarkerSearch() {
  const scale = SEARCH_WIDTH / video.videoWidth;
  searchScaleCache = scale;
  searchCanvas.width = SEARCH_WIDTH;
  searchCanvas.height = Math.round(video.videoHeight * scale);
  searchCanvas
    .getContext("2d")
    .drawImage(video, 0, 0, searchCanvas.width, searchCanvas.height);

  let src = null;
  let found = null;
  try {
    src = cv.imread(searchCanvas);
    found = findCornerMarkers(src);
  } catch (e) {
    return;
  } finally {
    if (src) src.delete();
  }

  updateCornerGuides(found.quadrants);

  if (found.allFound) {
    const moved = lastStableQuad
      ? maxDrift(lastStableQuad, found.points)
      : Infinity;
    stableFrameCount = moved < STABLE_MOVE_PX ? stableFrameCount + 1 : 1;
    lastStableQuad = found.points;
    cameraCaptureBtn.disabled = false;
    if (stableFrameCount >= STABLE_FRAMES_REQUIRED) {
      cameraStatus("Locked — capturing…");
      captureAndProcess(scale);
      return;
    }
    cameraStatus(
      `Hold steady… (${stableFrameCount}/${STABLE_FRAMES_REQUIRED})`,
    );
  } else {
    stableFrameCount = 0;
    lastStableQuad = null;
    cameraCaptureBtn.disabled = true;
    const foundCount = ["topLeft", "topRight", "bottomRight", "bottomLeft"].filter(
      (k) => found.quadrants[k],
    ).length;
    cameraStatus(
      foundCount === 0
        ? "Align all 4 corner squares"
        : `Move sheet fully into frame (${foundCount}/4 corners found)`,
    );
  }
}

function maxDrift(a, b) {
  let m = 0;
  for (let i = 0; i < 4; i++) {
    m = Math.max(m, Math.hypot(a[i].x - b[i].x, a[i].y - b[i].y));
  }
  return m;
}

/**
 * Extracts square corner-marker candidates from a binary threshold image,
 * keeping up to 3 candidates per quadrant and validating the best A4 quad.
 */
function detectMarkersFromBinary(thresh, w, h) {
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  const byQuad = {
    topLeft: [],
    topRight: [],
    bottomRight: [],
    bottomLeft: [],
  };

  try {
    cv.findContours(
      thresh,
      contours,
      hierarchy,
      cv.RETR_EXTERNAL,
      cv.CHAIN_APPROX_SIMPLE,
    );

    const frameArea = w * h;
    const minArea = 0.0005 * frameArea;
    const maxArea = 0.06 * frameArea;

    for (let i = 0; i < contours.size(); i++) {
      let cnt = null;
      let approx = null;
      try {
        cnt = contours.get(i);
        const area = cv.contourArea(cnt);
        if (area < minArea || area > maxArea) continue;

        const rect = cv.boundingRect(cnt);
        const rectArea = rect.width * rect.height;
        const aspect = rect.width / rect.height;
        const solidity = area / Math.max(rectArea, 1);

        if (aspect < 0.62 || aspect > 1.6 || solidity < 0.55) continue;

        const peri = cv.arcLength(cnt, true);
        approx = new cv.Mat();
        cv.approxPolyDP(cnt, approx, 0.05 * peri, true);
        if (approx.rows < 4 || approx.rows > 6) continue;

        const cx = rect.x + rect.width / 2;
        const cy = rect.y + rect.height / 2;
        const quadrant =
          cx < w / 2
            ? cy < h / 2
              ? "topLeft"
              : "bottomLeft"
            : cy < h / 2
              ? "topRight"
              : "bottomRight";

        byQuad[quadrant].push({ area, cx, cy, x: cx, y: cy, solidity });
      } finally {
        if (approx) approx.delete();
        if (cnt) cnt.delete();
      }
    }
  } finally {
    contours.delete();
    hierarchy.delete();
  }

  Object.keys(byQuad).forEach((k) => {
    byQuad[k].sort((a, b) => b.area - a.area);
    byQuad[k] = byQuad[k].slice(0, 3);
  });

  const quadrants = {
    topLeft: byQuad.topLeft.length > 0,
    topRight: byQuad.topRight.length > 0,
    bottomRight: byQuad.bottomRight.length > 0,
    bottomLeft: byQuad.bottomLeft.length > 0,
  };

  if (
    quadrants.topLeft &&
    quadrants.topRight &&
    quadrants.bottomRight &&
    quadrants.bottomLeft
  ) {
    // Try combinations of top candidates per quadrant to find a geometrically valid A4 quad
    for (const tl of byQuad.topLeft) {
      for (const tr of byQuad.topRight) {
        for (const br of byQuad.bottomRight) {
          for (const bl of byQuad.bottomLeft) {
            const quad = [tl, tr, br, bl];
            const check = OmrCore.validateMarkerQuad(quad);
            if (check.valid) {
              return {
                allFound: true,
                points: quad.map((p) => ({ x: p.cx, y: p.cy, area: p.area })),
                orientation: check.orientation,
                quadrants,
              };
            }
          }
        }
      }
    }
  }

  return {
    allFound: false,
    points: null,
    orientation: null,
    quadrants,
  };
}

/**
 * Finds the 4 corner 18 mm square markers using a 3-pass strategy:
 * 1) Adaptive Gaussian (31, C=10) for normal uneven lighting
 * 2) Gentle Adaptive Gaussian (51, C=5) for severely faded B&W photocopies
 * 3) Global Otsu fallback for crisp lighting
 */
function findCornerMarkers(src) {
  const gray = new cv.Mat();
  const blurred = new cv.Mat();
  const thresh = new cv.Mat();
  const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));

  try {
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, blurred, new cv.Size(5, 5), 0);

    // Pass 1: Standard adaptive threshold (shadows & uneven lighting)
    cv.adaptiveThreshold(
      blurred,
      thresh,
      255,
      cv.ADAPTIVE_THRESH_GAUSSIAN_C,
      cv.THRESH_BINARY_INV,
      31,
      10,
    );
    cv.morphologyEx(thresh, thresh, cv.MORPH_CLOSE, kernel);
    const adaptiveRes = detectMarkersFromBinary(thresh, src.cols, src.rows);
    if (adaptiveRes.allFound) return adaptiveRes;

    // Pass 2: Gentle adaptive threshold (badly faded low-contrast photocopies)
    cv.adaptiveThreshold(
      blurred,
      thresh,
      255,
      cv.ADAPTIVE_THRESH_GAUSSIAN_C,
      cv.THRESH_BINARY_INV,
      51,
      5,
    );
    cv.morphologyEx(thresh, thresh, cv.MORPH_CLOSE, kernel);
    const fadedRes = detectMarkersFromBinary(thresh, src.cols, src.rows);
    if (fadedRes.allFound) return fadedRes;

    // Pass 3: Global Otsu fallback
    cv.threshold(
      blurred,
      thresh,
      0,
      255,
      cv.THRESH_BINARY_INV + cv.THRESH_OTSU,
    );
    const otsuRes = detectMarkersFromBinary(thresh, src.cols, src.rows);
    if (otsuRes.allFound) return otsuRes;

    // Return whichever pass found the most corners for live viewfinder guidance
    const countFound = (q) => Object.values(q).filter(Boolean).length;
    return [adaptiveRes, fadedRes, otsuRes].sort(
      (a, b) => countFound(b.quadrants) - countFound(a.quadrants),
    )[0];
  } finally {
    gray.delete();
    blurred.delete();
    thresh.delete();
    kernel.delete();
  }
}

function captureAndProcess(searchScale) {
  if (camProcessing || !lastStableQuad) return;
  camProcessing = true;
  const fullCanvas = document.createElement("canvas");
  fullCanvas.width = video.videoWidth;
  fullCanvas.height = video.videoHeight;
  fullCanvas.getContext("2d").drawImage(video, 0, 0);
  const scaleUp = 1 / searchScale;
  const fullResQuad = lastStableQuad.map((p) => ({
    x: p.x * scaleUp,
    y: p.y * scaleUp,
    area: p.area ? p.area * scaleUp * scaleUp : undefined,
  }));
  runFullPipeline(fullCanvas, fullResQuad);
}

// ---- Upload-photo fallback ----
document
  .getElementById("cameraUploadBtn")
  .addEventListener("click", () =>
    document.getElementById("cameraFileInput").click(),
  );
document
  .getElementById("cameraFileInput")
  .addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    cameraStatus("Loading detector…");
    try {
      await ensureOpenCv();
    } catch (err) {
      toast(err.message);
      return;
    }

    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      toast("Sorry, could not decode that image.");
    };
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);

      // Downscale very large photos (>1600px) to keep OpenCV WASM fast & safe on phones
      const MAX_DIM = 1600;
      const scale = Math.min(1, MAX_DIM / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);

      let src = null;
      let found = null;
      try {
        src = cv.imread(canvas);
        found = findCornerMarkers(src);
      } catch (err) {
        toast("Sorry, could not read that image.");
        return;
      } finally {
        if (src) src.delete();
      }

      if (!found || !found.allFound) {
        toast(
          "Could not find all 4 corner markers — try a clearer, flatter photo.",
        );
        return;
      }
      camProcessing = false;
      runFullPipeline(canvas, found.points);
    };
    img.src = objectUrl;
  });

// ================= WARP + ORIENT + CALIBRATE + SCORE + ANNOTATE =================

function meanRect(grayMat, x0, y0, w, h) {
  const rx = Math.max(0, Math.min(grayMat.cols - 1, Math.round(x0)));
  const ry = Math.max(0, Math.min(grayMat.rows - 1, Math.round(y0)));
  const rw = Math.max(1, Math.min(grayMat.cols - rx, Math.round(w)));
  const rh = Math.max(1, Math.min(grayMat.rows - ry, Math.round(h)));
  const roi = grayMat.roi(new cv.Rect(rx, ry, rw, rh));
  try {
    return cv.mean(roi)[0];
  } finally {
    roi.delete();
  }
}

/**
 * Samples each of the 4 corner markers in an aspect-correct (undistorted) warped image
 * to measure center intensity, black ring intensity, and nearby blank paper intensity.
 */
function sampleCornerMarkerStats(grayMat, markerCenters, markerSizePx) {
  const half = markerSizePx / 2;
  const centerR = Math.max(2, Math.round(markerSizePx * 0.14));
  const ringOffset = Math.round(markerSizePx * 0.34);
  const ringR = Math.max(2, Math.round(markerSizePx * 0.08));
  const paperShift = Math.round(half + markerSizePx * 0.35);

  const cxMid = grayMat.cols / 2;
  const cyMid = grayMat.rows / 2;

  return markerCenters.map((pt) => {
    const centerMean = meanRect(
      grayMat,
      pt.x - centerR,
      pt.y - centerR,
      centerR * 2,
      centerR * 2,
    );

    const ringSamples = [
      meanRect(grayMat, pt.x - ringR, pt.y - ringOffset - ringR, ringR * 2, ringR * 2),
      meanRect(grayMat, pt.x - ringR, pt.y + ringOffset - ringR, ringR * 2, ringR * 2),
      meanRect(grayMat, pt.x - ringOffset - ringR, pt.y - ringR, ringR * 2, ringR * 2),
      meanRect(grayMat, pt.x + ringOffset - ringR, pt.y - ringR, ringR * 2, ringR * 2),
    ];
    const ringMean =
      ringSamples.reduce((acc, v) => acc + v, 0) / ringSamples.length;

    // Sample nearby paper inward toward the sheet center
    const dirX = pt.x < cxMid ? 1 : -1;
    const dirY = pt.y < cyMid ? 1 : -1;
    const paperMean = meanRect(
      grayMat,
      pt.x + dirX * paperShift - ringR * 2,
      pt.y + dirY * paperShift - ringR * 2,
      ringR * 4,
      ringR * 4,
    );

    return { centerMean, ringMean, paperMean };
  });
}

function warpMatWithQuad(src, quad, dstPoints, width, height) {
  const srcTri = cv.matFromArray(
    4,
    1,
    cv.CV_32FC2,
    quad.flatMap((p) => [p.x, p.y]),
  );
  const dstTri = cv.matFromArray(
    4,
    1,
    cv.CV_32FC2,
    dstPoints.flatMap((p) => [p.x, p.y]),
  );
  const M = cv.getPerspectiveTransform(srcTri, dstTri);
  const warped = new cv.Mat();
  try {
    cv.warpPerspective(src, warped, M, new cv.Size(width, height));
    return warped;
  } finally {
    srcTri.delete();
    dstTri.delete();
    M.delete();
  }
}

/**
 * Computes a robust local paper brightness estimate around a region using the
 * 75th percentile of border paper samples so stray pen marks do not darken the baseline.
 */
function sampleLocalPaper(grayMat, x0, y0, x1, y1) {
  const samples = [];
  const pad = 6;
  const xs = [x0, (x0 + x1) / 2, x1];
  const ys = [y0 - pad, y1 + pad];
  for (const sy of ys) {
    for (const sx of xs) {
      samples.push(meanRect(grayMat, sx - 4, sy - 2, 8, 4));
    }
  }
  samples.sort((a, b) => a - b);
  return samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.75))];
}

/**
 * Locates the exact dark centroid of an interim anchor or timing bar inside a
 * tight local search window using zero extra OpenCV Mat allocations.
 */
function findLocalDarkCentroid(
  grayMat,
  expectedX,
  expectedY,
  boxW,
  boxH,
  searchPad,
  sheetInk,
) {
  const x0 = Math.max(0, Math.round(expectedX - boxW / 2 - searchPad));
  const y0 = Math.max(0, Math.round(expectedY - boxH / 2 - searchPad));
  const x1 = Math.min(grayMat.cols - 1, Math.round(expectedX + boxW / 2 + searchPad));
  const y1 = Math.min(grayMat.rows - 1, Math.round(expectedY + boxH / 2 + searchPad));

  // Estimate local paper from outer 2px perimeter of search window
  const borderSamples = [];
  for (let x = x0; x <= x1; x += 2) {
    borderSamples.push(grayMat.ucharPtr(y0, x)[0]);
    borderSamples.push(grayMat.ucharPtr(y1, x)[0]);
  }
  for (let y = y0; y <= y1; y += 2) {
    borderSamples.push(grayMat.ucharPtr(y, x0)[0]);
    borderSamples.push(grayMat.ucharPtr(y, x1)[0]);
  }
  borderSamples.sort((a, b) => a - b);
  const localPaper =
    borderSamples[Math.min(borderSamples.length - 1, Math.floor(borderSamples.length * 0.75))] || 220;

  const range = Math.max(localPaper - sheetInk, 24);
  const darkCutoff = localPaper - 0.38 * range;

  let wSum = 0;
  let xSum = 0;
  let ySum = 0;
  let count = 0;

  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const val = grayMat.ucharPtr(y, x)[0];
      if (val < darkCutoff) {
        const weight = localPaper - val;
        wSum += weight;
        xSum += x * weight;
        ySum += y * weight;
        count++;
      }
    }
  }

  const expectedArea = boxW * boxH;
  const detected =
    count >= expectedArea * 0.28 && count <= expectedArea * 2.4 && wSum > 0;

  if (!detected) {
    return {
      detected: false,
      x: expectedX,
      y: expectedY,
      cx: expectedX,
      cy: expectedY,
      dx: 0,
      dy: 0,
    };
  }

  const cx = xSum / wSum;
  const cy = ySum / wSum;
  return {
    detected: true,
    x: expectedX,
    y: expectedY,
    cx,
    cy,
    dx: cx - expectedX,
    dy: cy - expectedY,
  };
}

/**
 * Verifies all 5 interim calibration anchors and 50 per-row timing bars on the
 * warped sheet to compute sub-mm local drift correction and alignment confidence.
 */
function detectInterimFiducials(grayMat, sheetInk) {
  const anchorSizePx = LayoutUtils.mmToPx(LayoutUtils.LAYOUT_MM.interimAnchor.size);
  const anchors = LayoutUtils.getInterimAnchorsPx().map((a) => ({
    id: a.id,
    ...findLocalDarkCentroid(
      grayMat,
      a.x,
      a.y,
      anchorSizePx,
      anchorSizePx,
      12,
      sheetInk,
    ),
  }));

  const tmW = LayoutUtils.mmToPx(LayoutUtils.LAYOUT_MM.timingMark.width);
  const tmH = LayoutUtils.mmToPx(LayoutUtils.LAYOUT_MM.timingMark.height);
  const timingByRow = {};

  LayoutUtils.getTimingMarksPx().forEach((tm) => {
    const res = findLocalDarkCentroid(grayMat, tm.x, tm.y, tmW, tmH, 9, sheetInk);
    if (!timingByRow[tm.row]) {
      timingByRow[tm.row] = {
        row: tm.row,
        leftDetected: false,
        rightDetected: false,
        xLeft: tm.x,
        xRight: tm.x,
        dyLeft: 0,
        dyRight: 0,
        leftPt: null,
        rightPt: null,
      };
    }
    if (tm.side === "left") {
      timingByRow[tm.row].leftDetected = res.detected;
      timingByRow[tm.row].xLeft = tm.x;
      timingByRow[tm.row].dyLeft = res.dy;
      timingByRow[tm.row].leftPt = res;
    } else {
      timingByRow[tm.row].rightDetected = res.detected;
      timingByRow[tm.row].xRight = tm.x;
      timingByRow[tm.row].dyRight = res.dy;
      timingByRow[tm.row].rightPt = res;
    }
  });

  const timingRows = Object.values(timingByRow);
  const alignment = OmrCore.computeAlignmentConfidence(anchors, timingRows);
  return { anchors, timingByRow, timingRows, alignment };
}

function runFullPipeline(sourceCanvas, quad) {
  const canonical = LayoutUtils.getCanonicalSize();
  const dstPortrait = LayoutUtils.getCanonicalMarkerCenters();
  const markerSizePx = LayoutUtils.mmToPx(LayoutUtils.LAYOUT_MM.marker.size);
  const markerInsetPx = LayoutUtils.mmToPx(LayoutUtils.LAYOUT_MM.marker.inset);

  let src = null;
  let probeWarped = null;
  let probeGray = null;
  let warped = null;
  let gray = null;
  let illumBg = null;
  let normGray = null;

  try {
    src = cv.imread(sourceCanvas);

    // Step 1: Aspect-preserving orientation probe (never squashes 90°/270° shots!)
    const quadCheck = OmrCore.validateMarkerQuad(quad);
    const isLandscape = quadCheck.valid && quadCheck.orientation === "landscape";
    const probeW = isLandscape ? canonical.height : canonical.width;
    const probeH = isLandscape ? canonical.width : canonical.height;
    const halfM = markerInsetPx + markerSizePx / 2;
    const probeDst = [
      { x: halfM, y: halfM },
      { x: probeW - halfM, y: halfM },
      { x: probeW - halfM, y: probeH - halfM },
      { x: halfM, y: probeH - halfM },
    ];

    probeWarped = warpMatWithQuad(src, quad, probeDst, probeW, probeH);
    probeGray = new cv.Mat();
    cv.cvtColor(probeWarped, probeGray, cv.COLOR_RGBA2GRAY);

    const markerStats = sampleCornerMarkerStats(
      probeGray,
      probeDst,
      markerSizePx,
    );
    const orientation = OmrCore.detectOrientationFromMarkerStats(markerStats);

    // Rotate quad so index 0 is the hollow Top-Left orientation marker
    const orientedQuad = orientation.confident
      ? OmrCore.rotateQuadToTopLeft(quad, orientation.tlIndex)
      : quad;

    // Step 2: Warp cleanly into canonical upright portrait A4
    warped = warpMatWithQuad(
      src,
      orientedQuad,
      dstPortrait,
      canonical.width,
      canonical.height,
    );
    gray = new cv.Mat();
    cv.cvtColor(warped, gray, cv.COLOR_RGBA2GRAY);

    // Step 2b: Flatten uneven phone shadows & room lighting via background division
    illumBg = new cv.Mat();
    normGray = new cv.Mat();
    cv.GaussianBlur(gray, illumBg, new cv.Size(0, 0), 28);
    cv.divide(gray, illumBg, normGray, 255);

    // Step 3: Calibrate sheet ink darkness from the 3 solid corner markers on normalized image
    const finalMarkerStats = sampleCornerMarkerStats(
      normGray,
      dstPortrait,
      markerSizePx,
    );
    const solidRings = finalMarkerStats
      .slice(1)
      .map((s) => s.ringMean)
      .sort((a, b) => a - b);
    const sheetInk = solidRings[1]; // median of TR, BR, BL solid markers

    // Step 3b: Verify 5 interim calibration anchors & 40 per-row timing bars
    const fiducials = detectInterimFiducials(normGray, sheetInk);

    // Step 4: Score questions, 5-digit Student ID & 3-char Course Code using circular interior masks
    const settings = AppStorage.getSettings();
    const perQuestion = scoreBubbles(
      normGray,
      settings,
      scanCtx.exam.numQuestions,
      sheetInk,
      fiducials,
    );
    const roll = scoreRollNumber(normGray, settings, sheetInk, fiducials);
    const courseCode = scoreCourseCode(normGray, settings, sheetInk, fiducials);
    const { classified, score, total } = classifyAll(
      perQuestion,
      scanCtx.exam.answerKey,
    );

    const outCanvas = document.createElement("canvas");
    cv.imshow(outCanvas, warped);
    drawAnnotations(outCanvas, classified, roll, courseCode, fiducials);

    pendingCapture = {
      classified,
      roll,
      courseCode,
      score,
      total,
      canvas: outCanvas,
      orientationConfident: orientation.confident,
      alignment: fiducials.alignment,
    };

    pauseCamera();
    showReview();
  } catch (err) {
    console.error("OMR pipeline error:", err);
    toast("Scan failed — please retake a clearer photo.");
  } finally {
    if (src) src.delete();
    if (probeWarped) probeWarped.delete();
    if (probeGray) probeGray.delete();
    if (warped) warped.delete();
    if (gray) gray.delete();
    if (illumBg) illumBg.delete();
    if (normGray) normGray.delete();
    camProcessing = false;
  }
}

function scoreBubbles(grayMat, settings, numQuestions, sheetInk, fiducials) {
  const bubbles = LayoutUtils.getBubbleGridPx().filter(
    (b) => b.question <= numQuestions,
  );
  const rowsPerCol = Math.ceil(
    LayoutUtils.LAYOUT_MM.grid.numQuestions / LayoutUtils.LAYOUT_MM.grid.columns,
  );
  const radius = Math.max(
    3,
    Math.round(
      LayoutUtils.mmToPx(LayoutUtils.LAYOUT_MM.grid.bubbleDiameter) * 0.34,
    ),
  );
  const byQuestion = {};
  bubbles.forEach((b) => {
    const rowInCol = (b.question - 1) % rowsPerCol;
    const rowTiming =
      fiducials && fiducials.timingByRow ? fiducials.timingByRow[rowInCol] : null;
    const drift = fiducials
      ? OmrCore.interpolateLocalDrift(b.x, b.y, fiducials.anchors, rowTiming)
      : { dx: 0, dy: 0 };
    const sx = Math.round(b.x + drift.dx);
    const sy = Math.round(b.y + drift.dy);
    if (!byQuestion[b.question]) byQuestion[b.question] = [];
    byQuestion[b.question].push({
      option: b.option,
      x: sx,
      y: sy,
      pixels: sampleBubblePixels(grayMat, sx, sy, radius),
    });
  });

  const result = {};
  Object.entries(byQuestion).forEach(([q, opts]) => {
    const xs = opts.map((o) => o.x);
    const ys = opts.map((o) => o.y);
    const localPaper = sampleLocalPaper(
      grayMat,
      Math.min(...xs),
      Math.min(...ys) - radius,
      Math.max(...xs),
      Math.max(...ys) + radius,
    );
    result[q] = OmrCore.scoreQuestionRow(
      opts,
      { localPaper, sheetInk },
      settings,
    );
  });
  return result;
}

function scoreRollNumber(grayMat, settings, sheetInk, fiducials) {
  const rollBubbles = LayoutUtils.getRollGridPx();
  const radius = Math.max(
    2,
    Math.round(
      LayoutUtils.mmToPx(LayoutUtils.LAYOUT_MM.rollGrid.bubbleDiameter) * 0.34,
    ),
  );
  const numCols = LayoutUtils.LAYOUT_MM.rollGrid.digits;
  const cols = Array.from({ length: numCols }, () => []);

  rollBubbles.forEach((b) => {
    const drift = fiducials
      ? OmrCore.interpolateLocalDrift(b.x, b.y, fiducials.anchors, null)
      : { dx: 0, dy: 0 };
    const sx = Math.round(b.x + drift.dx);
    const sy = Math.round(b.y + drift.dy);
    cols[b.col].push({
      digit: b.digit,
      x: sx,
      y: sy,
      pixels: sampleBubblePixels(grayMat, sx, sy, radius),
    });
  });

  // Estimate local paper brightness from the roll grid perimeter
  const allXs = rollBubbles.map((b) => b.x);
  const allYs = rollBubbles.map((b) => b.y);
  const localPaper = sampleLocalPaper(
    grayMat,
    Math.min(...allXs),
    Math.min(...allYs) - radius,
    Math.max(...allXs),
    Math.max(...allYs) + radius,
  );

  return OmrCore.scoreRollColumns(cols, { localPaper, sheetInk }, settings);
}

function scoreCourseCode(grayMat, settings, sheetInk, fiducials) {
  const courseBubbles = LayoutUtils.getCourseCodeGridPx();
  const radius = Math.max(
    2,
    Math.round(
      LayoutUtils.mmToPx(LayoutUtils.LAYOUT_MM.courseGrid.bubbleDiameter) * 0.34,
    ),
  );
  const numCols = LayoutUtils.LAYOUT_MM.courseGrid.columns.length;
  const cols = Array.from({ length: numCols }, () => []);

  courseBubbles.forEach((b) => {
    const drift = fiducials
      ? OmrCore.interpolateLocalDrift(b.x, b.y, fiducials.anchors, null)
      : { dx: 0, dy: 0 };
    const sx = Math.round(b.x + drift.dx);
    const sy = Math.round(b.y + drift.dy);
    cols[b.col].push({
      value: b.value,
      x: sx,
      y: sy,
      pixels: sampleBubblePixels(grayMat, sx, sy, radius),
    });
  });

  const allXs = courseBubbles.map((b) => b.x);
  const allYs = courseBubbles.map((b) => b.y);
  const localPaper = sampleLocalPaper(
    grayMat,
    Math.min(...allXs),
    Math.min(...allYs) - radius,
    Math.max(...allXs),
    Math.max(...allYs) + radius,
  );

  return OmrCore.scoreCourseCodeColumns(cols, { localPaper, sheetInk }, settings);
}

/**
 * Samples pixel intensities strictly inside the circular interior disk (r <= radius)
 * so bloated photocopier bubble borders never contaminate the fill measurement.
 */
function sampleBubblePixels(grayMat, cx, cy, radius) {
  const r2 = radius * radius;
  const x0 = Math.max(0, Math.floor(cx - radius));
  const y0 = Math.max(0, Math.floor(cy - radius));
  const x1 = Math.min(grayMat.cols - 1, Math.ceil(cx + radius));
  const y1 = Math.min(grayMat.rows - 1, Math.ceil(cy + radius));
  const pixels = [];
  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    const dy2 = dy * dy;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      if (dx * dx + dy2 <= r2) {
        pixels.push(grayMat.ucharPtr(y, x)[0]);
      }
    }
  }
  return pixels;
}

function sampleDarkness(grayMat, cx, cy, radius) {
  return meanRect(grayMat, cx - radius, cy - radius, radius * 2, radius * 2);
}

function classifyAll(perQuestion, answerKey) {
  const classified = {};
  let score = 0;
  let total = 0;
  Object.entries(perQuestion).forEach(([q, r]) => {
    const correctOption = answerKey[q];
    let category = null;
    if (correctOption) {
      total++;
      if (r.status === "blank") category = "unanswered";
      else if (r.status === "doubt") category = "doubt";
      else category = r.option === correctOption ? "correct" : "incorrect";
      if (category === "correct") score++;
    }
    classified[q] = { ...r, category, correctOption };
  });
  return { classified, score, total };
}

function drawAnnotations(canvas, classified, roll, courseCode, fiducials) {
  const ctx = canvas.getContext("2d");
  const style = getComputedStyle(document.documentElement);
  const colors = {
    correct: style.getPropertyValue("--sem-correct").trim() || "#2fae60",
    incorrect: style.getPropertyValue("--sem-incorrect").trim() || "#e5484d",
    unanswered: style.getPropertyValue("--sem-unanswered").trim() || "#d7a216",
    doubt: style.getPropertyValue("--sem-doubt").trim() || "#da0000",
  };
  const bubbleR =
    LayoutUtils.mmToPx(LayoutUtils.LAYOUT_MM.grid.bubbleDiameter) / 2;
  const pad = bubbleR * 0.55;
  ctx.lineWidth = 2.4;
  ctx.lineJoin = "round";

  Object.values(classified).forEach((r) => {
    if (!r.category) return;
    if (r.category === "unanswered" || r.category === "doubt") {
      const xs = r.bubbles.map((b) => b.x);
      const ys = r.bubbles.map((b) => b.y);
      const x0 = Math.min(...xs) - bubbleR - pad;
      const x1 = Math.max(...xs) + bubbleR + pad;
      const y0 = Math.min(...ys) - bubbleR - pad;
      const y1 = Math.max(...ys) + bubbleR + pad;
      strokeRoundedRect(ctx, x0, y0, x1 - x0, y1 - y0, 6, colors[r.category]);
    } else if (r.category === "correct") {
      const b = r.bubbles.find((o) => o.option === r.option);
      if (b) {
        strokeRoundedRect(
          ctx,
          b.x - bubbleR - pad,
          b.y - bubbleR - pad,
          (bubbleR + pad) * 2,
          (bubbleR + pad) * 2,
          bubbleR,
          colors.correct,
        );
      }
    } else if (r.category === "incorrect") {
      const marked = r.bubbles.find((o) => o.option === r.option);
      const correct = r.bubbles.find((o) => o.option === r.correctOption);
      if (marked) {
        strokeRoundedRect(
          ctx,
          marked.x - bubbleR - pad,
          marked.y - bubbleR - pad,
          (bubbleR + pad) * 2,
          (bubbleR + pad) * 2,
          bubbleR,
          colors.incorrect,
        );
      }
      if (correct) {
        strokeRoundedRect(
          ctx,
          correct.x - bubbleR - pad,
          correct.y - bubbleR - pad,
          (bubbleR + pad) * 2,
          (bubbleR + pad) * 2,
          bubbleR,
          colors.correct,
          0.55,
        );
      }
    }
  });

  // Highlight detected Roll Number bubbles
  if (roll && !roll.isEmpty) {
    const rollR =
      LayoutUtils.mmToPx(LayoutUtils.LAYOUT_MM.rollGrid.bubbleDiameter) / 2;
    const rollPad = rollR * 0.45;
    roll.digits.forEach((colRes) => {
      if (colRes.status === "answered") {
        const b = colRes.bubbles.find((o) => o.option === colRes.digit);
        if (b) {
          strokeRoundedRect(
            ctx,
            b.x - rollR - rollPad,
            b.y - rollR - rollPad,
            (rollR + rollPad) * 2,
            (rollR + rollPad) * 2,
            rollR,
            colors.correct,
          );
        }
      } else if (colRes.status === "doubt") {
        const xs = colRes.bubbles.map((b) => b.x);
        const ys = colRes.bubbles.map((b) => b.y);
        strokeRoundedRect(
          ctx,
          Math.min(...xs) - rollR - rollPad,
          Math.min(...ys) - rollR - rollPad,
          Math.max(...xs) - Math.min(...xs) + (rollR + rollPad) * 2,
          Math.max(...ys) - Math.min(...ys) + (rollR + rollPad) * 2,
          4,
          colors.doubt,
        );
      }
    });
  }

  // Highlight detected Course Code bubbles
  if (courseCode && !courseCode.isEmpty) {
    const cR =
      LayoutUtils.mmToPx(LayoutUtils.LAYOUT_MM.courseGrid.bubbleDiameter) / 2;
    const cPad = cR * 0.45;
    courseCode.chars.forEach((colRes) => {
      if (colRes.status === "answered") {
        const b = colRes.bubbles.find((o) => o.option === colRes.char);
        if (b) {
          strokeRoundedRect(
            ctx,
            b.x - cR - cPad,
            b.y - cR - cPad,
            (cR + cPad) * 2,
            (cR + cPad) * 2,
            cR,
            colors.correct,
          );
        }
      } else if (colRes.status === "doubt") {
        const xs = colRes.bubbles.map((b) => b.x);
        const ys = colRes.bubbles.map((b) => b.y);
        strokeRoundedRect(
          ctx,
          Math.min(...xs) - cR - cPad,
          Math.min(...ys) - cR - cPad,
          Math.max(...xs) - Math.min(...xs) + (cR + cPad) * 2,
          Math.max(...ys) - Math.min(...ys) + (cR + cPad) * 2,
          4,
          colors.doubt,
        );
      }
    });
  }

  // Draw verification reticles on the 5 interim anchors so teachers see exact alignment lock
  if (fiducials && Array.isArray(fiducials.anchors)) {
    const half = LayoutUtils.mmToPx(LayoutUtils.LAYOUT_MM.interimAnchor.size) / 2 + 4;
    fiducials.anchors.forEach((a) => {
      const col = a.detected ? colors.correct : colors.doubt;
      strokeRoundedRect(
        ctx,
        a.cx - half,
        a.cy - half,
        half * 2,
        half * 2,
        4,
        col,
        0.85,
      );
    });
  }
}

/**
 * Draws a rounded rectangle with full iOS Safari < 16 fallback when ctx.roundRect is absent.
 */
function strokeRoundedRect(ctx, x, y, w, h, r, color, alpha = 1) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, w, h, radius);
  } else {
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
  }
  ctx.stroke();
  ctx.globalAlpha = 1;
}

// ================= REVIEW SCREEN =================
const reviewOverlay = document.getElementById("reviewOverlay");
const reviewCanvas = document.getElementById("reviewCanvas");

function showReview() {
  const ctx = reviewCanvas.getContext("2d");
  reviewCanvas.width = pendingCapture.canvas.width;
  reviewCanvas.height = pendingCapture.canvas.height;
  ctx.drawImage(pendingCapture.canvas, 0, 0);

  const counts = { correct: 0, incorrect: 0, unanswered: 0, doubt: 0 };
  Object.values(pendingCapture.classified).forEach((r) => {
    if (r.category) counts[r.category]++;
  });

  const rollTag =
    pendingCapture.roll && pendingCapture.roll.value
      ? ` · ID ${pendingCapture.roll.value}`
      : "";
  const courseTag =
    pendingCapture.courseCode && pendingCapture.courseCode.value
      ? ` · ${pendingCapture.courseCode.value}`
      : "";
  const alignTag = pendingCapture.alignment
    ? ` · Lock ${pendingCapture.alignment.percent}% (${pendingCapture.alignment.lockedAnchors}/${pendingCapture.alignment.totalAnchors})`
    : "";
  document.getElementById("reviewStats").textContent =
    `${pendingCapture.score}/${pendingCapture.total} · ${counts.unanswered} blank · ${counts.doubt} check${rollTag}${courseTag}${alignTag}`;

  if (pendingCapture.alignment && !pendingCapture.alignment.reliable) {
    toast(
      `Low alignment lock (${pendingCapture.alignment.percent}%) — retake a flatter photo`,
      4000,
    );
  } else if (!pendingCapture.orientationConfident) {
    toast("Orientation marker faint — verify sheet is right-side up", 3200);
  }

  reviewOverlay.classList.add("open");
}

document.getElementById("reviewRetakeBtn").addEventListener("click", () => {
  reviewOverlay.classList.remove("open");
  pendingCapture = null;
  openCamera();
});

document.getElementById("reviewConfirmBtn").addEventListener("click", () => {
  document.getElementById("confirmName").value = "";
  const roll = pendingCapture.roll;
  const indexInput = document.getElementById("confirmIndex");
  const rollHint = document.getElementById("confirmRollHint");

  if (roll && !roll.isEmpty) {
    indexInput.value = roll.value;
    if (rollHint) {
      rollHint.textContent = roll.hasDoubt
        ? "Student ID partially unclear — please double-check."
        : "5-digit Student ID auto-read from sheet.";
      rollHint.className = roll.hasDoubt
        ? "field-hint hint-warn"
        : "field-hint hint-ok";
    }
  } else {
    indexInput.value = "";
    if (rollHint) {
      rollHint.textContent = "No Student ID bubbles filled — enter manually if needed.";
      rollHint.className = "field-hint";
    }
  }

  const course = pendingCapture.courseCode;
  const courseInput = document.getElementById("confirmCourseCode");
  const courseHint = document.getElementById("confirmCourseHint");
  if (courseInput) {
    if (course && !course.isEmpty) {
      courseInput.value = course.value;
      if (courseHint) {
        courseHint.textContent = course.hasDoubt
          ? "Course code partially unclear — please double-check."
          : "Course code auto-read from sheet.";
        courseHint.className = course.hasDoubt
          ? "field-hint hint-warn"
          : "field-hint hint-ok";
      }
    } else {
      courseInput.value = "";
      if (courseHint) {
        courseHint.textContent = "Format: A/B/C + 2 digits (e.g. A12).";
        courseHint.className = "field-hint";
      }
    }
  }

  document.getElementById("confirmScore").value = pendingCapture.score;
  document.getElementById("confirmScore").max = pendingCapture.total;
  openSheet("confirmOverlay", "confirmSheet");
});

document
  .getElementById("reviewHelpBtn")
  .addEventListener("click", () => openSheet("legendOverlay", "legendSheet"));

// ---- Zoom ----
const zoomOverlay = document.getElementById("zoomOverlay");
const zoomImage = document.getElementById("zoomImage");
let zoomScale = 1,
  zoomX = 0,
  zoomY = 0;

document.getElementById("reviewCanvasWrap").addEventListener("click", () => {
  zoomImage.src = reviewCanvas.toDataURL("image/png");
  zoomScale = 1;
  zoomX = 0;
  zoomY = 0;
  applyZoomTransform();
  zoomOverlay.classList.add("open");
});
document
  .getElementById("zoomCloseBtn")
  .addEventListener("click", () => zoomOverlay.classList.remove("open"));

function applyZoomTransform() {
  zoomImage.style.transform = `translate(${zoomX}px, ${zoomY}px) scale(${zoomScale})`;
}
let lastTap = 0;
document.getElementById("zoomViewport").addEventListener("click", () => {
  const now = Date.now();
  if (now - lastTap < 300) {
    if (zoomScale === 1) {
      zoomScale = 2.5;
    } else {
      zoomScale = 1;
      zoomX = 0;
      zoomY = 0;
    }
    applyZoomTransform();
  }
  lastTap = now;
});
let dragging = false,
  dragStartX = 0,
  dragStartY = 0,
  dragOrigX = 0,
  dragOrigY = 0;
const zoomViewportEl = document.getElementById("zoomViewport");
zoomViewportEl.addEventListener("pointerdown", (e) => {
  if (zoomScale === 1) return;
  dragging = true;
  dragStartX = e.clientX;
  dragStartY = e.clientY;
  dragOrigX = zoomX;
  dragOrigY = zoomY;
});
window.addEventListener("pointermove", (e) => {
  if (!dragging) return;
  zoomX = dragOrigX + (e.clientX - dragStartX);
  zoomY = dragOrigY + (e.clientY - dragStartY);
  applyZoomTransform();
});
window.addEventListener("pointerup", () => {
  dragging = false;
});

// ---- Generic bottom-sheet open/close helpers ----
function openSheet(overlayId, sheetId) {
  ["confirmOverlay", "legendOverlay"].forEach((oid) => {
    if (oid !== overlayId)
      document.getElementById(oid).classList.remove("open");
  });
  ["confirmSheet", "legendSheet"].forEach((sid) => {
    if (sid !== sheetId) document.getElementById(sid).classList.remove("open");
  });
  document.getElementById(overlayId).classList.add("open");
  document.getElementById(sheetId).classList.add("open");
}

function closeSheet(overlayId, sheetId) {
  document.getElementById(overlayId).classList.remove("open");
  document.getElementById(sheetId).classList.remove("open");
}
document
  .getElementById("confirmOverlay")
  .addEventListener("click", () =>
    closeSheet("confirmOverlay", "confirmSheet"),
  );
document
  .getElementById("confirmCancelBtn")
  .addEventListener("click", () =>
    closeSheet("confirmOverlay", "confirmSheet"),
  );
document
  .getElementById("legendOverlay")
  .addEventListener("click", () => closeSheet("legendOverlay", "legendSheet"));

setupSheetSwipeGesture("confirmSheet", "confirmOverlay", () =>
  closeSheet("confirmOverlay", "confirmSheet"),
);
setupSheetSwipeGesture("legendSheet", "legendOverlay", () =>
  closeSheet("legendOverlay", "legendSheet"),
);

// ================= CONFIRM & SAVE =================
document.getElementById("confirmSaveBtn").addEventListener("click", () => {
  if (!pendingCapture) return;
  const name = document.getElementById("confirmName").value.trim();
  const index = document.getElementById("confirmIndex").value.trim();
  const courseCodeInput = document.getElementById("confirmCourseCode");
  const courseCode = courseCodeInput ? courseCodeInput.value.trim().toUpperCase() : "";
  if (!name && !index) {
    toast("Enter a student name or 5-digit student ID");
    return;
  }
  const total = pendingCapture.total;
  const rawScore = parseInt(document.getElementById("confirmScore").value, 10);
  const score = Math.max(
    0,
    Math.min(total, Number.isFinite(rawScore) ? rawScore : 0),
  );
  const scoreEdited = score !== pendingCapture.score;

  const saved = AppStorage.addResultToExam(scanCtx.examId, {
    name,
    index,
    courseCode,
    score,
    total,
    autoScore: pendingCapture.score,
    scoreEdited,
  });
  if (!saved) {
    toast("Could not save result — storage may be full or corrupted.");
    return;
  }
  scanCtx.exam = AppStorage.getExam(scanCtx.examId);
  closeSheet("confirmOverlay", "confirmSheet");
  reviewOverlay.classList.remove("open");
  pendingCapture = null;

  document.getElementById("afterSaveSub").textContent =
    `Saved — score ${score}/${total}${index ? " · ID " + index : ""}${courseCode ? " · " + courseCode : ""}`;
  showPhase("afterSave");
});

document.getElementById("afterSaveNext").addEventListener("click", () => {
  showPhase("hub");
  openCamera();
});
document.getElementById("afterSaveEnd").addEventListener("click", () => {
  teardownCamera();
  renderHub();
  showPhase("hub");
});
