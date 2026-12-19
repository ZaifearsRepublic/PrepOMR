/**
 * exam.js - Handles the New Exam wizard, History list, Settings & JSON backup/restore,
 * and A4 printable OMR sheet preview (18 mm orientation markers + 6-digit Roll ID grid).
 */

// ================= NEW EXAM WIZARD =================
let wizard = { step: 1, title: "", date: "", numQuestions: 40, answerKey: {} };

function resetWizard() {
  const today = new Date().toISOString().slice(0, 10);
  wizard = { step: 1, title: "", date: today, numQuestions: 40, answerKey: {} };
  const titleEl = document.getElementById("examTitle");
  if (titleEl) titleEl.value = "";
  const dateEl = document.getElementById("examDate");
  if (dateEl) dateEl.value = today;
  goToWizardStep(1);
}

function goToWizardStep(n) {
  wizard.step = n;
  document.querySelectorAll(".wizard-step").forEach((el) => {
    el.classList.toggle("active", Number(el.dataset.step) === n);
  });
  document.querySelectorAll(".wizard-progress .seg").forEach((el) => {
    const segN = Number(el.dataset.seg);
    el.classList.toggle("done", segN < n);
    el.classList.toggle("current", segN === n);
  });
  if (n === 2) renderWizardAnswerGrid();
  if (n === 3) renderWizardSummary();
}

function renderWizardAnswerGrid() {
  const grid = document.getElementById("wizAnswerGrid");
  grid.innerHTML = "";

  const warnEl = document.getElementById("wizEditWarning");
  if (warnEl) {
    const existing = wizard.editingId
      ? AppStorage.getExam(wizard.editingId)
      : null;
    if (existing && existing.results.length > 0) {
      warnEl.textContent = `Warning: this exam already has ${existing.results.length} scanned result(s). Changing the answer key will not retroactively update past scores.`;
      warnEl.style.display = "block";
    } else {
      warnEl.style.display = "none";
    }
  }

  for (let q = 1; q <= wizard.numQuestions; q++) {
    const row = document.createElement("div");
    row.className = "qkey";
    const sel = document.createElement("select");
    sel.className = "field";
    sel.setAttribute("aria-label", `Question ${q} answer`);
    sel.innerHTML =
      '<option value="">—</option>' +
      ["A", "B", "C", "D"]
        .map(
          (o) =>
            `<option value="${o}" ${wizard.answerKey[q] === o ? "selected" : ""}>${o}</option>`,
        )
        .join("");
    sel.addEventListener("change", () => {
      if (sel.value) wizard.answerKey[q] = sel.value;
      else delete wizard.answerKey[q];
    });
    const qn = document.createElement("span");
    qn.className = "qn";
    qn.textContent = `${q}.`;
    row.appendChild(qn);
    row.appendChild(sel);
    grid.appendChild(row);
  }
}

function renderWizardSummary() {
  const answeredCount = Object.keys(wizard.answerKey).length;
  document.getElementById("wizSummary").innerHTML = `
    <div class="summary-row"><span class="k">Title</span><span class="v">${OmrCore.escapeHtmlText(wizard.title) || "—"}</span></div>
    <div class="summary-row"><span class="k">Date</span><span class="v">${OmrCore.escapeHtmlText(wizard.date) || "—"}</span></div>
    <div class="summary-row"><span class="k">Questions</span><span class="v">${wizard.numQuestions}</span></div>
    <div class="summary-row"><span class="k">Answer key set</span><span class="v">${answeredCount}/${wizard.numQuestions}</span></div>
  `;
}

document.getElementById("wizToStep2").addEventListener("click", () => {
  const dateVal = document.getElementById("examDate").value;
  const rawTitle = document.getElementById("examTitle").value.trim();
  wizard.title = rawTitle || `PrepAcademy Exam (${dateVal || "Untitled"})`;
  wizard.date = dateVal;
  wizard.numQuestions = 40;
  goToWizardStep(2);
});
document
  .getElementById("wizToStep1")
  .addEventListener("click", () => goToWizardStep(1));
