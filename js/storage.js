/**
 * storage.js - Safe localStorage persistence with corruption detection,
 * quota-error handling, and JSON backup/restore.
 */

const LS_EXAMS = "lazyomr_exams";
const LS_SETTINGS = "lazyomr_settings";

const DEFAULT_SETTINGS = {
  instituteName: "PreAcademy",
  // PrepAcademy Quiz Sync bridge
  academyUrl: "",
  academyApiKey: "",
  // Locally-normalized detection tuning (0..1 scale)
  markedFill: 0.36, // >= 36% of local paper-to-ink contrast counts as marked
  separationMin: 0.14, // >= 14% gap over runner-up counts as confident
};

let storageCorrupted = false;

function isStorageCorrupted() {
  return storageCorrupted;
}

function getSettings() {
  const raw = localStorage.getItem(LS_SETTINGS);
  const parsed = OmrCore.parseJsonSafe(raw, {});
  if (!parsed.ok || typeof parsed.value !== "object" || parsed.value === null) {
    return { ...DEFAULT_SETTINGS };
  }
  const merged = { ...DEFAULT_SETTINGS, ...parsed.value };
  // Migrate legacy 0..255 settings gracefully if present
  if (typeof merged.markedFill !== "number" || !Number.isFinite(merged.markedFill)) {
    merged.markedFill = DEFAULT_SETTINGS.markedFill;
  }
  if (merged.separationMin > 1) {
    merged.separationMin = DEFAULT_SETTINGS.separationMin;
  }
  return merged;
}

function saveSettings(patch) {
  const merged = { ...getSettings(), ...patch };
  try {
    localStorage.setItem(LS_SETTINGS, JSON.stringify(merged));
    return merged;
  } catch (err) {
    console.error("Failed to save settings:", err);
    if (typeof window.toast === "function") {
      window.toast("Storage full — could not save settings.");
    }
    return null;
  }
}

function getExams() {
  const raw = localStorage.getItem(LS_EXAMS);
  const parsed = OmrCore.parseJsonSafe(raw, []);
  if (!parsed.ok || !Array.isArray(parsed.value)) {
    storageCorrupted = true;
    return [];
  }
  storageCorrupted = false;
  return parsed.value;
}

function saveExams(exams) {
  if (storageCorrupted) {
    // Refuse to silently overwrite corrupted raw storage before user exports/clears it
    if (typeof window.toast === "function") {
      window.toast("Stored data looks corrupted — export or clear data in Settings first.");
    }
    return false;
  }
  try {
    localStorage.setItem(LS_EXAMS, JSON.stringify(exams));
    return true;
  } catch (err) {
    console.error("Failed to save exams:", err);
    if (typeof window.toast === "function") {
      window.toast("Device storage is full — export a JSON backup and free space.");
    }
    return false;
  }
}

function getExam(id) {
  return getExams().find((e) => e.id === id) || null;
}

function createExam({ title, date, numQuestions, answerKey }) {
  const exams = getExams();
  if (storageCorrupted) return null;
  const exam = {
    id: genId("exam"),
    title,
    date,
    numQuestions,
    answerKey,
    createdAt: Date.now(),
    results: [],
  };
  exams.unshift(exam);
  return saveExams(exams) ? exam : null;
}

function updateExam(id, patch) {
  const exams = getExams();
  if (storageCorrupted) return null;
  const idx = exams.findIndex((e) => e.id === id);
  if (idx === -1) return null;
  exams[idx] = { ...exams[idx], ...patch };
  return saveExams(exams) ? exams[idx] : null;
}

function deleteExam(id) {
  const exams = getExams();
  if (storageCorrupted) return false;
  return saveExams(exams.filter((e) => e.id !== id));
}

function addResultToExam(examId, result) {
  const exams = getExams();
  if (storageCorrupted) return null;
  const idx = exams.findIndex((e) => e.id === examId);
  if (idx === -1) return null;
  exams[idx].results.push({
    id: genId("res"),
    scannedAt: Date.now(),
    ...result,
  });
  return saveExams(exams) ? exams[idx] : null;
}

function deleteResultFromExam(examId, resultId) {
  const exams = getExams();
  if (storageCorrupted) return null;
  const exam = exams.find((e) => e.id === examId);
  if (!exam) return null;
  exam.results = exam.results.filter((r) => r.id !== resultId);
  return saveExams(exams) ? exam : null;
}

function exportBackupPayload() {
  return {
    app: "PrepOMR",
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    settings: getSettings(),
    exams: getExams(),
    rawExamsCorrupted: storageCorrupted
      ? localStorage.getItem(LS_EXAMS)
      : undefined,
  };
}

function importBackupText(jsonText) {
  const parsed = OmrCore.parseJsonSafe(jsonText, null);
  if (!parsed.ok || !parsed.value || typeof parsed.value !== "object") {
    return { ok: false, error: "Invalid JSON backup file." };
  }
  const data = parsed.value;
  if (!Array.isArray(data.exams)) {
    return { ok: false, error: "Backup is missing an exams list." };
  }
  // Validate minimal exam shape
  for (const ex of data.exams) {
    if (!ex || typeof ex.id !== "string" || typeof ex.title !== "string") {
      return { ok: false, error: "Backup contains malformed exam entries." };
    }
    if (!Array.isArray(ex.results)) ex.results = [];
    if (!ex.answerKey || typeof ex.answerKey !== "object") ex.answerKey = {};
  }

  try {
    storageCorrupted = false;
    localStorage.setItem(LS_EXAMS, JSON.stringify(data.exams));
    if (data.settings && typeof data.settings === "object") {
      localStorage.setItem(
        LS_SETTINGS,
        JSON.stringify({ ...DEFAULT_SETTINGS, ...data.settings }),
      );
    }
    return { ok: true, count: data.exams.length };
  } catch (err) {
    return { ok: false, error: "Could not write backup to storage (quota exceeded)." };
  }
}

function clearAllData() {
  storageCorrupted = false;
  localStorage.removeItem(LS_EXAMS);
  localStorage.removeItem(LS_SETTINGS);
}

function genId(prefix) {
  return (
    prefix +
    "_" +
    Date.now().toString(36) +
    Math.random().toString(36).slice(2, 8)
  );
}

window.AppStorage = {
  DEFAULT_SETTINGS,
  isStorageCorrupted,
  getSettings,
  saveSettings,
  getExams,
  saveExams,
  getExam,
  createExam,
  updateExam,
  deleteExam,
  addResultToExam,
  deleteResultFromExam,
  exportBackupPayload,
  importBackupText,
  clearAllData,
  genId,
};