document
  .getElementById("wizToStep3")
  .addEventListener("click", () => goToWizardStep(3));
document
  .getElementById("wizToStep2b")
  .addEventListener("click", () => goToWizardStep(2));

document.getElementById("wizSave").addEventListener("click", () => {
  if (!wizard.title) {
    toast("Give the exam a title first");
    goToWizardStep(1);
    return;
  }
  const wasEditing = !!wizard.editingId;
  if (wasEditing) {
    const existing = AppStorage.getExam(wizard.editingId);
    if (existing && existing.results.length > 0) {
      const keyChanged =
        JSON.stringify(existing.answerKey) !==
          JSON.stringify(wizard.answerKey) ||
        existing.numQuestions !== wizard.numQuestions;
      if (
        keyChanged &&
        !confirm(
          `This exam already has ${existing.results.length} scanned sheet(s). Save answer key changes anyway?`,
        )
      ) {
        return;
      }
    }
  }

  let savedExam;
  if (wasEditing) {
    savedExam = AppStorage.updateExam(wizard.editingId, {
      title: wizard.title,
      date: wizard.date,
      numQuestions: wizard.numQuestions,
      answerKey: wizard.answerKey,
    });
    if (!savedExam) return;
    toast("Exam updated");
  } else {
    savedExam = AppStorage.createExam({
      title: wizard.title,
      date: wizard.date,
      numQuestions: wizard.numQuestions,
      answerKey: wizard.answerKey,
    });
    if (!savedExam) return;
    toast("Exam saved");
  }

  wizard = { step: 1, title: "", date: "", numQuestions: 40, answerKey: {} };

  if (wasEditing) navigateTo("history");
  else navigateToWithParam("scan", savedExam.id);
});

// ================= PRINT PREVIEW =================

document.getElementById("wizPrint").addEventListener("click", () => {
  renderPrintPage();
  document.getElementById("printOverlay").classList.add("open");
  fitPrintPreview();
});

function createMarkerSvg(sizeMm, isTopLeftOrientation, cutoutRatio) {
  const svgNS = "http://www.w3.org/2000/svg";
  const el = document.createElementNS(svgNS, "svg");
  el.classList.add("p-marker");
  el.setAttribute("viewBox", "0 0 100 100");
  el.setAttribute("width", LayoutUtils.safeMm(sizeMm));
  el.setAttribute("height", LayoutUtils.safeMm(sizeMm));

  const outer = document.createElementNS(svgNS, "rect");
  outer.setAttribute("x", "0");
  outer.setAttribute("y", "0");
  outer.setAttribute("width", "100");
  outer.setAttribute("height", "100");
  outer.setAttribute("fill", "#000");
  el.appendChild(outer);

  if (isTopLeftOrientation) {
    const innerSize = Math.round(cutoutRatio * 100);
    const offset = (100 - innerSize) / 2;
    const inner = document.createElementNS(svgNS, "rect");
    inner.setAttribute("x", String(offset));
    inner.setAttribute("y", String(offset));
    inner.setAttribute("width", String(innerSize));
    inner.setAttribute("height", String(innerSize));
    inner.setAttribute("fill", "#fff");
    el.appendChild(inner);
  }
  return el;
}

function createSolidRectSvg(className, widthMm, heightMm) {
  const svgNS = "http://www.w3.org/2000/svg";
  const el = document.createElementNS(svgNS, "svg");
  el.classList.add(className);
  el.setAttribute("viewBox", "0 0 100 100");
  el.setAttribute("preserveAspectRatio", "none");
  el.setAttribute("width", LayoutUtils.safeMm(widthMm));
  el.setAttribute("height", LayoutUtils.safeMm(heightMm));
  const rect = document.createElementNS(svgNS, "rect");
  rect.setAttribute("x", "0");
  rect.setAttribute("y", "0");
  rect.setAttribute("width", "100");
  rect.setAttribute("height", "100");
  rect.setAttribute("fill", "#000");
  el.appendChild(rect);
  return el;
}

function renderPrintPage() {
  const L = LayoutUtils.LAYOUT_MM;
  const mm = LayoutUtils.safeMm;
  const numQuestions = L.grid.numQuestions;
  const page = document.getElementById("printPage");
  page.innerHTML = "";

  // 1. 18 mm photocopy-proof corner markers (TL has white inner orientation square)
  [
    { top: L.marker.inset, left: L.marker.inset, isTL: true },
    { top: L.marker.inset, right: L.marker.inset, isTL: false },
    { bottom: L.marker.inset, right: L.marker.inset, isTL: false },
    { bottom: L.marker.inset, left: L.marker.inset, isTL: false },
  ].forEach((c) => {
    const el = createMarkerSvg(
      L.marker.size,
      c.isTL,
      L.marker.orientationCutoutRatio,
    );
    ["top", "left", "right", "bottom"].forEach((k) => {
      if (c[k] !== undefined) el.style[k] = mm(c[k]);
    });
    page.appendChild(el);
  });

  // 2. Official PrepAcademy Branded Header (centered between TL and TR markers)
  const header = document.createElement("div");
  header.className = "p-header";
  header.style.top = mm(L.header.top);
  header.style.left = mm(L.header.left);
  header.style.right = mm(L.header.right);

  const brandRow = document.createElement("div");
  brandRow.className = "p-brand-row";
  const logoImg = document.createElement("img");
  logoImg.className = "p-brand-logo";
  logoImg.src = "/icons/prepacademy-logo.png";
  logoImg.alt = "PrepAcademy";
  const badge = document.createElement("span");
  badge.className = "p-omr-badge";
  badge.textContent = "OMR ANSWER SHEET";
  brandRow.appendChild(logoImg);
  brandRow.appendChild(badge);

  const hr = document.createElement("hr");
  hr.className = "p-rule";
  header.appendChild(brandRow);
  header.appendChild(hr);
  page.appendChild(header);

  // 3. Student info box (left side)
  const box = document.createElement("div");
  box.className = "p-student-box";
  box.style.top = mm(L.studentInfo.top);
  box.style.left = mm(L.studentInfo.left);
  box.style.width = mm(L.studentInfo.width);
  box.style.height = mm(L.studentInfo.height);
  box.innerHTML = `
    <div class="p-field"><span class="p-label">Name</span><span class="p-fill-line"></span></div>
    <div class="p-field"><span class="p-label">Batch / Sec</span><span class="p-fill-line"></span></div>
    <div class="p-field"><span class="p-label">Signature</span><span class="p-fill-line"></span></div>
  `;
  page.appendChild(box);

  // 4. Instructions box (left side, below student info)
  const instr = document.createElement("div");
  instr.className = "p-instr-box";
  instr.style.top = mm(L.noteBox.top);
  instr.style.left = mm(L.noteBox.left);
  instr.style.width = mm(L.noteBox.width);
  instr.style.height = mm(L.noteBox.height);
  instr.innerHTML = `<b>Marking Guide:</b> Fill circle darkly (<b>●</b>) with dark pen or 2B pencil. Avoid ✗ ✓ ◐ or overwriting. Keep sheet flat.`;
  page.appendChild(instr);

  // 5a. 5-Digit Student ID Grid (middle)
  const rg = L.rollGrid;
  const rollBox = document.createElement("div");
  rollBox.className = "p-roll-box";
  rollBox.style.left = mm(rg.boxLeft);
  rollBox.style.top = mm(rg.boxTop);
  rollBox.style.width = mm(rg.boxWidth);
  rollBox.style.height = mm(rg.boxHeight);

  const rollTitle = document.createElement("div");
  rollTitle.className = "p-roll-title";
  rollTitle.textContent = "STUDENT ID (5 DIGITS)";
  rollBox.appendChild(rollTitle);
  page.appendChild(rollBox);

  for (let col = 0; col < rg.digits; col++) {
    const cx = rg.firstColX + col * rg.colGap;
    const wBox = document.createElement("div");
    wBox.className = "p-roll-writebox";
    wBox.style.left = mm(cx);
    wBox.style.top = mm(rg.boxTop + 7.5);
    page.appendChild(wBox);
    if (col > 0) {
      const vLine = document.createElement("div");
      vLine.className = "p-col-divider";
      vLine.style.left = mm(cx - rg.colGap / 2);
      vLine.style.top = mm(rg.firstRowY - 2.5);
      vLine.style.height = mm(9 * rg.rowGap + 5);
      page.appendChild(vLine);
    }
  }

  LayoutUtils.getRollGrid().forEach((b) => {
    const dot = document.createElement("div");
    dot.className = "p-roll-bubble";
    dot.style.width = mm(rg.bubbleDiameter);
    dot.style.height = mm(rg.bubbleDiameter);
    dot.style.left = mm(b.xMm);
    dot.style.top = mm(b.yMm);
    dot.textContent = b.digit;
    page.appendChild(dot);
  });

  // 5a-2. 3-Char Course Code Grid (right: A/B/C + 2 digits)
  const cg = L.courseGrid;
  const courseBox = document.createElement("div");
  courseBox.className = "p-roll-box";
  courseBox.style.left = mm(cg.boxLeft);
  courseBox.style.top = mm(cg.boxTop);
  courseBox.style.width = mm(cg.boxWidth);
  courseBox.style.height = mm(cg.boxHeight);

  const courseTitle = document.createElement("div");
  courseTitle.className = "p-roll-title";
  courseTitle.textContent = "COURSE CODE";
  courseBox.appendChild(courseTitle);
  page.appendChild(courseBox);

  for (let col = 0; col < cg.columns.length; col++) {
    const cx = cg.firstColX + col * cg.colGap;
    const wBox = document.createElement("div");
    wBox.className = "p-roll-writebox";
    wBox.style.left = mm(cx);
    wBox.style.top = mm(cg.boxTop + 7.5);
    page.appendChild(wBox);
    if (col > 0) {
      const vLine = document.createElement("div");
      vLine.className = "p-col-divider";
      vLine.style.left = mm(cx - cg.colGap / 2);
      vLine.style.top = mm(cg.firstRowY - 2.5);
      vLine.style.height = mm(9 * cg.rowGap + 5);
      page.appendChild(vLine);
    }
  }

  LayoutUtils.getCourseCodeGrid().forEach((b) => {
    const dot = document.createElement("div");
    dot.className = "p-roll-bubble";
    dot.style.width = mm(cg.bubbleDiameter);
    dot.style.height = mm(cg.bubbleDiameter);
    dot.style.left = mm(b.xMm);
    dot.style.top = mm(b.yMm);
    dot.textContent = b.value;
    page.appendChild(dot);
  });

  // 5b. 5 Interim Calibration Anchors (mid-edges + center spine)
  LayoutUtils.getInterimAnchors().forEach((a) => {
    const el = createSolidRectSvg(
      "p-interim-anchor",
      L.interimAnchor.size,
      L.interimAnchor.size,
    );
    el.style.left = mm(a.xMm);
    el.style.top = mm(a.yMm);
    page.appendChild(el);
  });

  // 5c. 40 Per-Row Scantron Timing Bars (20 left + 20 right)
  LayoutUtils.getTimingMarks().forEach((tm) => {
    const el = createSolidRectSvg(
      "p-timing-mark",
      L.timingMark.width,
      L.timingMark.height,
    );
    el.style.left = mm(tm.xMm);
    el.style.top = mm(tm.yMm);
    page.appendChild(el);
  });

  // 6. Question Answer Grid (up to 40 questions, spacious rows + visual guide lines)
  const g = L.grid;
  const rowsPerCol = Math.ceil(g.numQuestions / g.columns);
  const colWidth =
    (L.page.width - 2 * g.sideMargin - (g.columns - 1) * g.colGap) / g.columns;

  // Column headers ("Q#  A  B  C  D")
  const activeCols = numQuestions > rowsPerCol ? 2 : 1;
  for (let c = 0; c < activeCols; c++) {
    const colLeft = g.sideMargin + c * (colWidth + g.colGap);
    const qHdr = document.createElement("div");
    qHdr.className = "p-col-hdr";
    qHdr.style.left = mm(colLeft);
    qHdr.style.top = mm(g.headerY);
    qHdr.textContent = "Q#";
    page.appendChild(qHdr);
    g.optionLabels.forEach((opt, oi) => {
      const oHdr = document.createElement("div");
      oHdr.className = "p-col-hdr p-col-hdr-opt";
      oHdr.style.left = mm(colLeft + g.questionLabelWidth + oi * g.bubbleGap);
      oHdr.style.top = mm(g.headerY);
      oHdr.textContent = opt;
      page.appendChild(oHdr);
    });
  }

  const bubbles = LayoutUtils.getBubbleGrid().filter(
    (b) => b.question <= numQuestions,
  );
  const seen = new Set();
  bubbles.forEach((b) => {
    if (!seen.has(b.question)) {
      seen.add(b.question);
      const col = Math.floor((b.question - 1) / rowsPerCol);
      const rowInCol = (b.question - 1) % rowsPerCol;
      const colLeft = g.sideMargin + col * (colWidth + g.colGap);
      const rowEndX =
        colLeft +
        g.questionLabelWidth +
        (g.optionsPerQuestion - 1) * g.bubbleGap +
        g.bubbleDiameter / 2 +
        2;

      // Horizontal guide line strictly BETWEEN rows (stronger every 5th question)
      if (rowInCol < rowsPerCol - 1 && b.question < numQuestions) {
        const line = document.createElement("div");
        line.className =
          b.question % 5 === 0 ? "p-row-line p-row-line-major" : "p-row-line";
        line.style.left = mm(colLeft - 1.5);
        line.style.width = mm(rowEndX - (colLeft - 1.5));
        line.style.top = mm(b.yMm + g.rowHeight / 2);
        page.appendChild(line);
      }

      const lbl = document.createElement("div");
      lbl.className = "p-qlabel";
      lbl.style.left = mm(b.xMm - g.questionLabelWidth);
      lbl.style.top = mm(b.yMm);
      lbl.textContent = b.question + ".";
      page.appendChild(lbl);
    }
    const dot = document.createElement("div");
    dot.className = "p-bubble";
    dot.style.width = mm(g.bubbleDiameter);
    dot.style.height = mm(g.bubbleDiameter);
    dot.style.left = mm(b.xMm);
    dot.style.top = mm(b.yMm);
    dot.textContent = b.option;
    page.appendChild(dot);
  });

  // 7. Footer (between bottom markers)
  const footer = document.createElement("div");
  footer.className = "p-footer";
  footer.style.top = mm(L.footer.top);
  footer.style.left = mm(L.footer.left);
  footer.style.right = mm(L.footer.right);
  footer.textContent =
    "PrepAcademy · Official 40-Question OMR Sheet · Keep flat & do not fold across corner markers";
  page.appendChild(footer);
}

function fitPrintPreview() {
  const wrap = document.querySelector(".print-preview-wrap");
  const pageEl = document.getElementById("printPage");
  const availableWidth = wrap.clientWidth - 20;
  const scale = Math.min(1, availableWidth / (210 * 3.7795));
  pageEl.style.transform = `scale(${scale})`;
  let scaler = document.querySelector(".print-page-scaler");
  if (!scaler) {
    scaler = document.createElement("div");
    scaler.className = "print-page-scaler";
    pageEl.parentNode.insertBefore(scaler, pageEl);
    scaler.appendChild(pageEl);
  }
  scaler.style.width = 210 * 3.7795 * scale + "px";
  scaler.style.height = 297 * 3.7795 * scale + "px";
}
window.addEventListener("resize", () => {
  if (document.getElementById("printOverlay").classList.contains("open"))
    fitPrintPreview();
});

function closePrintOverlay() {
  document.getElementById("printOverlay").classList.remove("open");
}

document
  .getElementById("printCloseBtn")
  .addEventListener("click", closePrintOverlay);
document
  .getElementById("printCloseBtn2")
  .addEventListener("click", closePrintOverlay);
document
  .getElementById("printNowBtn")
  .addEventListener("click", () => window.print());

// ================= EXAMS HISTORY =================

function renderHistory() {
  const exams = AppStorage.getExams();
  const list = document.getElementById("historyList");
  const empty = document.getElementById("historyEmpty");
  list.innerHTML = "";
  empty.style.display = exams.length ? "none" : "block";

  if (AppStorage.isStorageCorrupted()) {
    toast("Stored exam data looks corrupted — check Settings to export or reset.", 4000);
  }

  exams.forEach((exam) => {
    const row = document.createElement("div");
    row.className = "card exam-row";
    const dateStr = exam.date
      ? new Date(exam.date + "T00:00:00").toLocaleDateString(undefined, {
          month: "short",
          day: "numeric",
          year: "numeric",
        })
      : "—";
    row.innerHTML = `
      <div class="exam-icon">
        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2Z"/></svg>
      </div>
      <div class="exam-info">
        <div class="exam-title">${OmrCore.escapeHtmlText(exam.title)}</div>
        <div class="exam-meta">${dateStr} · ${exam.numQuestions} questions · ${exam.results.length} scanned</div>
      </div>
      <div class="exam-actions">
        <button class="icon-btn" data-edit="${OmrCore.escapeHtmlText(exam.id)}" aria-label="Edit">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
        </button>
        <button class="icon-btn" data-delete="${OmrCore.escapeHtmlText(exam.id)}" aria-label="Delete">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0-1 14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2L4 6"/></svg>
        </button>
      </div>
    `;
    row.addEventListener("click", (e) => {
      if (e.target.closest("[data-edit]") || e.target.closest("[data-delete]"))
        return;
      navigateToWithParam("scan", exam.id);
    });
    row
      .querySelector("[data-edit]")
      .addEventListener("click", () => editExam(exam.id));
    row.querySelector("[data-delete]").addEventListener("click", () => {
      if (
        !confirm(
          `Delete "${exam.title}" and its ${exam.results.length} saved result(s)? This can't be undone.`,
        )
      )
        return;
      AppStorage.deleteExam(exam.id);
      renderHistory();
      toast("Exam deleted");
    });
    list.appendChild(row);
  });
}

function editExam(id) {
  const exam = AppStorage.getExam(id);
  if (!exam) return;
  wizard = {
    step: 1,
    title: exam.title,
    date: exam.date,
    numQuestions: exam.numQuestions,
    answerKey: { ...exam.answerKey },
    editingId: id,
  };
  document.getElementById("examTitle").value = exam.title;
  document.getElementById("examDate").value = exam.date;
  navigateTo("new-exam");
  goToWizardStep(1);
}

// ================= PREPACADEMY QUIZ SYNC =================

function getAcademyConfig() {
  const s = AppStorage.getSettings();
  return {
    baseUrl: String(s.academyUrl || "").trim().replace(/\/+$/, ""),
    apiKey: String(s.academyApiKey || "").trim(),
  };
}

async function fetchAcademyApi(path) {
  const { baseUrl, apiKey } = getAcademyConfig();
  if (!baseUrl) {
    throw new Error("Set your PrepAcademy Server URL in Settings first.");
  }
  const headers = {};
  if (apiKey) headers["X-OMR-Key"] = apiKey;
  const res = await fetch(`${baseUrl}${path}`, { headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (HTTP ${res.status})`);
  }
  return data;
}

const wizFetchQuizzesBtn = document.getElementById("wizFetchQuizzesBtn");
const wizAcademyQuizSelect = document.getElementById("wizAcademyQuizSelect");
const wizImportQuizBtn = document.getElementById("wizImportQuizBtn");
const wizAcademyHint = document.getElementById("wizAcademyHint");

if (wizFetchQuizzesBtn && wizAcademyQuizSelect && wizImportQuizBtn) {
  wizFetchQuizzesBtn.addEventListener("click", async () => {
    wizFetchQuizzesBtn.disabled = true;
    if (wizAcademyHint) {
      wizAcademyHint.textContent = "Loading quizzes from PrepAcademy…";
      wizAcademyHint.className = "field-hint";
    }
    try {
      const data = await fetchAcademyApi("/api/omr/quizzes");
      const quizzes = Array.isArray(data.quizzes) ? data.quizzes : [];
      wizAcademyQuizSelect.innerHTML = "";
      if (!quizzes.length) {
        const opt = document.createElement("option");
        opt.value = "";
        opt.textContent = "No quizzes with questions found";
        wizAcademyQuizSelect.appendChild(opt);
        wizImportQuizBtn.disabled = true;
      } else {
        const placeholder = document.createElement("option");
        placeholder.value = "";
        placeholder.textContent = `Choose a quiz (${quizzes.length} available)…`;
        wizAcademyQuizSelect.appendChild(placeholder);
        quizzes.forEach((q) => {
          const opt = document.createElement("option");
          opt.value = `${q.source}:${q.id}`;
          const tag = q.courseTitle ? `[${q.courseTitle}] ` : "";
          opt.textContent = `${tag}${q.title} (${q.questionCount}Q)`;
          wizAcademyQuizSelect.appendChild(opt);
        });
        wizImportQuizBtn.disabled = true;
      }
      if (wizAcademyHint) {
        wizAcademyHint.textContent = `Loaded ${quizzes.length} quiz(zes) from PrepAcademy.`;
        wizAcademyHint.className = "field-hint hint-ok";
      }
    } catch (err) {
      if (wizAcademyHint) {
        wizAcademyHint.textContent = err.message;
        wizAcademyHint.className = "field-hint hint-warn";
      }
      toast(err.message);
    } finally {
      wizFetchQuizzesBtn.disabled = false;
    }
  });

  wizAcademyQuizSelect.addEventListener("change", () => {
    wizImportQuizBtn.disabled = !wizAcademyQuizSelect.value;
  });

  wizImportQuizBtn.addEventListener("click", async () => {
    const val = wizAcademyQuizSelect.value;
    if (!val || !val.includes(":")) return;
    const [source, id] = val.split(":");
    wizImportQuizBtn.disabled = true;
    try {
      const data = await fetchAcademyApi(
        `/api/omr/quizzes/${encodeURIComponent(source)}/${encodeURIComponent(id)}/answer-key`,
      );
      wizard.title = data.title || "PrepAcademy Quiz";
      wizard.date = data.date || new Date().toISOString().slice(0, 10);
      wizard.numQuestions = 40;
      wizard.answerKey = { ...(data.answerKey || {}) };

      document.getElementById("examTitle").value = wizard.title;
      document.getElementById("examDate").value = wizard.date;

      const count = Object.keys(wizard.answerKey).length;
      toast(
        data.truncated
          ? `Imported first 40 of ${data.totalQuestions} answers!`
          : `Imported ${count} answer(s) from PrepAcademy!`,
      );
      goToWizardStep(2);
    } catch (err) {
      toast(err.message);
    } finally {
      wizImportQuizBtn.disabled = !wizAcademyQuizSelect.value;
    }
  });
}

// ================= SETTINGS & BACKUP =================

function renderSettings() {
  const s = AppStorage.getSettings();
  const urlEl = document.getElementById("setAcademyUrl");
  const keyEl = document.getElementById("setAcademyKey");
  if (urlEl) urlEl.value = s.academyUrl || "";
  if (keyEl) keyEl.value = s.academyApiKey || "";
  document.getElementById("setDarkThreshold").value = Math.round(
    s.markedFill * 100,
  );
  document.getElementById("setSeparationMin").value = Math.round(
    s.separationMin * 100,
  );
}

const setAcademyUrlEl = document.getElementById("setAcademyUrl");
if (setAcademyUrlEl) {
  setAcademyUrlEl.addEventListener("change", (e) => {
    AppStorage.saveSettings({
      academyUrl: e.target.value.trim().replace(/\/+$/, ""),
    });
  });
}
const setAcademyKeyEl = document.getElementById("setAcademyKey");
if (setAcademyKeyEl) {
  setAcademyKeyEl.addEventListener("change", (e) => {
    AppStorage.saveSettings({ academyApiKey: e.target.value.trim() });
  });
}
const testAcademyConnBtn = document.getElementById("testAcademyConnBtn");
if (testAcademyConnBtn) {
  testAcademyConnBtn.addEventListener("click", async () => {
    const statusEl = document.getElementById("academyConnStatus");
    testAcademyConnBtn.disabled = true;
    try {
      const data = await fetchAcademyApi("/api/omr/quizzes");
      const count = Array.isArray(data.quizzes) ? data.quizzes.length : 0;
      if (statusEl) {
        statusEl.textContent = `Connected! ${count} PrepAcademy quiz(zes) available for OMR import.`;
        statusEl.className = "field-hint hint-ok";
      }
      toast(`Connected (${count} quizzes)`);
    } catch (err) {
      if (statusEl) {
        statusEl.textContent = err.message;
        statusEl.className = "field-hint hint-warn";
      }
      toast(err.message);
    } finally {
      testAcademyConnBtn.disabled = false;
    }
  });
}
document.getElementById("setDarkThreshold").addEventListener("change", (e) => {
  const pct = Math.max(18, Math.min(85, Number(e.target.value) || 36));
  e.target.value = pct;
  AppStorage.saveSettings({ markedFill: pct / 100 });
});
document.getElementById("setSeparationMin").addEventListener("change", (e) => {
  const pct = Math.max(4, Math.min(50, Number(e.target.value) || 14));
  e.target.value = pct;
  AppStorage.saveSettings({ separationMin: pct / 100 });
});
document
  .getElementById("resetDetectionDefaults")
  .addEventListener("click", () => {
    AppStorage.saveSettings({
      markedFill: AppStorage.DEFAULT_SETTINGS.markedFill,
      separationMin: AppStorage.DEFAULT_SETTINGS.separationMin,
    });
    renderSettings();
    toast("Detection settings reset");
  });

const exportBackupBtn = document.getElementById("exportBackupBtn");
if (exportBackupBtn) {
  exportBackupBtn.addEventListener("click", () => {
    const payload = AppStorage.exportBackupPayload();
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `prepomr_backup_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("Backup exported");
  });
}

const importBackupBtn = document.getElementById("importBackupBtn");
const importBackupInput = document.getElementById("importBackupInput");
if (importBackupBtn && importBackupInput) {
  importBackupBtn.addEventListener("click", () => importBackupInput.click());
  importBackupInput.addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    if (
      !confirm(
        "Importing a backup replaces all current exams and settings on this device. Continue?",
      )
    ) {
      return;
    }
    const text = await file.text();
    const res = AppStorage.importBackupText(text);
    if (res.ok) {
      toast(`Restored ${res.count} exam(s)`);
      renderSettings();
    } else {
      toast(res.error || "Import failed");
    }
  });
}

document.getElementById("clearDataBtn").addEventListener("click", () => {
  if (
    !confirm(
      "This deletes every saved exam, answer key, and result on this device. Continue?",
    )
  )
    return;
  AppStorage.clearAllData();
  toast("All data cleared");
  renderSettings();
  navigateTo("home");
});

// ================= WIRE UP SCREEN ACTIVATION =================
document.addEventListener("screenshow", (e) => {
  const { name } = e.detail;
  // Clear stale editingId whenever leaving new-exam (including browser Back!)
  if (name !== "new-exam" && wizard.editingId) {
    wizard = { step: 1, title: "", date: "", numQuestions: 40, answerKey: {} };
  }
  if (name === "new-exam" && wizard.step === 1 && !wizard.editingId) {
    resetWizard();
  }
  if (name === "history") renderHistory();
  if (name === "settings") renderSettings();
});

document.querySelectorAll("#screen-new-exam [data-back]").forEach((btn) => {
  btn.addEventListener("click", () => {
    wizard = { step: 1, title: "", date: "", numQuestions: 40, answerKey: {} };
  });
});
