import {
  db,
  collection,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  writeBatch,
  getDocs
} from "./firebase-config.js?v=2569-9";
import { INITIAL_STUDENTS, INITIAL_EVENTS } from "./data.js";

// ==================== GLOBAL STATE ====================
let studentsList = [];
let eventsList = [];
let activeTab = "upload";
let activeClassFilter = "อ.2";
let activeEventAgeFilter = "all";
let activeResultFilter = "all";

// Cropper & 4-Corner Perspective Scanner state
let cropperInstance = null;
let cropperScaleX = 1;
let currentCropTarget = { studentId: null, field: null }; // field: 'photoData' | 'docData'
let activeCropMode = "rect"; // 'perspective' | 'rect'
let currentCropRawSrc = "";
let perspSourceCanvas = null;
let perspCorners = [
  { x: 0.08, y: 0.08 },
  { x: 0.92, y: 0.08 },
  { x: 0.92, y: 0.92 },
  { x: 0.08, y: 0.92 }
];
let perspDraggingIdx = -1;
let perspZoom = 1;
let perspPanX = 0;
let perspPanY = 0;
let perspPanning = false;
let perspPanStart = { x: 0, y: 0, panX: 0, panY: 0 };
const perspActivePointers = new Map();
let perspPinchStart = null;
let perspPreviewVisible = false;
let perspEventsBound = false;

// Print layout & evidence ordering state
const PRINT_LAYOUT_DEFAULT = {
  portraitSize: "auto",
  portraitCols: "auto",
  portraitPos: "center",
  idCardSize: "normal",
  sigAlign: "right"
};
let printLayoutConfig = loadJsonStorage("soden_print_layout_v1", { ...PRINT_LAYOUT_DEFAULT });
let activePrintVersion = localStorage.getItem("soden_print_version") === "v2" ? "v2" : "v1";
let evidenceOrderMap = loadJsonStorage("soden_evidence_order_v1", {});
let lastRenderedOrderByPkg = {};

// Lineup Modal state
let currentEditingEvent = null;
let tempAthletes = []; // array of { slotLabel, studentId }
let selectedTargetSlotIdx = 0;
let allowedClassesInModal = new Set();

const ALL_CLASSES = ["อ.2", "อ.3", "ป.1", "ป.2", "ป.3", "ป.4", "ป.5", "ป.6"];
const AGE_GROUPS = [6, 8, 10, 12];
const GENDERS = ["ชาย", "หญิง"];

// Distinct Print Themes by Age Group (6: Pink, 8: Blue, 10: Orange, 12: Green)
const AGE_PRINT_THEMES = {
  6: {
    label: "รุ่น 6 ปี (อนุบาล)",
    primary: "#be185d",
    gradient: "linear-gradient(135deg, #9d174d, #db2777)",
    light: "#fdf2f8",
    border: "#f9a8d4",
    text: "#9d174d",
    subtext: "#fce7f3"
  },
  8: {
    label: "รุ่น 8 ปี",
    primary: "#1d4ed8",
    gradient: "linear-gradient(135deg, #1e40af, #2563eb)",
    light: "#eff6ff",
    border: "#93c5fd",
    text: "#1e40af",
    subtext: "#dbeafe"
  },
  10: {
    label: "รุ่น 10 ปี",
    primary: "#c2410c",
    gradient: "linear-gradient(135deg, #c2410c, #ea580c)",
    light: "#fff7ed",
    border: "#fdba74",
    text: "#9a3412",
    subtext: "#ffedd5"
  },
  12: {
    label: "รุ่น 12 ปี",
    primary: "#15803d",
    gradient: "linear-gradient(135deg, #166534, #16a34a)",
    light: "#f0fdf4",
    border: "#86efac",
    text: "#166534",
    subtext: "#dcfce7"
  }
};

// ==================== HELPERS ====================
function loadJsonStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
  } catch {
    return fallback;
  }
}

function calcMinAgeGroup(birthYear) {
  const y = Number(birthYear);
  if (!y || Number.isNaN(y)) return 12;
  const age = 2569 - y;
  if (age <= 6) return 6;
  if (age <= 8) return 8;
  if (age <= 10) return 10;
  return 12;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatThaiTimeArabic(date = new Date()) {
  try {
    return new Intl.DateTimeFormat("th-TH-u-nu-latn", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 16).replace("T", " ");
  }
}

const TEACHER_LOGIN_PIN = "6789";
const DEFAULT_TEACHER_NAMES = ["Mono", "ต้น", "แต", "ตูน", "แตง", "ปุ้ย", "ปาน", "มนต์", "เพลง", "นก", "กิ๊ก"];
let teacherUsersList = [...DEFAULT_TEACHER_NAMES];
let selectedLoginTeacher = "";
let isManagingTeachers = false;
let pendingAuthAction = null;
let hasCheckedSeedTeachers = false;

function getCurrentTeacherName() {
  const loggedIn = localStorage.getItem("soden_logged_in_teacher");
  return (loggedIn && loggedIn.trim()) || "";
}

function isTeacherLoggedIn() {
  return Boolean(getCurrentTeacherName());
}

function renderAuthHeader() {
  const box = document.getElementById("authHeaderBox");
  if (!box) return;
  const current = getCurrentTeacherName();
  if (current) {
    box.innerHTML = `
      <div class="flex items-center gap-1.5 bg-zinc-100 border border-zinc-300 rounded-lg px-2.5 py-1">
        <span class="text-xs font-bold text-zinc-800">👤 ${escapeHtml(current)}</span>
        <button type="button" onclick="openLoginModal()" class="text-[11px] font-semibold text-orange-700 hover:underline ml-1">สลับผู้ใช้</button>
        <span class="text-zinc-300">|</span>
        <button type="button" onclick="logoutTeacher()" class="text-[11px] font-semibold text-zinc-500 hover:text-red-600">ออก</button>
      </div>
    `;
  } else {
    box.innerHTML = `
      <button type="button" onclick="openLoginModal()" class="px-3 py-1.5 rounded-lg text-xs font-bold bg-orange-600 text-white hover:bg-orange-700 shadow-sm flex items-center gap-1">
        🔐 เข้าสู่ระบบครู
      </button>
    `;
  }
}

function requireTeacherLogin(pendingAction = null, reasonText = "") {
  if (isTeacherLoggedIn()) return true;
  pendingAuthAction = typeof pendingAction === "function" ? pendingAction : null;
  openLoginModal(reasonText || "กรุณาเข้าสู่ระบบครูก่อนบันทึกหรือแก้ไขข้อมูล");
  return false;
}

function renderLoginTeacherList() {
  const listEl = document.getElementById("loginTeacherList");
  if (!listEl) return;
  listEl.innerHTML = teacherUsersList
    .map((name) => {
      const active = selectedLoginTeacher === name;
      return `
        <div class="inline-flex items-center">
          <button type="button" onclick="selectLoginTeacher('${escapeHtml(name)}')"
            class="px-3 py-1.5 rounded-lg text-xs sm:text-sm font-bold border transition ${
              active
                ? "bg-orange-600 text-white border-orange-700 shadow-sm"
                : "bg-zinc-50 text-zinc-800 border-zinc-300 hover:bg-orange-50 hover:border-orange-300"
            }">
            ${active ? "✓ " : ""}${escapeHtml(name)}
          </button>
          ${
            isManagingTeachers && teacherUsersList.length > 1
              ? `<button type="button" onclick="removeTeacherName('${escapeHtml(name)}')" title="ลบชื่อนี้"
                  class="ml-0.5 px-1.5 py-1 text-xs font-bold text-red-600 hover:bg-red-50 rounded">×</button>`
              : ""
          }
        </div>
      `;
    })
    .join("");

  const toggleBtn = document.getElementById("manageTeachersToggleBtn");
  if (toggleBtn) {
    toggleBtn.textContent = isManagingTeachers ? "เสร็จสิ้น" : "จัดการ/ลบชื่อ";
  }
}

window.openLoginModal = function (reasonText = "") {
  const modal = document.getElementById("loginModal");
  if (!modal) return;
  const reasonEl = document.getElementById("loginModalReason");
  if (reasonEl) {
    if (reasonText) {
      reasonEl.textContent = `ℹ️ ${reasonText}`;
      reasonEl.classList.remove("hidden");
    } else {
      reasonEl.classList.add("hidden");
    }
  }
  const errEl = document.getElementById("loginErrorMsg");
  if (errEl) errEl.classList.add("hidden");
  const pinInput = document.getElementById("loginPinInput");
  if (pinInput) pinInput.value = "";

  const current = getCurrentTeacherName();
  if (current && teacherUsersList.includes(current)) {
    selectedLoginTeacher = current;
  } else if (!teacherUsersList.includes(selectedLoginTeacher)) {
    selectedLoginTeacher = "";
  }
  isManagingTeachers = false;
  renderLoginTeacherList();

  modal.classList.remove("hidden");
  modal.classList.add("flex");
  if (pinInput && selectedLoginTeacher) {
    setTimeout(() => pinInput.focus(), 60);
  }
};

window.closeLoginModal = function () {
  const modal = document.getElementById("loginModal");
  if (modal) {
    modal.classList.add("hidden");
    modal.classList.remove("flex");
  }
  pendingAuthAction = null;
};

window.selectLoginTeacher = function (name) {
  selectedLoginTeacher = name;
  const errEl = document.getElementById("loginErrorMsg");
  if (errEl) errEl.classList.add("hidden");
  renderLoginTeacherList();
  const pinInput = document.getElementById("loginPinInput");
  if (pinInput) pinInput.focus();
};

window.toggleManageTeachers = function () {
  isManagingTeachers = !isManagingTeachers;
  renderLoginTeacherList();
};

window.addNewTeacherName = async function () {
  const input = document.getElementById("newTeacherNameInput");
  const errEl = document.getElementById("loginErrorMsg");
  const raw = (input?.value || "").trim();
  if (!raw) {
    if (errEl) {
      errEl.textContent = "⚠️ กรุณาพิมพ์ชื่อเล่นก่อนกดเพิ่มชื่อ";
      errEl.classList.remove("hidden");
    }
    return;
  }
  const existing = teacherUsersList.find((n) => n.toLowerCase() === raw.toLowerCase());
  if (existing) {
    selectedLoginTeacher = existing;
    if (input) input.value = "";
    if (errEl) errEl.classList.add("hidden");
    renderLoginTeacherList();
    showToast(`เลือกชื่อ "${existing}" ที่มีอยู่แล้ว`);
    return;
  }

  const nextList = [...teacherUsersList, raw];
  try {
    await setDoc(
      doc(db, "settings", "teachers"),
      { names: nextList, updatedAt: formatThaiTimeArabic() },
      { merge: true }
    );
    teacherUsersList = nextList;
    selectedLoginTeacher = raw;
    if (input) input.value = "";
    if (errEl) errEl.classList.add("hidden");
    renderLoginTeacherList();
    showToast(`➕ เพิ่มชื่อ "${raw}" แล้ว`);
  } catch (err) {
    console.error("Add teacher error:", err);
    if (errEl) {
      errEl.textContent = "⚠️ เพิ่มชื่อไม่สำเร็จ กรุณาตรวจสอบอินเทอร์เน็ตแล้วลองใหม่";
      errEl.classList.remove("hidden");
    }
  }
};

window.removeTeacherName = async function (name) {
  if (teacherUsersList.length <= 1) return;
  if (!confirm(`ต้องการลบชื่อ "${name}" ออกจากรายการหน้าล็อกอินหรือไม่?`)) return;
  const nextList = teacherUsersList.filter((n) => n !== name);
  try {
    await setDoc(
      doc(db, "settings", "teachers"),
      { names: nextList, updatedAt: formatThaiTimeArabic() },
      { merge: true }
    );
    teacherUsersList = nextList;
    if (selectedLoginTeacher === name) selectedLoginTeacher = "";
    renderLoginTeacherList();
    showToast(`🗑️ ลบชื่อ "${name}" แล้ว`);
  } catch (err) {
    console.error("Remove teacher error:", err);
    showToast("⚠️ ลบชื่อไม่สำเร็จ กรุณาลองใหม่");
  }
};

window.submitTeacherLogin = function () {
  const errEl = document.getElementById("loginErrorMsg");
  const pinInput = document.getElementById("loginPinInput");
  const pin = (pinInput?.value || "").trim();

  if (!selectedLoginTeacher) {
    if (errEl) {
      errEl.textContent = "⚠️ กรุณาเลือกชื่อเล่นของคุณครูก่อนครับ";
      errEl.classList.remove("hidden");
    }
    return;
  }
  if (pin !== TEACHER_LOGIN_PIN) {
    if (errEl) {
      errEl.textContent = "❌ รหัสผ่านไม่ถูกต้อง กรุณาลองใหม่อีกครั้ง";
      errEl.classList.remove("hidden");
    }
    if (pinInput) {
      pinInput.focus();
      pinInput.select();
    }
    return;
  }

  localStorage.setItem("soden_logged_in_teacher", selectedLoginTeacher);
  localStorage.setItem("soden_teacher_name", selectedLoginTeacher);
  renderAuthHeader();

  const hint = document.getElementById("lineupModalEditorHint");
  if (hint) hint.textContent = `บันทึกในชื่อ: ${selectedLoginTeacher}`;

  const nextAction = pendingAuthAction;
  pendingAuthAction = null;
  window.closeLoginModal();
  showToast(`✅ เข้าสู่ระบบในชื่อ "${selectedLoginTeacher}" แล้ว`);

  if (typeof nextAction === "function") {
    nextAction();
  }
};

window.logoutTeacher = function () {
  if (!confirm("ต้องการออกจากระบบครูผู้ใช้งานหรือไม่?")) return;
  localStorage.removeItem("soden_logged_in_teacher");
  renderAuthHeader();
  showToast("ออกจากระบบแล้ว (ดูข้อมูลได้อย่างเดียวจนกว่าจะล็อกอินใหม่)");
};

// On-demand student media cache (Level 2: keeps students collection lightweight)
const mediaCache = new Map(); // studentId -> { photoData, docData, mediaVer }
const mediaInFlight = new Map(); // studentId -> Promise
let hasCheckedSeedStudents = false;
let hasCheckedSeedEvents = false;

// ==================== ON-DEMAND MEDIA HELPERS ====================
function hasStudentPhoto(s) {
  if (!s) return false;
  return Boolean(s.hasPhoto || s.photoData || mediaCache.get(s.id)?.photoData);
}

function hasStudentDoc(s) {
  if (!s) return false;
  return Boolean(s.hasDoc || s.docData || mediaCache.get(s.id)?.docData);
}

function getStudentPhoto(s) {
  if (!s) return "";
  return mediaCache.get(s.id)?.photoData || s.photoData || "";
}

function getStudentDoc(s) {
  if (!s) return "";
  return mediaCache.get(s.id)?.docData || s.docData || "";
}

function needsMediaFetch(s) {
  if (!s) return false;
  const needPhoto = hasStudentPhoto(s);
  const needDoc = hasStudentDoc(s);
  if (!needPhoto && !needDoc) return false;
  const inlineCoversAll = (!needPhoto || Boolean(s.photoData)) && (!needDoc || Boolean(s.docData));
  if (inlineCoversAll) return false;

  const cached = mediaCache.get(s.id);
  if (!cached) return true;
  if ((s.mediaVer || 0) !== (cached.mediaVer || 0)) return true;
  return false;
}

async function fetchOneStudentMedia(student) {
  const id = student.id;
  if (mediaInFlight.has(id)) {
    return mediaInFlight.get(id);
  }
  const p = (async () => {
    try {
      const snap = await getDoc(doc(db, "student_media", id));
      const data = snap.exists() ? snap.data() : {};
      mediaCache.set(id, {
        photoData: data.photoData || student.photoData || "",
        docData: data.docData || student.docData || "",
        mediaVer: student.mediaVer || 0
      });
      return true;
    } catch (err) {
      console.error("Load media error:", id, err);
      mediaCache.set(id, {
        photoData: student.photoData || "",
        docData: student.docData || "",
        mediaVer: student.mediaVer || 0
      });
      return false;
    } finally {
      mediaInFlight.delete(id);
    }
  })();
  mediaInFlight.set(id, p);
  return p;
}

async function ensureMediaLoaded(studentIds, options = {}) {
  const { onBatchDone } = options;
  const uniqueIds = [...new Set((studentIds || []).filter(Boolean))];
  const toFetch = [];
  const inFlightPromises = [];

  uniqueIds.forEach((id) => {
    const s = studentsList.find((x) => x.id === id);
    if (!s) return;
    if (mediaInFlight.has(id)) {
      inFlightPromises.push(mediaInFlight.get(id));
    } else if (needsMediaFetch(s)) {
      toFetch.push(s);
    }
  });

  let updatedAny = false;
  const CHUNK_SIZE = 8;
  for (let i = 0; i < toFetch.length; i += CHUNK_SIZE) {
    const chunk = toFetch.slice(i, i + CHUNK_SIZE);
    await Promise.all(chunk.map((st) => fetchOneStudentMedia(st)));
    updatedAny = true;
    if (onBatchDone && i + CHUNK_SIZE < toFetch.length) {
      onBatchDone();
    }
  }

  if (inFlightPromises.length > 0) {
    await Promise.all(inFlightPromises);
    updatedAny = true;
  }

  if (updatedAny && onBatchDone) {
    onBatchDone();
  }
}

// ==================== INIT & FIREBASE SYNC (SINGLE-PASS + PERSISTENT CACHE) ====================
async function initApp() {
  renderAuthHeader();
  initPrintLayoutControls();

  window.addEventListener("afterprint", () => {
    document.body.dataset.printTarget = "a4";
  });

  try {
    updateSyncStatus("⏳ กำลังโหลดข้อมูล...", "amber");

    // Level 1: Direct single-pass real-time listeners (IndexedDB cache serves instantly, then syncs server delta)
    onSnapshot(
      collection(db, "students"),
      (snapshot) => {
        if (!hasCheckedSeedStudents && !snapshot.metadata.fromCache) {
          hasCheckedSeedStudents = true;
          if (snapshot.empty) {
            updateSyncStatus("📥 กำลังนำเข้ารายชื่อนักเรียน...", "orange");
            seedInitialDatabase().catch((e) => console.error("Seed error:", e));
            return;
          }
        }

        studentsList = snapshot.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort((a, b) => (a.no || 0) - (b.no || 0));

        // Invalidate media cache only when mediaVer increments on server
        studentsList.forEach((s) => {
          const cached = mediaCache.get(s.id);
          if (cached && (s.mediaVer || 0) !== (cached.mediaVer || 0)) {
            mediaCache.delete(s.id);
          }
        });

        refreshUI();
        updateSyncStatus(
          snapshot.metadata.fromCache
            ? "⚡ โหลดจากเครื่องแล้ว (กำลังซิงก์...)"
            : "🟢 เชื่อมต่อฐานข้อมูลออนไลน์แล้ว",
          "green"
        );
      },
      (err) => {
        console.error("Students snapshot error:", err);
      }
    );

    onSnapshot(
      doc(db, "settings", "teachers"),
      (snap) => {
        if (!hasCheckedSeedTeachers && !snap.metadata.fromCache) {
          hasCheckedSeedTeachers = true;
          if (!snap.exists()) {
            setDoc(doc(db, "settings", "teachers"), {
              names: DEFAULT_TEACHER_NAMES,
              updatedAt: formatThaiTimeArabic()
            }).catch((e) => console.error("Seed teachers error:", e));
            return;
          }
        }
        const data = snap.exists() ? snap.data() : null;
        if (data && Array.isArray(data.names) && data.names.length > 0) {
          teacherUsersList = data.names.map((n) => String(n || "").trim()).filter(Boolean);
          const loginModal = document.getElementById("loginModal");
          if (loginModal && !loginModal.classList.contains("hidden")) {
            renderLoginTeacherList();
          }
        }
      },
      (err) => {
        console.error("Teachers snapshot error:", err);
      }
    );

    onSnapshot(
      collection(db, "events"),
      (snapshot) => {
        if (!hasCheckedSeedEvents && !snapshot.metadata.fromCache) {
          hasCheckedSeedEvents = true;
          if (snapshot.empty) {
            seedEventsOnly().catch((e) => console.error("Seed events error:", e));
            return;
          }
        }

        eventsList = snapshot.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort((a, b) => (a.no || 0) - (b.no || 0));
        refreshUI();
      },
      (err) => {
        console.error("Events snapshot error:", err);
      }
    );
  } catch (err) {
    console.error("Firebase init error:", err);
    updateSyncStatus("⚠️ ทำงานแบบออฟไลน์ (กำลังใช้ข้อมูลในเครื่อง)", "red");
    studentsList = [...INITIAL_STUDENTS];
    eventsList = [...INITIAL_EVENTS];
    refreshUI();
  }
}

async function seedInitialDatabase() {
  const batch = writeBatch(db);
  INITIAL_STUDENTS.forEach((std) => {
    batch.set(doc(db, "students", std.id), {
      ...std,
      hasPhoto: Boolean(std.photoData),
      hasDoc: Boolean(std.docData),
      mediaVer: 0
    });
  });
  INITIAL_EVENTS.forEach((ev) => {
    batch.set(doc(db, "events", ev.id), ev);
  });
  await batch.commit();
}

async function seedEventsOnly() {
  const batch = writeBatch(db);
  INITIAL_EVENTS.forEach((ev) => {
    batch.set(doc(db, "events", ev.id), ev);
  });
  await batch.commit();
}

function updateSyncStatus(text, color) {
  const el = document.getElementById("syncStatus");
  if (!el) return;
  el.textContent = text;
  const styles = {
    amber: "bg-amber-100 text-amber-800",
    orange: "bg-orange-100 text-orange-800",
    green: "bg-emerald-100 text-emerald-800",
    red: "bg-red-100 text-red-800"
  };
  el.className = `text-xs px-2.5 py-1 rounded-full font-medium ${styles[color] || styles.amber}`;
}

function showToast(msg) {
  const el = document.getElementById("toastMsg");
  if (!el) return;
  el.textContent = msg;
  el.classList.remove("hidden");
  setTimeout(() => el.classList.add("hidden"), 2800);
}

// ==================== COMPUTED HELPERS ====================
function getStudentWorkloadMap() {
  const map = {};
  studentsList.forEach((s) => (map[s.id] = []));
  eventsList.forEach((ev) => {
    (ev.athletes || []).forEach((a) => {
      if (a.studentId && map[a.studentId]) {
        map[a.studentId].push({
          eventId: ev.id,
          eventNo: ev.no,
          eventName: ev.name,
          slotLabel: a.slotLabel,
          ageGroup: ev.ageGroup,
          category: ev.category
        });
      }
    });
  });
  return map;
}

function refreshUI() {
  if (activeTab === "upload") renderUploadTab();
  if (activeTab === "lineup") renderLineupTab();
  if (activeTab === "summary") renderSummaryTab();
  if (activeTab === "matches") renderMatchesTab();
  if (activeTab === "print") renderPrintPages();
  if (activeTab === "results") renderResultsTab();
}

// ==================== TAB SWITCHING ====================
window.switchTab = function (tabName) {
  activeTab = tabName;
  ["upload", "lineup", "summary", "matches", "print", "results"].forEach((t) => {
    const sec = document.getElementById(`tab-${t}`);
    const btn = document.getElementById(`tab-btn-${t}`);
    if (sec) sec.classList.toggle("hidden", t !== tabName);
    if (btn) {
      if (t === tabName) {
        btn.classList.add("border-orange-600", "text-orange-700", "bg-white");
        btn.classList.remove("border-transparent", "text-zinc-600");
      } else {
        btn.classList.remove("border-orange-600", "text-orange-700", "bg-white");
        btn.classList.add("border-transparent", "text-zinc-600");
      }
    }
  });
  refreshUI();
};

// ==================== TAB 1: UPLOAD PHOTOS & EVIDENCE ====================
function renderUploadTab() {
  const btnContainer = document.getElementById("classFilterButtons");
  if (!btnContainer) return;

  btnContainer.innerHTML = ALL_CLASSES.map((cls) => {
    const classStds = studentsList.filter((s) => s.className === cls);
    const completeCnt = classStds.filter((s) => hasStudentPhoto(s) && hasStudentDoc(s)).length;
    const isActive = activeClassFilter === cls;
    return `
      <button onclick="setClassFilter('${cls}')"
        class="px-3 py-1.5 rounded-lg text-sm font-bold transition flex items-center gap-1.5 ${
          isActive
            ? "bg-orange-600 text-white shadow-sm"
            : "bg-zinc-100 text-zinc-700 hover:bg-zinc-200"
        }">
        <span>${cls}</span>
        <span class="text-xs px-1.5 py-0.5 rounded-full ${
          isActive ? "bg-orange-800 text-orange-100" : "bg-white text-zinc-600"
        }">${completeCnt}/${classStds.length}</span>
      </button>
    `;
  }).join("");

  const totalComplete = studentsList.filter((s) => hasStudentPhoto(s) && hasStudentDoc(s)).length;
  document.getElementById("uploadProgressBadge").textContent =
    `หลักฐานครบแล้ว ${totalComplete} / ${studentsList.length} คน`;

  const filtered = studentsList.filter((s) => s.className === activeClassFilter);
  const grid = document.getElementById("studentUploadGrid");
  grid.innerHTML = filtered
    .map((s) => {
      const hasPhoto = hasStudentPhoto(s);
      const hasDoc = hasStudentDoc(s);
      const photoSrc = getStudentPhoto(s);
      const docSrc = getStudentDoc(s);
      const isComplete = hasPhoto && hasDoc;

      return `
      <div class="bg-white rounded-xl border ${isComplete ? "border-emerald-300" : "border-zinc-200"} shadow-sm overflow-hidden flex flex-col">
        <div class="px-3.5 py-2.5 ${isComplete ? "bg-emerald-50" : "bg-zinc-50"} border-b border-zinc-200 flex justify-between items-start gap-2">
          <div class="min-w-0">
            <div class="font-bold text-zinc-900 text-base truncate">${escapeHtml(s.fullName)}</div>
            <div class="text-xs text-zinc-500">ชั้น ${escapeHtml(s.className)} เลขที่ ${escapeHtml(s.classNo)} • เกิด ${escapeHtml(s.dob || "-")} (เกณฑ์ ${s.minAgeGroup} ปี)</div>
          </div>
          <div class="flex items-center gap-1 flex-shrink-0">
            <span class="text-[11px] font-bold px-2 py-0.5 rounded-full ${
              isComplete
                ? "bg-emerald-100 text-emerald-800"
                : "bg-amber-100 text-amber-800"
            }">
              ${isComplete ? "🟢 ครบ" : "🟡 รอ"}
            </span>
            <button onclick="openStudentModal('${s.id}')" title="แก้ไขข้อมูลนักเรียน" class="px-1.5 py-0.5 text-xs rounded border border-zinc-300 bg-white hover:bg-orange-50 text-zinc-700 hover:text-orange-700 font-semibold">✏️</button>
            <button onclick="deleteStudent('${s.id}')" title="ลบรายชื่อนักเรียน" class="px-1.5 py-0.5 text-xs rounded border border-red-200 bg-white hover:bg-red-50 text-red-600 font-semibold">🗑️</button>
          </div>
        </div>

        <div class="p-3.5 grid grid-cols-2 gap-3 flex-1">
          <!-- Photo Box -->
          <div class="flex flex-col items-center gap-1.5">
            <div class="text-xs font-bold text-zinc-700">รูปหน้าตรง (3:4)</div>
            <div class="w-full aspect-[3/4] max-h-36 bg-zinc-100 border border-dashed border-zinc-300 rounded-lg overflow-hidden flex items-center justify-center">
              ${
                photoSrc
                  ? `<img src="${photoSrc}" class="w-full h-full object-cover" alt="รูปนักเรียน">`
                  : hasPhoto
                  ? `<span class="text-xs text-orange-600 text-center px-2 animate-pulse">⏳ กำลังโหลดรูป...</span>`
                  : `<span class="text-xs text-zinc-400 text-center px-2">ยังไม่มีรูปถ่าย</span>`
              }
            </div>
            <label class="w-full text-center cursor-pointer bg-orange-50 hover:bg-orange-100 text-orange-800 border border-orange-200 rounded-lg py-1.5 text-xs font-bold">
              ${hasPhoto ? "🔄 เปลี่ยนรูป" : "📷 ถ่าย / เลือกรูป"}
              <input type="file" accept="image/*" class="hidden" onchange="handleFileSelect(event, '${s.id}', 'photoData')">
            </label>
            ${
              hasPhoto
                ? `<div class="w-full flex gap-1">
                    <button onclick="openRecropModal('${s.id}', 'photoData')" class="flex-1 bg-white hover:bg-orange-50 text-orange-700 border border-orange-200 rounded py-1 text-[11px] font-semibold">✂️ ครอป/หมุน</button>
                    <button onclick="clearStudentImage('${s.id}', 'photoData')" class="px-2 bg-white hover:bg-red-50 text-red-600 border border-red-200 rounded py-1 text-[11px] font-semibold" title="ลบรูปถ่าย">🗑️</button>
                   </div>`
                : ""
            }
          </div>

          <!-- Evidence Box -->
          <div class="flex flex-col items-center gap-1.5">
            <select onchange="updateStudentDocType('${s.id}', this.value)"
              class="w-full text-xs font-bold text-zinc-700 border border-zinc-300 rounded px-1.5 py-0.5 bg-white">
              <option value="บัตรประจำตัวประชาชน" ${s.docType === "บัตรประจำตัวประชาชน" ? "selected" : ""}>บัตรประจำตัวประชาชน</option>
              <option value="สำเนาทะเบียนบ้าน" ${s.docType === "สำเนาทะเบียนบ้าน" ? "selected" : ""}>สำเนาทะเบียนบ้าน</option>
              <option value="สูติบัตร" ${s.docType === "สูติบัตร" ? "selected" : ""}>สูติบัตร (ใบเกิด)</option>
            </select>

            <div class="w-full aspect-[1.58/1] max-h-36 bg-zinc-100 border border-dashed border-zinc-300 rounded-lg overflow-hidden flex items-center justify-center">
              ${
                docSrc
                  ? `<img src="${docSrc}" class="w-full h-full object-contain bg-white" alt="หลักฐาน">`
                  : hasDoc
                  ? `<span class="text-xs text-orange-600 text-center px-2 animate-pulse">⏳ กำลังโหลดหลักฐาน...</span>`
                  : `<span class="text-xs text-zinc-400 text-center px-2">ยังไม่มีหลักฐาน</span>`
              }
            </div>
            <label class="w-full text-center cursor-pointer bg-zinc-100 hover:bg-zinc-200 text-zinc-800 border border-zinc-300 rounded-lg py-1.5 text-xs font-bold mt-auto">
              ${hasDoc ? "🔄 เปลี่ยนหลักฐาน" : "🪪 ถ่าย / เลือกเอกสาร"}
              <input type="file" accept="image/*" class="hidden" onchange="handleFileSelect(event, '${s.id}', 'docData')">
            </label>
            ${
              hasDoc
                ? `<div class="w-full flex gap-1">
                    <button onclick="openRecropModal('${s.id}', 'docData')" class="flex-1 bg-white hover:bg-zinc-100 text-zinc-700 border border-zinc-300 rounded py-1 text-[11px] font-semibold">✂️ ครอป/หมุน</button>
                    <button onclick="clearStudentImage('${s.id}', 'docData')" class="px-2 bg-white hover:bg-red-50 text-red-600 border border-red-200 rounded py-1 text-[11px] font-semibold" title="ลบหลักฐาน">🗑️</button>
                   </div>`
                : ""
            }
          </div>
        </div>
      </div>
    `;
    })
    .join("");

  // On-demand fetch media only for students in active class
  ensureMediaLoaded(
    filtered.map((s) => s.id),
    {
      onBatchDone: () => {
        if (activeTab === "upload") renderUploadTab();
      }
    }
  );
}

window.setClassFilter = function (cls) {
  activeClassFilter = cls;
  renderUploadTab();
};

window.updateStudentDocType = async function (studentId, newType) {
  if (
    !requireTeacherLogin(
      () => window.updateStudentDocType(studentId, newType),
      "กรุณาเข้าสู่ระบบครูก่อนเปลี่ยนประเภทหลักฐาน"
    )
  ) {
    renderUploadTab();
    return;
  }
  try {
    await updateDoc(doc(db, "students", studentId), { docType: newType });
    showToast(`เปลี่ยนประเภทหลักฐานเป็น "${newType}" แล้ว`);
  } catch (e) {
    console.error(e);
  }
};

// ==================== STUDENT CRUD (ADD / EDIT / DELETE) ====================
window.openStudentModal = function (studentId = null) {
  if (
    !requireTeacherLogin(
      () => window.openStudentModal(studentId),
      studentId ? "กรุณาเข้าสู่ระบบครูก่อนแก้ไขข้อมูลนักเรียน" : "กรุณาเข้าสู่ระบบครูก่อนเพิ่มรายชื่อนักเรียน"
    )
  ) {
    return;
  }
  const modal = document.getElementById("studentModal");
  if (!modal) return;

  const isEdit = Boolean(studentId);
  const st = isEdit ? studentsList.find((s) => s.id === studentId) : null;

  document.getElementById("studentModalTitle").textContent = isEdit
    ? `✏️ แก้ไขข้อมูล: ${st?.shortName || ""}`
    : "➕ เพิ่มรายชื่อนักเรียนใหม่";
  document.getElementById("stdEditId").value = isEdit && st ? st.id : "";

  if (isEdit && st) {
    document.getElementById("stdTitle").value = st.title || "เด็กชาย";
    document.getElementById("stdFirstName").value = st.firstName || "";
    document.getElementById("stdLastName").value = st.lastName || "";
    document.getElementById("stdClassName").value = st.className || activeClassFilter;
    document.getElementById("stdClassNo").value = st.classNo || "";
    document.getElementById("stdDob").value = st.dob || "";
    document.getElementById("stdBirthYear").value = st.birthYear || "";
    document.getElementById("stdCitizenId").value = st.citizenId || "";
    document.getElementById("stdDocType").value = st.docType || "บัตรประจำตัวประชาชน";
  } else {
    const clsStudents = studentsList.filter((s) => s.className === activeClassFilter);
    const maxNo = clsStudents.reduce((m, s) => Math.max(m, Number(s.classNo) || 0), 0);
    const defaultYearByClass = { "อ.2": 2564, "อ.3": 2563, "ป.1": 2562, "ป.2": 2561, "ป.3": 2560, "ป.4": 2559, "ป.5": 2558, "ป.6": 2557 };
    document.getElementById("stdTitle").value = "เด็กชาย";
    document.getElementById("stdFirstName").value = "";
    document.getElementById("stdLastName").value = "";
    document.getElementById("stdClassName").value = activeClassFilter;
    document.getElementById("stdClassNo").value = String(maxNo + 1);
    document.getElementById("stdDob").value = "";
    document.getElementById("stdBirthYear").value = String(defaultYearByClass[activeClassFilter] || 2560);
    document.getElementById("stdCitizenId").value = "";
    document.getElementById("stdDocType").value = "บัตรประจำตัวประชาชน";
  }

  window.updateStudentAgePreview();
  modal.classList.remove("hidden");
  modal.classList.add("flex");
};

window.closeStudentModal = function () {
  const modal = document.getElementById("studentModal");
  if (!modal) return;
  modal.classList.add("hidden");
  modal.classList.remove("flex");
};

window.onStudentDobInput = function () {
  const dob = document.getElementById("stdDob")?.value || "";
  const match = dob.match(/(25\d{2})/);
  if (match) {
    document.getElementById("stdBirthYear").value = match[1];
  }
  window.updateStudentAgePreview();
};

window.updateStudentAgePreview = function () {
  const y = Number(document.getElementById("stdBirthYear")?.value);
  const badge = document.getElementById("stdAgeGroupPreview");
  if (!badge) return;
  const ageGroup = calcMinAgeGroup(y);
  badge.textContent = `เกณฑ์รุ่น ${ageGroup} ปี`;
};

window.saveStudentForm = async function () {
  if (!requireTeacherLogin(null, "กรุณาเข้าสู่ระบบครูก่อนบันทึกข้อมูลนักเรียน")) return;
  const editId = document.getElementById("stdEditId").value.trim();
  const title = document.getElementById("stdTitle").value;
  const firstName = document.getElementById("stdFirstName").value.trim();
  const lastName = document.getElementById("stdLastName").value.trim();
  const className = document.getElementById("stdClassName").value;
  const classNo = document.getElementById("stdClassNo").value.trim() || "1";
  const dob = document.getElementById("stdDob").value.trim() || "-";
  const birthYear = Number(document.getElementById("stdBirthYear").value) || 2560;
  const citizenId = document.getElementById("stdCitizenId").value.trim();
  const docType = document.getElementById("stdDocType").value;

  if (!firstName || !lastName) {
    alert("กรุณากรอกชื่อและนามสกุลนักเรียนให้ครบถ้วนครับ");
    return;
  }

  const gender = title === "เด็กหญิง" ? "หญิง" : "ชาย";
  const shortTitle = title === "เด็กหญิง" ? "ด.ญ." : "ด.ช.";
  const fullName = `${title} ${firstName} ${lastName}`;
  const shortName = `${shortTitle} ${firstName} ${lastName}`;
  const minAgeGroup = calcMinAgeGroup(birthYear);

  const btn = document.getElementById("saveStudentBtn");
  btn.disabled = true;
  btn.textContent = "⏳ กำลังบันทึก...";

  try {
    if (editId) {
      await updateDoc(doc(db, "students", editId), {
        title,
        firstName,
        lastName,
        fullName,
        shortName,
        gender,
        className,
        classNo,
        dob,
        birthYear,
        minAgeGroup,
        citizenId,
        docType
      });
      showToast(`✅ แก้ไขข้อมูล "${shortName}" เรียบร้อยแล้ว`);
    } else {
      const maxOrderNo = studentsList.reduce((m, s) => Math.max(m, Number(s.no) || 0), 0);
      const newId = `std_${Date.now()}`;
      await setDoc(doc(db, "students", newId), {
        id: newId,
        no: maxOrderNo + 1,
        className,
        classNo,
        studentCode: "",
        gender,
        title,
        firstName,
        lastName,
        fullName,
        shortName,
        dob,
        birthYear,
        minAgeGroup,
        citizenId,
        hasPhoto: false,
        hasDoc: false,
        mediaVer: 0,
        photoData: "",
        docData: "",
        docType
      });
      activeClassFilter = className;
      showToast(`✅ เพิ่มนักเรียน "${shortName}" เรียบร้อยแล้ว`);
    }
    closeStudentModal();
  } catch (err) {
    console.error("Save student error:", err);
    alert("เกิดข้อผิดพลาดในการบันทึกข้อมูล กรุณาลองใหม่อีกครั้ง");
  } finally {
    btn.disabled = false;
    btn.textContent = "💾 บันทึกข้อมูลนักเรียน";
  }
};

window.deleteStudent = async function (studentId) {
  if (
    !requireTeacherLogin(
      () => window.deleteStudent(studentId),
      "กรุณาเข้าสู่ระบบครูก่อนลบรายชื่อนักเรียน"
    )
  ) {
    return;
  }
  const st = studentsList.find((s) => s.id === studentId);
  if (!st) return;

  const affectedEvents = eventsList.filter((ev) =>
    (ev.athletes || []).some((a) => a.studentId === studentId)
  );
  const msg =
    affectedEvents.length > 0
      ? `ยืนยันการลบ "${st.fullName}" (ชั้น ${st.className}) หรือไม่?\n\n⚠️ นักเรียนคนนี้ถูกจัดตัวไว้ใน ${affectedEvents.length} รายการแข่ง ระบบจะนำชื่อออกจากรายการแข่งเหล่านั้นด้วย`
      : `ยืนยันการลบรายชื่อ "${st.fullName}" (ชั้น ${st.className}) หรือไม่?`;

  if (!confirm(msg)) return;

  try {
    const batch = writeBatch(db);
    affectedEvents.forEach((ev) => {
      const cleanedAthletes = (ev.athletes || []).filter((a) => a.studentId !== studentId);
      batch.update(doc(db, "events", ev.id), { athletes: cleanedAthletes });
    });
    batch.delete(doc(db, "students", studentId));
    batch.delete(doc(db, "student_media", studentId));
    await batch.commit();
    mediaCache.delete(studentId);
    showToast(`🗑️ ลบ "${st.shortName}" เรียบร้อยแล้ว`);
  } catch (err) {
    console.error("Delete student error:", err);
    alert("เกิดข้อผิดพลาดในการลบ กรุณาลองใหม่อีกครั้ง");
  }
};

// ==================== IMAGE CROPPER, 4-CORNER PERSPECTIVE & COMPRESSION ====================
function solveHomography(srcPts, dstPts) {
  // Solve 8x8 linear system mapping (dstX, dstY) -> (srcX, srcY)
  const A = [];
  for (let i = 0; i < 4; i++) {
    const X = dstPts[i].x;
    const Y = dstPts[i].y;
    const u = srcPts[i].x;
    const v = srcPts[i].y;
    A.push([X, Y, 1, 0, 0, 0, -u * X, -u * Y, u]);
    A.push([0, 0, 0, X, Y, 1, -v * X, -v * Y, v]);
  }

  for (let col = 0; col < 8; col++) {
    let maxRow = col;
    for (let r = col + 1; r < 8; r++) {
      if (Math.abs(A[r][col]) > Math.abs(A[maxRow][col])) maxRow = r;
    }
    const tmp = A[col];
    A[col] = A[maxRow];
    A[maxRow] = tmp;

    if (Math.abs(A[col][col]) < 1e-10) return null;

    for (let r = col + 1; r < 8; r++) {
      const factor = A[r][col] / A[col][col];
      for (let k = col; k < 9; k++) {
        A[r][k] -= factor * A[col][k];
      }
    }
  }

  const h = new Array(8).fill(0);
  for (let i = 7; i >= 0; i--) {
    let sum = A[i][8];
    for (let j = i + 1; j < 8; j++) {
      sum -= A[i][j] * h[j];
    }
    h[i] = sum / A[i][i];
  }
  return h;
}

function renderPerspectiveWarpedCanvas() {
  if (!perspSourceCanvas) return null;
  const sw = perspSourceCanvas.width;
  const sh = perspSourceCanvas.height;
  const srcPts = perspCorners.map((c) => ({ x: c.x * sw, y: c.y * sh }));

  const topW = Math.hypot(srcPts[1].x - srcPts[0].x, srcPts[1].y - srcPts[0].y);
  const botW = Math.hypot(srcPts[2].x - srcPts[3].x, srcPts[2].y - srcPts[3].y);
  const leftH = Math.hypot(srcPts[3].x - srcPts[0].x, srcPts[3].y - srcPts[0].y);
  const rightH = Math.hypot(srcPts[2].x - srcPts[1].x, srcPts[2].y - srcPts[1].y);

  const avgW = Math.max(10, (topW + botW) / 2);
  const avgH = Math.max(10, (leftH + rightH) / 2);

  const aspectMode = document.getElementById("perspAspectSelect")?.value || "auto";
  let targetRatio = avgW / avgH;
  if (aspectMode === "id") targetRatio = 1.586;
  else if (aspectMode === "doc") targetRatio = 1.414;
  else if (aspectMode === "portrait") targetRatio = 3 / 4;

  const isPhoto = currentCropTarget.field === "photoData";
  const maxW = isPhoto ? 420 : 850;
  const maxH = isPhoto ? 560 : 680;

  let outW = maxW;
  let outH = Math.round(outW / targetRatio);
  if (outH > maxH) {
    outH = maxH;
    outW = Math.round(outH * targetRatio);
  }
  outW = Math.max(120, Math.min(maxW, outW));
  outH = Math.max(120, Math.min(maxH, outH));

  const dstPts = [
    { x: 0, y: 0 },
    { x: outW, y: 0 },
    { x: outW, y: outH },
    { x: 0, y: outH }
  ];

  const H = solveHomography(srcPts, dstPts);
  if (!H) return null;

  const srcCtx = perspSourceCanvas.getContext("2d", { willReadFrequently: true });
  const srcData = srcCtx.getImageData(0, 0, sw, sh).data;

  const outCanvas = document.createElement("canvas");
  outCanvas.width = outW;
  outCanvas.height = outH;
  const outCtx = outCanvas.getContext("2d");
  const outImg = outCtx.createImageData(outW, outH);
  const dst = outImg.data;

  const [h0, h1, h2, h3, h4, h5, h6, h7] = H;
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const denom = h6 * x + h7 * y + 1;
      const sx = (h0 * x + h1 * y + h2) / denom;
      const sy = (h3 * x + h4 * y + h5) / denom;

      const dstIdx = (y * outW + x) * 4;
      if (sx < 0 || sx >= sw - 1 || sy < 0 || sy >= sh - 1) {
        dst[dstIdx] = 255;
        dst[dstIdx + 1] = 255;
        dst[dstIdx + 2] = 255;
        dst[dstIdx + 3] = 255;
        continue;
      }

      const x0 = sx | 0;
      const y0 = sy | 0;
      const fx = sx - x0;
      const fy = sy - y0;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const i00 = (y0 * sw + x0) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + sw * 4;
      const i11 = i01 + 4;

      dst[dstIdx] = (srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11) | 0;
      dst[dstIdx + 1] = (srcData[i00 + 1] * w00 + srcData[i10 + 1] * w10 + srcData[i01 + 1] * w01 + srcData[i11 + 1] * w11) | 0;
      dst[dstIdx + 2] = (srcData[i00 + 2] * w00 + srcData[i10 + 2] * w10 + srcData[i01 + 2] * w01 + srcData[i11 + 2] * w11) | 0;
      dst[dstIdx + 3] = 255;
    }
  }

  outCtx.putImageData(outImg, 0, 0);
  return outCanvas;
}

function getPerspTransform(cw, ch) {
  const sw = perspSourceCanvas?.width || 1;
  const sh = perspSourceCanvas?.height || 1;
  // Leave a ~12% margin around the image at 100% zoom so corner pins can easily be dragged past edges
  const baseScale = Math.min((cw * 0.76) / sw, (ch * 0.76) / sh);
  const scale = baseScale * perspZoom;
  const imgW = sw * scale;
  const imgH = sh * scale;
  const imgX = (cw - imgW) / 2 + perspPanX;
  const imgY = (ch - imgH) / 2 + perspPanY;
  return { sw, sh, baseScale, scale, imgW, imgH, imgX, imgY };
}

function updatePerspZoomBadge() {
  const badge = document.getElementById("perspZoomBadge");
  if (badge) {
    badge.textContent = `${Math.round(perspZoom * 100)}%`;
  }
}

function drawPerspCanvas() {
  const canvas = document.getElementById("perspCanvas");
  if (!canvas || !perspSourceCanvas) return;

  const cw = 640;
  const ch = 440;
  if (canvas.width !== cw || canvas.height !== ch) {
    canvas.width = cw;
    canvas.height = ch;
  }

  updatePerspZoomBadge();
  const { sw, sh, scale, imgW, imgH, imgX, imgY } = getPerspTransform(cw, ch);

  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#18181b";
  ctx.fillRect(0, 0, cw, ch);

  // Draw source image at current pan/zoom
  ctx.drawImage(perspSourceCanvas, imgX, imgY, imgW, imgH);

  // Subtle dashed border showing the true source image edges
  ctx.save();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
  ctx.lineWidth = 1;
  ctx.setLineDash([5, 4]);
  ctx.strokeRect(imgX, imgY, imgW, imgH);
  ctx.restore();

  const pts = perspCorners.map((c) => ({ x: imgX + c.x * imgW, y: imgY + c.y * imgH }));

  // Dim region outside the 4-corner polygon across the entire viewport
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, cw, ch);
  ctx.moveTo(pts[0].x, pts[0].y);
  ctx.lineTo(pts[1].x, pts[1].y);
  ctx.lineTo(pts[2].x, pts[2].y);
  ctx.lineTo(pts[3].x, pts[3].y);
  ctx.closePath();
  ctx.fillStyle = "rgba(0, 0, 0, 0.48)";
  ctx.fill("evenodd");
  ctx.restore();

  // Subtle 3x3 alignment grid lines
  ctx.save();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.45)";
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 3]);
  for (const t of [1 / 3, 2 / 3]) {
    const topX = pts[0].x + (pts[1].x - pts[0].x) * t;
    const topY = pts[0].y + (pts[1].y - pts[0].y) * t;
    const botX = pts[3].x + (pts[2].x - pts[3].x) * t;
    const botY = pts[3].y + (pts[2].y - pts[3].y) * t;
    ctx.beginPath();
    ctx.moveTo(topX, topY);
    ctx.lineTo(botX, botY);
    ctx.stroke();

    const leftX = pts[0].x + (pts[3].x - pts[0].x) * t;
    const leftY = pts[0].y + (pts[3].y - pts[0].y) * t;
    const rightX = pts[1].x + (pts[2].x - pts[1].x) * t;
    const rightY = pts[1].y + (pts[2].y - pts[1].y) * t;
    ctx.beginPath();
    ctx.moveTo(leftX, leftY);
    ctx.lineTo(rightX, rightY);
    ctx.stroke();
  }
  ctx.restore();

  // Orange polygon outline
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  ctx.lineTo(pts[1].x, pts[1].y);
  ctx.lineTo(pts[2].x, pts[2].y);
  ctx.lineTo(pts[3].x, pts[3].y);
  ctx.closePath();
  ctx.strokeStyle = "#f97316";
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.restore();

  // 4 draggable corner handles (clamped visually only if wildly offscreen? Keep true pos so user sees edge alignment)
  pts.forEach((p, idx) => {
    const isActive = idx === perspDraggingIdx;
    const r = isActive ? 14 : 11;
    ctx.save();
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fillStyle = isActive ? "#ea580c" : "rgba(234, 88, 12, 0.92)";
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();

    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 11px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(idx + 1), p.x, p.y);
    ctx.restore();
  });

  // Magnifier loupe while dragging a corner
  if (perspDraggingIdx >= 0 && perspDraggingIdx < 4) {
    const corner = perspCorners[perspDraggingIdx];
    const pCanvas = pts[perspDraggingIdx];
    const loupeR = 46;
    const pad = 12;
    const lx = pCanvas.x < cw / 2 ? cw - loupeR - pad : loupeR + pad;
    const ly = loupeR + pad;

    const srcX = corner.x * sw;
    const srcY = corner.y * sh;
    const sampleHalf = loupeR / (2.2 * Math.max(0.15, scale));

    ctx.save();
    ctx.beginPath();
    ctx.arc(lx, ly, loupeR, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = "#27272a";
    ctx.fillRect(lx - loupeR, ly - loupeR, loupeR * 2, loupeR * 2);

    // Draw image portion safely even when sampling past edges
    const srcLeft = srcX - sampleHalf;
    const srcTop = srcY - sampleHalf;
    const srcSize = sampleHalf * 2;
    const drawX = lx - loupeR + (-Math.min(0, srcLeft) / srcSize) * (loupeR * 2);
    const drawY = ly - loupeR + (-Math.min(0, srcTop) / srcSize) * (loupeR * 2);
    const sx0 = Math.max(0, srcLeft);
    const sy0 = Math.max(0, srcTop);
    const sx1 = Math.min(sw, srcLeft + srcSize);
    const sy1 = Math.min(sh, srcTop + srcSize);
    if (sx1 > sx0 && sy1 > sy0) {
      const subW = ((sx1 - sx0) / srcSize) * (loupeR * 2);
      const subH = ((sy1 - sy0) / srcSize) * (loupeR * 2);
      ctx.drawImage(perspSourceCanvas, sx0, sy0, sx1 - sx0, sy1 - sy0, drawX, drawY, subW, subH);
    }

    ctx.strokeStyle = "#f97316";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(lx - 14, ly);
    ctx.lineTo(lx + 14, ly);
    ctx.moveTo(lx, ly - 14);
    ctx.lineTo(lx, ly + 14);
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.arc(lx, ly, loupeR, 0, Math.PI * 2);
    ctx.strokeStyle = "#f97316";
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.restore();
  }
}

function bindPerspCanvasEvents() {
  if (perspEventsBound) return;
  const canvas = document.getElementById("perspCanvas");
  if (!canvas) return;
  perspEventsBound = true;

  const clientToCanvas = (clientX, clientY) => {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(1, rect.width);
    const scaleY = canvas.height / Math.max(1, rect.height);
    return {
      cx: (clientX - rect.left) * scaleX,
      cy: (clientY - rect.top) * scaleY,
      rect
    };
  };

  canvas.addEventListener("pointerdown", (e) => {
    const pt = clientToCanvas(e.clientX, e.clientY);
    perspActivePointers.set(e.pointerId, { cx: pt.cx, cy: pt.cy });
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unavailable
    }

    // Two-finger pinch-to-zoom on touch screens
    if (perspActivePointers.size === 2) {
      perspDraggingIdx = -1;
      perspPanning = false;
      const [p1, p2] = Array.from(perspActivePointers.values());
      const dist = Math.max(10, Math.hypot(p2.cx - p1.cx, p2.cy - p1.cy));
      const midX = (p1.cx + p2.cx) / 2;
      const midY = (p1.cy + p2.cy) / 2;
      perspPinchStart = {
        dist,
        midX,
        midY,
        zoom: perspZoom,
        panX: perspPanX,
        panY: perspPanY
      };
      return;
    }

    if (perspActivePointers.size > 2) return;

    const { imgW, imgH, imgX, imgY } = getPerspTransform(canvas.width, canvas.height);
    let bestIdx = -1;
    let bestDist = 36;
    perspCorners.forEach((c, idx) => {
      const hx = imgX + c.x * imgW;
      const hy = imgY + c.y * imgH;
      const d = Math.hypot(pt.cx - hx, pt.cy - hy);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = idx;
      }
    });

    if (bestIdx >= 0) {
      perspDraggingIdx = bestIdx;
      perspPanning = false;
      canvas.style.cursor = "crosshair";
      drawPerspCanvas();
    } else {
      perspPanning = true;
      perspPanStart = { x: pt.cx, y: pt.cy, panX: perspPanX, panY: perspPanY };
      canvas.style.cursor = "grabbing";
    }
  });

  canvas.addEventListener("pointermove", (e) => {
    const pt = clientToCanvas(e.clientX, e.clientY);
    if (perspActivePointers.has(e.pointerId)) {
      perspActivePointers.set(e.pointerId, { cx: pt.cx, cy: pt.cy });
    }

    if (perspActivePointers.size === 2 && perspPinchStart) {
      const [p1, p2] = Array.from(perspActivePointers.values());
      const newDist = Math.max(10, Math.hypot(p2.cx - p1.cx, p2.cy - p1.cy));
      const newMidX = (p1.cx + p2.cx) / 2;
      const newMidY = (p1.cy + p2.cy) / 2;
      const ratio = newDist / perspPinchStart.dist;
      const nextZoom = Math.max(0.5, Math.min(4.0, perspPinchStart.zoom * ratio));
      const actualRatio = nextZoom / perspPinchStart.zoom;

      const cx = canvas.width / 2;
      const cy = canvas.height / 2;
      perspZoom = nextZoom;
      perspPanX =
        newMidX - cx - (perspPinchStart.midX - cx - perspPinchStart.panX) * actualRatio;
      perspPanY =
        newMidY - cy - (perspPinchStart.midY - cy - perspPinchStart.panY) * actualRatio;
      drawPerspCanvas();
      return;
    }

    if (perspDraggingIdx >= 0) {
      const { imgW, imgH, imgX, imgY } = getPerspTransform(canvas.width, canvas.height);
      const nx = (pt.cx - imgX) / Math.max(1, imgW);
      const ny = (pt.cy - imgY) / Math.max(1, imgH);
      // Allow dragging well beyond image corners (-0.35 to 1.35)
      perspCorners[perspDraggingIdx] = {
        x: Math.max(-0.35, Math.min(1.35, nx)),
        y: Math.max(-0.35, Math.min(1.35, ny))
      };
      drawPerspCanvas();
    } else if (perspPanning) {
      perspPanX = perspPanStart.panX + (pt.cx - perspPanStart.x);
      perspPanY = perspPanStart.panY + (pt.cy - perspPanStart.y);
      drawPerspCanvas();
    }
  });

  const endDrag = (e) => {
    perspActivePointers.delete(e.pointerId);
    if (perspActivePointers.size < 2) {
      perspPinchStart = null;
    }
    if (perspDraggingIdx >= 0 || perspPanning) {
      perspDraggingIdx = -1;
      perspPanning = false;
      canvas.style.cursor = "grab";
      drawPerspCanvas();
    }
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);

  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      if (!perspSourceCanvas) return;
      const pt = clientToCanvas(e.clientX, e.clientY);
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      const nextZoom = Math.max(0.5, Math.min(4.0, perspZoom * factor));
      const ratio = nextZoom / perspZoom;
      const cx = canvas.width / 2;
      const cy = canvas.height / 2;
      perspPanX = pt.cx - cx - (pt.cx - cx - perspPanX) * ratio;
      perspPanY = pt.cy - cy - (pt.cy - cy - perspPanY) * ratio;
      perspZoom = nextZoom;
      drawPerspCanvas();
    },
    { passive: false }
  );
}

window.zoomPersp = function (delta) {
  const next = Math.max(0.5, Math.min(4.0, Math.round((perspZoom + delta) * 100) / 100));
  const ratio = next / Math.max(0.01, perspZoom);
  perspZoom = next;
  perspPanX *= ratio;
  perspPanY *= ratio;
  drawPerspCanvas();
};

window.resetPerspView = function () {
  perspZoom = 1;
  perspPanX = 0;
  perspPanY = 0;
  drawPerspCanvas();
};

function initPerspFromImageSrc(imgSrc) {
  const img = new Image();
  img.onload = function () {
    const maxDim = 1400;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));

    const srcCanvas = document.createElement("canvas");
    srcCanvas.width = w;
    srcCanvas.height = h;
    const ctx = srcCanvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    perspSourceCanvas = srcCanvas;

    if (activeCropMode === "perspective") {
      drawPerspCanvas();
    }
  };
  img.src = imgSrc;
}

window.resetPerspCorners = function () {
  perspCorners = [
    { x: 0.08, y: 0.08 },
    { x: 0.92, y: 0.08 },
    { x: 0.92, y: 0.92 },
    { x: 0.08, y: 0.92 }
  ];
  perspZoom = 1;
  perspPanX = 0;
  perspPanY = 0;
  window.togglePerspPreview(false);
  drawPerspCanvas();
};

window.rotatePerspSource = function (deg) {
  if (!perspSourceCanvas) return;
  const oldC = perspSourceCanvas;
  const newC = document.createElement("canvas");
  const isRightAngle = Math.abs(deg) % 180 === 90;
  newC.width = isRightAngle ? oldC.height : oldC.width;
  newC.height = isRightAngle ? oldC.width : oldC.height;

  const ctx = newC.getContext("2d");
  ctx.translate(newC.width / 2, newC.height / 2);
  ctx.rotate((deg * Math.PI) / 180);
  ctx.drawImage(oldC, -oldC.width / 2, -oldC.height / 2);
  perspSourceCanvas = newC;

  perspZoom = 1;
  perspPanX = 0;
  perspPanY = 0;
  window.resetPerspCorners();
};

window.onPerspAspectChange = function () {
  if (perspPreviewVisible) {
    window.togglePerspPreview(true);
  }
};

window.togglePerspPreview = function (forceState) {
  const nextState = typeof forceState === "boolean" ? forceState : !perspPreviewVisible;
  perspPreviewVisible = nextState;

  const stageWrap = document.getElementById("perspStageWrap");
  const prevWrap = document.getElementById("perspPreviewWrap");
  const btn = document.getElementById("perspPreviewBtn");

  if (perspPreviewVisible) {
    const warped = renderPerspectiveWarpedCanvas();
    if (!warped) {
      alert("ตำแหน่งมุมซ้อนทับหรือไขว้กัน กรุณาลากมุมทั้ง 4 ให้เป็นรูปสี่เหลี่ยมแล้วลองใหม่ครับ");
      perspPreviewVisible = false;
      return;
    }
    document.getElementById("perspPreviewImg").src = warped.toDataURL("image/jpeg", 0.85);
    stageWrap?.classList.add("hidden");
    prevWrap?.classList.remove("hidden");
    if (btn) btn.textContent = "📐 กลับไปแก้ 4 มุม";
  } else {
    prevWrap?.classList.add("hidden");
    if (activeCropMode === "perspective") stageWrap?.classList.remove("hidden");
    if (btn) btn.textContent = "👁️ ดูภาพหลังดึงตรง";
  }
};

function getRectAspectForTarget() {
  if (currentCropTarget.field === "photoData") return 3 / 4;
  const std = studentsList.find((s) => s.id === currentCropTarget.studentId);
  return std?.docType === "บัตรประจำตัวประชาชน" ? 1.586 : 1.414;
}

function initRectCropper() {
  const imgEl = document.getElementById("cropImagePreview");
  if (!imgEl || !currentCropRawSrc) return;
  imgEl.src = currentCropRawSrc;
  if (cropperInstance) cropperInstance.destroy();
  cropperInstance = new Cropper(imgEl, {
    aspectRatio: getRectAspectForTarget(),
    viewMode: 0,
    autoCropArea: 0.92,
    responsive: true
  });
}

window.setCropMode = function (mode) {
  activeCropMode = mode === "perspective" ? "perspective" : "rect";
  perspPreviewVisible = false;

  const isPersp = activeCropMode === "perspective";
  const bPersp = document.getElementById("cropModeBtnPersp");
  const bRect = document.getElementById("cropModeBtnRect");

  if (bPersp && bRect) {
    bPersp.className = `px-3 py-1 rounded-lg text-xs font-bold transition ${
      isPersp ? "bg-orange-600 text-white shadow-sm" : "bg-white border border-zinc-300 text-zinc-700 hover:bg-zinc-50"
    }`;
    bRect.className = `px-3 py-1 rounded-lg text-xs font-bold transition ${
      !isPersp ? "bg-orange-600 text-white shadow-sm" : "bg-white border border-zinc-300 text-zinc-700 hover:bg-zinc-50"
    }`;
  }

  document.getElementById("perspStageWrap")?.classList.toggle("hidden", !isPersp);
  document.getElementById("perspPreviewWrap")?.classList.add("hidden");
  document.getElementById("rectStageWrap")?.classList.toggle("hidden", isPersp);
  document.getElementById("perspToolbar")?.classList.toggle("hidden", !isPersp);
  document.getElementById("rectToolbar")?.classList.toggle("hidden", isPersp);

  const prevBtn = document.getElementById("perspPreviewBtn");
  if (prevBtn) prevBtn.textContent = "👁️ ดูภาพหลังดึงตรง";

  if (isPersp) {
    bindPerspCanvasEvents();
    drawPerspCanvas();
  } else {
    initRectCropper();
  }
};

function openCropperWithSrc(imgSrc, studentId, field) {
  const std = studentsList.find((s) => s.id === studentId);
  currentCropTarget = { studentId, field };
  currentCropRawSrc = imgSrc;
  cropperScaleX = 1;
  perspSourceCanvas = null;
  perspZoom = 1;
  perspPanX = 0;
  perspPanY = 0;
  perspPanning = false;
  perspPinchStart = null;
  perspPreviewVisible = false;
  perspCorners = [
    { x: 0.08, y: 0.08 },
    { x: 0.92, y: 0.08 },
    { x: 0.92, y: 0.92 },
    { x: 0.08, y: 0.92 }
  ];

  const perspSelect = document.getElementById("perspAspectSelect");
  if (field === "photoData") {
    document.getElementById("cropModalTitle").textContent = `✂️ ครอปรูปถ่ายหน้าตรง: ${std?.shortName || ""}`;
    document.getElementById("cropModalSubtitle").textContent = "ล็อกสัดส่วนมาตรฐาน 3:4 หรือสลับไปดึง 4 มุมได้";
    if (perspSelect) perspSelect.value = "portrait";
  } else {
    const docType = std?.docType || "บัตรประจำตัวประชาชน";
    document.getElementById("cropModalTitle").textContent = `📐 แก้ภาพเอียง & ครอป (${docType}): ${std?.shortName || ""}`;
    document.getElementById("cropModalSubtitle").textContent = "ลากหมุด 4 มุมให้ตรงขอบเอกสาร แล้วกดบันทึกหรือสลับเป็นครอปสี่เหลี่ยมได้";
    if (perspSelect) perspSelect.value = docType === "บัตรประจำตัวประชาชน" ? "id" : "auto";
  }

  const modal = document.getElementById("cropModal");
  modal.classList.remove("hidden");
  modal.classList.add("flex");

  initPerspFromImageSrc(imgSrc);
  window.setCropMode(field === "docData" ? "perspective" : "rect");
}

window.handleFileSelect = function (event, studentId, field) {
  const file = event.target.files[0];
  if (!file) return;
  event.target.value = "";
  if (!requireTeacherLogin(null, "กรุณาเข้าสู่ระบบครูก่อนอัปโหลดรูปและหลักฐาน")) return;

  const reader = new FileReader();
  reader.onload = function (e) {
    openCropperWithSrc(e.target.result, studentId, field);
  };
  reader.readAsDataURL(file);
};

window.openRecropModal = async function (studentId, field) {
  if (
    !requireTeacherLogin(
      () => window.openRecropModal(studentId, field),
      "กรุณาเข้าสู่ระบบครูก่อนแก้ไขหรือครอปภาพ"
    )
  ) {
    return;
  }
  const std = studentsList.find((s) => s.id === studentId);
  const hasIt = field === "photoData" ? hasStudentPhoto(std) : hasStudentDoc(std);
  if (!std || !hasIt) {
    showToast("ยังไม่มีภาพให้แก้ไข กรุณาอัปโหลดภาพก่อนครับ");
    return;
  }
  let src = field === "photoData" ? getStudentPhoto(std) : getStudentDoc(std);
  if (!src) {
    showToast("⏳ กำลังโหลดภาพต้นฉบับ...");
    await ensureMediaLoaded([studentId]);
    src = field === "photoData" ? getStudentPhoto(std) : getStudentDoc(std);
  }
  if (!src) {
    showToast("ไม่พบข้อมูลภาพ กรุณาอัปโหลดใหม่ครับ");
    return;
  }
  openCropperWithSrc(src, studentId, field);
};

window.clearStudentImage = async function (studentId, field) {
  if (
    !requireTeacherLogin(
      () => window.clearStudentImage(studentId, field),
      "กรุณาเข้าสู่ระบบครูก่อนลบภาพหรือหลักฐาน"
    )
  ) {
    return;
  }
  const std = studentsList.find((s) => s.id === studentId);
  const label = field === "photoData" ? "รูปถ่ายหน้าตรง" : "รูปหลักฐาน";
  if (!confirm(`ต้องการลบ${label}ของ "${std?.shortName || ""}" หรือไม่?`)) return;
  try {
    const flagKey = field === "photoData" ? "hasPhoto" : "hasDoc";
    const newVer = Date.now();
    await setDoc(doc(db, "student_media", studentId), { [field]: "" }, { merge: true });
    await updateDoc(doc(db, "students", studentId), { [flagKey]: false, [field]: "", mediaVer: newVer });

    const cached = mediaCache.get(studentId) || { photoData: "", docData: "" };
    cached[field] = "";
    cached.mediaVer = newVer;
    mediaCache.set(studentId, cached);

    showToast(`🗑️ ลบ${label}เรียบร้อยแล้ว`);
  } catch (err) {
    console.error("Clear image error:", err);
  }
};

window.rotateCropper = function (deg) {
  if (cropperInstance) cropperInstance.rotate(deg);
};

window.flipCropperX = function () {
  if (!cropperInstance) return;
  cropperScaleX = cropperScaleX === 1 ? -1 : 1;
  cropperInstance.scaleX(cropperScaleX);
};

window.zoomCropper = function (delta) {
  if (cropperInstance) cropperInstance.zoom(delta);
};

window.resetCropper = function () {
  if (!cropperInstance) return;
  cropperScaleX = 1;
  cropperInstance.reset();
};

window.setCropAspect = function (mode) {
  if (!cropperInstance) return;
  if (mode === "portrait") cropperInstance.setAspectRatio(3 / 4);
  else if (mode === "id") cropperInstance.setAspectRatio(1.586);
  else if (mode === "doc") cropperInstance.setAspectRatio(1.414);
  else cropperInstance.setAspectRatio(NaN);
};

window.closeCropModal = function () {
  const modal = document.getElementById("cropModal");
  modal.classList.add("hidden");
  modal.classList.remove("flex");
  perspDraggingIdx = -1;
  perspPreviewVisible = false;
  if (cropperInstance) {
    cropperInstance.destroy();
    cropperInstance = null;
  }
};

window.saveCroppedImage = async function () {
  if (!requireTeacherLogin(null, "กรุณาเข้าสู่ระบบครูก่อนบันทึกรูปภาพ")) return;
  const btn = document.getElementById("saveCropBtn");
  btn.disabled = true;
  btn.textContent = "⏳ กำลังบีบอัดและบันทึก...";

  try {
    let canvas = null;
    if (activeCropMode === "perspective") {
      canvas = renderPerspectiveWarpedCanvas();
      if (!canvas) {
        alert("กรุณารอภาพโหลดให้เสร็จหรือปรับมุมทั้ง 4 ไม่ให้ทับกันแล้วลองใหม่ครับ");
        return;
      }
    } else {
      if (!cropperInstance) return;
      const isPhoto = currentCropTarget.field === "photoData";
      const maxW = isPhoto ? 420 : 850;
      const maxH = isPhoto ? 560 : 680;
      canvas = cropperInstance.getCroppedCanvas({
        maxWidth: maxW,
        maxHeight: maxH,
        fillColor: "#ffffff",
        imageSmoothingEnabled: true,
        imageSmoothingQuality: "high"
      });
    }

    const compressedBase64 = canvas.toDataURL("image/jpeg", 0.78);
    const sid = currentCropTarget.studentId;
    const field = currentCropTarget.field;
    const flagKey = field === "photoData" ? "hasPhoto" : "hasDoc";
    const newVer = Date.now();

    // Ensure any other field's inline/cached image is preserved when creating student_media for the first time
    const std = studentsList.find((s) => s.id === sid);
    const mediaPayload = { [field]: compressedBase64 };
    const existingCached = mediaCache.get(sid);
    const otherField = field === "photoData" ? "docData" : "photoData";
    const otherInline = existingCached?.[otherField] || std?.[otherField] || "";
    if (otherInline) mediaPayload[otherField] = otherInline;

    await setDoc(doc(db, "student_media", sid), mediaPayload, { merge: true });
    await updateDoc(doc(db, "students", sid), {
      [flagKey]: true,
      [field]: "",
      mediaVer: newVer
    });

    const nextCache = {
      photoData: field === "photoData" ? compressedBase64 : otherInline,
      docData: field === "docData" ? compressedBase64 : otherInline,
      mediaVer: newVer
    };
    mediaCache.set(sid, nextCache);

    showToast("✅ บันทึกรูปภาพเรียบร้อยแล้ว!");
    closeCropModal();
  } catch (err) {
    console.error("Save crop error:", err);
    alert("เกิดข้อผิดพลาดในการบันทึก กรุณาลองใหม่อีกครั้ง");
  } finally {
    btn.disabled = false;
    btn.textContent = "💾 บันทึกรูปลงระบบ";
  }
};

// ==================== TAB 2: LINEUP BUILDER (COLLABORATIVE) ====================
function renderLineupTab() {
  const assignedCount = eventsList.filter((e) => (e.athletes || []).some((a) => a.studentId)).length;
  const badge = document.getElementById("lineupProgressBadge");
  if (badge) badge.textContent = `จัดตัวแล้ว ${assignedCount} / ${eventsList.length} รายการ`;
  renderEventsList();
}

window.setEventAgeFilter = function (age) {
  activeEventAgeFilter = age;
  document.querySelectorAll(".ev-age-btn").forEach((b) => {
    const match = String(b.dataset.age) === String(age);
    b.className = `ev-age-btn px-3 py-1.5 rounded-lg text-sm font-semibold ${
      match ? "bg-orange-600 text-white" : "bg-zinc-100 text-zinc-700 hover:bg-zinc-200"
    }`;
  });
  renderEventsList();
};

window.renderEventsList = function () {
  const search = (document.getElementById("eventSearchInput")?.value || "").trim().toLowerCase();
  const statusFilter = document.getElementById("eventStatusFilter")?.value || "all";

  const filtered = eventsList.filter((ev) => {
    if (activeEventAgeFilter !== "all" && Number(ev.ageGroup) !== Number(activeEventAgeFilter)) return false;
    if (search && !ev.name.toLowerCase().includes(search)) return false;
    const assignedCnt = (ev.athletes || []).filter((a) => a.studentId).length;
    if (statusFilter === "pending" && assignedCnt >= ev.mainSlots) return false;
    if (statusFilter === "done" && assignedCnt < ev.mainSlots) return false;
    return true;
  });

  const container = document.getElementById("eventsListContainer");
  if (!container) return;

  container.innerHTML = filtered
    .map((ev) => {
      const assigned = (ev.athletes || []).filter((a) => a.studentId);
      const isComplete = assigned.length >= ev.mainSlots;
      const isHighChance = ev.totalTeams <= 5;
      const slotsDesc = ev.category === "วิ่งผลัด" ? `ตัวจริง ${ev.mainSlots} ไม้` : "ตัวจริง 1 คน";

      const assignedBadges = assigned
        .map((a) => {
          const st = studentsList.find((s) => s.id === a.studentId);
          return `<span class="inline-block bg-orange-50 text-orange-900 border border-orange-200 text-xs px-2 py-0.5 rounded">${escapeHtml(a.slotLabel)}: ${escapeHtml(st ? st.shortName : "-")}</span>`;
        })
        .join(" ");

      const updatedTag = ev.updatedBy
        ? `<div class="text-[11px] text-zinc-500 mt-1">✍️ จัดล่าสุดโดย: <strong class="text-zinc-700">${escapeHtml(ev.updatedBy)}</strong> ${ev.updatedAt ? `(${escapeHtml(ev.updatedAt)})` : ""}</div>`
        : "";

      return `
      <div class="bg-white rounded-xl border ${isComplete ? "border-emerald-300" : "border-zinc-200"} p-3.5 shadow-sm flex flex-col justify-between gap-2.5">
        <div>
          <div class="flex justify-between items-start gap-2">
            <span class="text-xs font-bold px-2 py-0.5 rounded bg-zinc-700 text-white">รุ่น ${ev.ageGroup} ปี • ${escapeHtml(ev.category)}</span>
            <span class="text-xs font-bold px-2 py-0.5 rounded ${isHighChance ? "bg-amber-100 text-amber-800" : "bg-zinc-100 text-zinc-700"}">
              ${escapeHtml(ev.group)} | ช่อง ${escapeHtml(ev.lane)} (${ev.totalTeams} ทีม${isHighChance ? " ⭐" : ""})
            </span>
          </div>
          <h3 class="font-bold text-zinc-900 text-base mt-1.5">${ev.no}. ${escapeHtml(ev.name)}</h3>
          <p class="text-xs text-zinc-500 mt-0.5">คู่แข่ง: ${escapeHtml(ev.competitors || "-")}</p>
          <div class="mt-2 flex flex-wrap gap-1">
            ${assignedBadges || `<span class="text-xs text-zinc-400 italic">ยังไม่ได้จัดตัวนักกีฬา (${slotsDesc})</span>`}
          </div>
          ${updatedTag}
        </div>

        <button onclick="openLineupModal('${ev.id}')" class="w-full py-1.5 rounded-lg text-sm font-bold ${
          isComplete
            ? "bg-emerald-50 text-emerald-800 border border-emerald-300 hover:bg-emerald-100"
            : "bg-orange-600 text-white hover:bg-orange-700"
        }">
          ${
            isComplete
              ? ev.category === "วิ่งผลัด"
                ? "🔄 แก้ไข / สลับไม้วิ่งผลัด"
                : "✏️ แก้ไข / ช่วยปรับรายชื่อ"
              : "➕ จัดตัวนักกีฬาลงรายการนี้"
          }
        </button>
      </div>
    `;
    })
    .join("");
};

// ==================== LINEUP MODAL (FLEXIBLE AGE/CLASS + QUICK-TAP) ====================
window.openLineupModal = function (eventId) {
  if (
    !requireTeacherLogin(
      () => window.openLineupModal(eventId),
      "กรุณาเข้าสู่ระบบครูก่อนจัดตัวนักกีฬา"
    )
  ) {
    return;
  }
  const ev = eventsList.find((e) => e.id === eventId);
  if (!ev) return;

  currentEditingEvent = ev;
  document.getElementById("lineupModalTitle").textContent = `${ev.no}. ${ev.name}`;
  document.getElementById("lineupModalMeta").textContent =
    `${ev.group} • ช่องวิ่งที่ ${ev.lane} • คู่แข่ง ${ev.totalTeams} ทีม${ev.updatedBy ? ` • จัดล่าสุดโดย ${ev.updatedBy}` : ""}`;
  document.getElementById("lineupModalEditorHint").textContent = `บันทึกในชื่อ: ${getCurrentTeacherName()}`;

  const slots = [];
  if (ev.mainSlots === 1) {
    slots.push({ slotLabel: "ตัวจริง", studentId: "" });
    slots.push({ slotLabel: "สำรอง 1", studentId: "" });
  } else {
    for (let i = 1; i <= ev.mainSlots; i++) {
      slots.push({ slotLabel: `ไม้ ${i}`, studentId: "" });
    }
    for (let r = 1; r <= ev.reserveSlots; r++) {
      slots.push({ slotLabel: `สำรอง ${r}`, studentId: "" });
    }
  }

  (ev.athletes || []).forEach((saved) => {
    let target = slots.find((s) => s.slotLabel === saved.slotLabel);
    if (!target) {
      target = { slotLabel: saved.slotLabel, studentId: "" };
      slots.push(target);
    }
    target.studentId = saved.studentId;
  });
  tempAthletes = slots;
  const firstEmpty = tempAthletes.findIndex((s) => !s.studentId);
  selectedTargetSlotIdx = firstEmpty >= 0 ? firstEmpty : 0;

  const isRelay = ev.category === "วิ่งผลัด" || ev.mainSlots > 1;
  document.getElementById("relayHelperTip")?.classList.toggle("hidden", !isRelay);
  document.getElementById("addReserveSlotBtn")?.classList.toggle("hidden", !isRelay);

  allowedClassesInModal = new Set();
  if (ev.ageGroup === 6) {
    ["อ.2", "อ.3", "ป.1"].forEach((c) => allowedClassesInModal.add(c));
  } else if (ev.ageGroup === 8) {
    ["อ.3", "ป.1", "ป.2", "ป.3"].forEach((c) => allowedClassesInModal.add(c));
  } else if (ev.ageGroup === 10) {
    ["ป.2", "ป.3", "ป.4", "ป.5"].forEach((c) => allowedClassesInModal.add(c));
  } else {
    ["ป.4", "ป.5", "ป.6"].forEach((c) => allowedClassesInModal.add(c));
  }

  document.getElementById("lineupGenderFilter").value = ev.gender === "รวม" ? "all" : "match";
  document.getElementById("candidateSearchInput").value = "";

  renderLineupClassCheckboxes();
  renderLineupSlots();
  renderLineupCandidates();

  const modal = document.getElementById("lineupModal");
  modal.classList.remove("hidden");
  modal.classList.add("flex");

  const assignedIds = (ev.athletes || []).map((a) => a.studentId).filter(Boolean);
  const candidateIds = studentsList.filter((s) => allowedClassesInModal.has(s.className)).map((s) => s.id);
  ensureMediaLoaded([...assignedIds, ...candidateIds], {
    onBatchDone: () => {
      if (currentEditingEvent && currentEditingEvent.id === ev.id) {
        renderLineupSlots();
        renderLineupCandidates();
      }
    }
  });
};

window.closeLineupModal = function () {
  const modal = document.getElementById("lineupModal");
  modal.classList.add("hidden");
  modal.classList.remove("flex");
  currentEditingEvent = null;
};

function renderLineupClassCheckboxes() {
  const container = document.getElementById("lineupClassCheckboxes");
  container.innerHTML = ALL_CLASSES.map((cls) => {
    const checked = allowedClassesInModal.has(cls) ? "checked" : "";
    return `
      <label class="inline-flex items-center gap-1 bg-white border border-orange-200 px-2 py-1 rounded cursor-pointer font-semibold text-zinc-700">
        <input type="checkbox" ${checked} onchange="toggleClassInModal('${cls}', this.checked)" class="rounded text-orange-600">
        <span>${cls}</span>
      </label>
    `;
  }).join("");
}

window.toggleClassInModal = function (cls, isChecked) {
  if (isChecked) allowedClassesInModal.add(cls);
  else allowedClassesInModal.delete(cls);
  renderLineupCandidates();
  if (isChecked) {
    const clsIds = studentsList.filter((s) => s.className === cls).map((s) => s.id);
    ensureMediaLoaded(clsIds, {
      onBatchDone: () => {
        if (currentEditingEvent) renderLineupCandidates();
      }
    });
  }
};

window.selectTargetSlot = function (idx) {
  selectedTargetSlotIdx = idx;
  renderLineupSlots();
};

window.swapAthleteSlots = function (fromIdx, toIdx) {
  if (fromIdx === toIdx || toIdx < 0 || toIdx >= tempAthletes.length) return;
  const tmpId = tempAthletes[fromIdx].studentId;
  tempAthletes[fromIdx].studentId = tempAthletes[toIdx].studentId;
  tempAthletes[toIdx].studentId = tmpId;
  selectedTargetSlotIdx = toIdx;
  renderLineupSlots();
  renderLineupCandidates();
  showToast(`สลับ "${tempAthletes[fromIdx].slotLabel}" ↔ "${tempAthletes[toIdx].slotLabel}" แล้ว`);
};

window.addReserveSlot = function () {
  const reserveNums = tempAthletes
    .filter((s) => s.slotLabel.startsWith("สำรอง"))
    .map((s) => Number(s.slotLabel.replace(/\D/g, "")) || 0);
  const nextNum = reserveNums.length > 0 ? Math.max(...reserveNums) + 1 : 1;
  tempAthletes.push({ slotLabel: `สำรอง ${nextNum}`, studentId: "" });
  selectedTargetSlotIdx = tempAthletes.length - 1;
  renderLineupSlots();
};

function renderLineupSlots() {
  const container = document.getElementById("lineupSlotsList");
  const showReorder = tempAthletes.length > 1;

  container.innerHTML = tempAthletes
    .map((slot, idx) => {
      const st = studentsList.find((s) => s.id === slot.studentId);
      const isReserve = slot.slotLabel.includes("สำรอง");
      const isTargeted = idx === selectedTargetSlotIdx;

      const swapOptions = tempAthletes
        .map((opt, optIdx) => `<option value="${optIdx}" ${optIdx === idx ? "selected" : ""}>${escapeHtml(opt.slotLabel)}</option>`)
        .join("");

      return `
      <div onclick="selectTargetSlot(${idx})"
        class="flex flex-wrap items-center justify-between gap-2 border rounded-xl p-2 cursor-pointer transition ${
          isTargeted ? "ring-2 ring-orange-500 " : ""
        }${
          st
            ? "bg-orange-50 border-orange-300"
            : isReserve
            ? "bg-amber-50/40 border-dashed border-amber-300 hover:border-orange-400"
            : "bg-zinc-50 border-dashed border-zinc-300 hover:border-orange-400"
        }">
        <div class="flex items-center gap-2 min-w-0 flex-1">
          <span class="text-xs font-bold px-2 py-1 rounded flex-shrink-0 ${
            isTargeted ? "bg-orange-600 text-white" : isReserve ? "bg-amber-200 text-amber-900" : "bg-zinc-700 text-white"
          }">
            ${escapeHtml(slot.slotLabel)}
          </span>
          ${
            st
              ? (() => {
                  const pSrc = getStudentPhoto(st);
                  return `<div class="flex items-center gap-2 min-w-0">
                    ${pSrc ? `<img src="${pSrc}" class="w-8 h-10 object-cover rounded border flex-shrink-0">` : ""}
                    <div class="min-w-0">
                      <div class="font-bold text-sm text-zinc-900 truncate">${escapeHtml(st.shortName)}</div>
                      <div class="text-[11px] text-zinc-500 truncate">ชั้น ${escapeHtml(st.className)} • เกิด ${escapeHtml(st.dob)}</div>
                    </div>
                   </div>`;
                })()
              : `<span class="text-xs ${isTargeted ? "text-orange-700 font-semibold" : "text-zinc-400"}">
                  ${isTargeted ? "🎯 กำลังเลือกช่องนี้ — จิ้มชื่อนักเรียนทางขวา..." : "คลิกช่องนี้หรือเลือกนักเรียนทางขวา..."}
                </span>`
          }
        </div>

        <div class="flex items-center gap-1 flex-shrink-0" onclick="event.stopPropagation()">
          ${
            showReorder && st
              ? `
              <button onclick="swapAthleteSlots(${idx}, ${idx - 1})" ${idx === 0 ? "disabled" : ""}
                title="เลื่อนขึ้น 1 ไม้"
                class="px-1.5 py-1 text-[11px] rounded border border-zinc-300 bg-white hover:bg-zinc-100 disabled:opacity-30 font-bold">▲</button>
              <button onclick="swapAthleteSlots(${idx}, ${idx + 1})" ${idx === tempAthletes.length - 1 ? "disabled" : ""}
                title="เลื่อนลง 1 ไม้"
                class="px-1.5 py-1 text-[11px] rounded border border-zinc-300 bg-white hover:bg-zinc-100 disabled:opacity-30 font-bold">▼</button>
              <select onchange="swapAthleteSlots(${idx}, Number(this.value))"
                title="ย้าย/สลับไปไม้ที่ต้องการ"
                class="text-[11px] border border-orange-300 bg-white rounded px-1 py-1 font-semibold text-zinc-700">
                ${swapOptions}
              </select>
            `
              : ""
          }
          ${
            st
              ? `<button onclick="removeAthleteFromSlot(${idx})" class="text-red-500 hover:bg-red-100 rounded-lg px-2 py-1 text-xs font-bold">ลบ</button>`
              : ""
          }
        </div>
      </div>
    `;
    })
    .join("");
}

window.removeAthleteFromSlot = function (idx) {
  tempAthletes[idx].studentId = "";
  selectedTargetSlotIdx = idx;
  renderLineupSlots();
  renderLineupCandidates();
};

window.clearEventSlots = function () {
  tempAthletes.forEach((s) => (s.studentId = ""));
  selectedTargetSlotIdx = 0;
  renderLineupSlots();
  renderLineupCandidates();
};

window.renderLineupCandidates = function () {
  if (!currentEditingEvent) return;
  const ev = currentEditingEvent;
  const genderMode = document.getElementById("lineupGenderFilter").value;
  const search = (document.getElementById("candidateSearchInput").value || "").trim().toLowerCase();
  const workloadMap = getStudentWorkloadMap();
  const alreadyPicked = new Set(tempAthletes.map((a) => a.studentId).filter(Boolean));

  const candidates = studentsList
    .filter((s) => {
      if (!allowedClassesInModal.has(s.className)) return false;
      if (genderMode === "match" && ev.gender !== "รวม" && s.gender !== ev.gender) return false;
      if (search && !s.fullName.toLowerCase().includes(search)) return false;
      return true;
    })
    .sort((a, b) => {
      const aFits = a.minAgeGroup <= ev.ageGroup ? 0 : 1;
      const bFits = b.minAgeGroup <= ev.ageGroup ? 0 : 1;
      if (aFits !== bFits) return aFits - bFits;
      return (b.birthYear || 0) - (a.birthYear || 0);
    });

  const container = document.getElementById("lineupCandidatesList");
  container.innerHTML = candidates
    .map((s) => {
      const isPicked = alreadyPicked.has(s.id);
      const isEligible = s.minAgeGroup <= ev.ageGroup;
      const isBonusOlderClass =
        isEligible &&
        ((ev.ageGroup === 6 && s.className === "ป.1") ||
          (ev.ageGroup === 8 && s.className === "ป.3") ||
          (ev.ageGroup === 10 && s.className === "ป.5"));

      const eventCount = (workloadMap[s.id] || []).length;
      const hasEvidence = hasStudentPhoto(s) && hasStudentDoc(s);
      const photoSrc = getStudentPhoto(s);

      return `
      <button onclick="${isPicked ? "" : `assignAthleteQuick('${s.id}')`}"
        ${isPicked ? "disabled" : ""}
        class="w-full text-left border rounded-xl p-2 flex items-center justify-between gap-2 transition ${
          isPicked
            ? "bg-zinc-100 border-zinc-200 opacity-50 cursor-not-allowed"
            : isEligible
            ? "bg-white border-zinc-200 hover:border-orange-500 hover:bg-orange-50/60 cursor-pointer"
            : "bg-red-50/40 border-red-200 hover:bg-red-50 cursor-pointer"
        }">
        <div class="flex items-center gap-2.5">
          ${
            photoSrc
              ? `<img src="${photoSrc}" class="w-9 h-11 object-cover rounded border border-zinc-300">`
              : `<div class="w-9 h-11 bg-zinc-200 rounded flex items-center justify-center text-[10px] text-zinc-500">${hasStudentPhoto(s) ? "..." : "ไม่มีรูป"}</div>`
          }
          <div>
            <div class="font-bold text-sm text-zinc-900 flex flex-wrap items-center gap-1">
              <span>${escapeHtml(s.shortName)} (${escapeHtml(s.className)})</span>
              ${isBonusOlderClass ? `<span class="text-[10px] bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded font-bold">⭐ พี่แต่อายุถึง!</span>` : ""}
              ${!isEligible ? `<span class="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded font-bold">⚠️ เกินเกณฑ์ (${s.minAgeGroup} ปี)</span>` : ""}
            </div>
            <div class="text-[11px] text-zinc-500">เกิด ${escapeHtml(s.dob)} • ${hasEvidence ? "🟢 หลักฐานครบ" : "🟡 ขาดรูป/บัตร"}</div>
          </div>
        </div>

        <div class="flex items-center gap-2">
          <span class="text-xs font-bold px-2 py-0.5 rounded-full ${eventCount >= 3 ? "bg-red-100 text-red-700" : "bg-zinc-100 text-zinc-700"}">
            🏃 ${eventCount} รายการ
          </span>
          <span class="text-xs font-bold text-orange-700">${isPicked ? "✓ เลือกแล้ว" : "+ เพิ่ม"}</span>
        </div>
      </button>
    `;
    })
    .join("");
};

window.assignAthleteQuick = function (studentId) {
  let targetIdx =
    tempAthletes[selectedTargetSlotIdx] && !tempAthletes[selectedTargetSlotIdx].studentId
      ? selectedTargetSlotIdx
      : tempAthletes.findIndex((s) => !s.studentId);

  if (targetIdx < 0) {
    showToast("⚠️ ครบทุกตำแหน่งแล้ว หากต้องการเปลี่ยนให้กดลบ หรือใช้ปุ่มสลับไม้ครับ");
    return;
  }

  tempAthletes[targetIdx].studentId = studentId;
  const nextEmpty = tempAthletes.findIndex((s) => !s.studentId);
  selectedTargetSlotIdx = nextEmpty >= 0 ? nextEmpty : targetIdx;
  renderLineupSlots();
  renderLineupCandidates();
};

window.saveLineup = async function () {
  if (!currentEditingEvent) return;
  if (!requireTeacherLogin(null, "กรุณาเข้าสู่ระบบครูก่อนบันทึกรายชื่อนักกีฬา")) return;
  try {
    const cleanAthletes = tempAthletes.filter((s) => s.studentId);
    const editorName = getCurrentTeacherName();
    await updateDoc(doc(db, "events", currentEditingEvent.id), {
      athletes: cleanAthletes,
      updatedBy: editorName,
      updatedAt: formatThaiTimeArabic()
    });
    showToast(`✅ บันทึกรายชื่อเรียบร้อย (โดย ${editorName})`);
    closeLineupModal();
  } catch (err) {
    console.error("Save lineup error:", err);
    alert("เกิดข้อผิดพลาดในการบันทึก กรุณาลองใหม่");
  }
};

// ==================== TAB 3: ATHLETE WORKLOAD SUMMARY ====================
function getFilteredSummaryRows() {
  const workloadMap = getStudentWorkloadMap();
  const classFilter = document.getElementById("summaryClassFilter")?.value || "all";
  const ageFilter = document.getElementById("summaryAgeFilter")?.value || "all";
  const statusFilter = document.getElementById("summaryStatusFilter")?.value || "all";
  const sortOrder = document.getElementById("summarySortOrder")?.value || "count_desc";
  const search = (document.getElementById("summarySearchInput")?.value || "").trim().toLowerCase();

  let rows = studentsList.map((s) => ({
    student: s,
    events: workloadMap[s.id] || []
  }));

  rows = rows.filter(({ student, events }) => {
    if (classFilter !== "all" && student.className !== classFilter) return false;
    if (ageFilter !== "all" && Number(student.minAgeGroup) !== Number(ageFilter)) return false;
    if (statusFilter === "active" && events.length === 0) return false;
    if (statusFilter === "idle" && events.length > 0) return false;
    if (statusFilter === "heavy" && events.length < 3) return false;
    if (search && !student.fullName.toLowerCase().includes(search)) return false;
    return true;
  });

  if (sortOrder === "count_desc") {
    rows.sort((a, b) => b.events.length - a.events.length || (a.student.no || 0) - (b.student.no || 0));
  } else {
    rows.sort((a, b) => (a.student.no || 0) - (b.student.no || 0));
  }

  return rows;
}

window.renderSummaryTab = function () {
  const workloadMap = getStudentWorkloadMap();
  const totalStudents = studentsList.length;
  const activeCount = studentsList.filter((s) => (workloadMap[s.id] || []).length >= 1).length;
  const heavyCount = studentsList.filter((s) => (workloadMap[s.id] || []).length >= 3).length;
  const idleCount = totalStudents - activeCount;

  const totalEl = document.getElementById("sum-total-students");
  if (!totalEl) return;
  totalEl.textContent = totalStudents;
  document.getElementById("sum-active-athletes").textContent = activeCount;
  document.getElementById("sum-idle-athletes").textContent = idleCount;
  document.getElementById("sum-heavy-athletes").textContent = heavyCount;

  const rows = getFilteredSummaryRows();
  const tbody = document.getElementById("summaryTableBody");

  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="px-4 py-8 text-center text-zinc-400">ไม่พบข้อมูลนักเรียนตามตัวกรองที่เลือก</td></tr>`;
    return;
  }

  tbody.innerHTML = rows
    .map(({ student: s, events }, idx) => {
      const hasEvidence = hasStudentPhoto(s) && hasStudentDoc(s);
      const photoSrc = getStudentPhoto(s);
      const cnt = events.length;
      const cntBadge =
        cnt === 0
          ? `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-zinc-100 text-zinc-500">0 รายการ</span>`
          : cnt >= 3
          ? `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-red-100 text-red-700">🔥 ${cnt} รายการ</span>`
          : `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-orange-100 text-orange-800">🏃 ${cnt} รายการ</span>`;

      const eventTags = events
        .map(
          (ev) => `
          <span class="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded border border-zinc-300 bg-zinc-50 text-zinc-800">
            <span class="font-bold text-orange-700">${ev.eventNo}.</span>
            <span>${escapeHtml(ev.eventName)}</span>
            <span class="text-[10px] text-zinc-500">(${escapeHtml(ev.slotLabel)})</span>
          </span>
        `
        )
        .join(" ");

      return `
      <tr class="hover:bg-orange-50/40">
        <td class="px-3 py-2 text-center font-semibold text-zinc-600">${idx + 1}</td>
        <td class="px-3 py-2">
          <div class="flex items-center gap-2.5">
            ${
              photoSrc
                ? `<img src="${photoSrc}" class="w-9 h-11 object-cover rounded border border-zinc-300 flex-shrink-0">`
                : `<div class="w-9 h-11 bg-zinc-200 rounded flex items-center justify-center text-[10px] text-zinc-500 flex-shrink-0">${hasStudentPhoto(s) ? "..." : "ไม่มีรูป"}</div>`
            }
            <div>
              <div class="font-bold text-zinc-900">${escapeHtml(s.fullName)}</div>
              <div class="text-xs text-zinc-500">ชั้น ${escapeHtml(s.className)} เลขที่ ${escapeHtml(s.classNo)} • เกิด ${escapeHtml(s.dob)}</div>
            </div>
          </div>
        </td>
        <td class="px-3 py-2 text-center">
          <span class="text-xs font-bold px-2 py-0.5 rounded bg-zinc-100 text-zinc-700">รุ่น ${s.minAgeGroup} ปี</span>
        </td>
        <td class="px-3 py-2 text-center">
          <span class="text-xs font-bold px-2 py-0.5 rounded-full ${hasEvidence ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}">
            ${hasEvidence ? "🟢 ครบ" : "🟡 รอรูป/บัตร"}
          </span>
        </td>
        <td class="px-3 py-2 text-center">${cntBadge}</td>
        <td class="px-3 py-2">
          <div class="flex flex-wrap gap-1">${eventTags || `<span class="text-xs text-zinc-400 italic">ยังไม่ได้ลงแข่งขัน</span>`}</div>
        </td>
      </tr>
    `;
    })
    .join("");

  ensureMediaLoaded(
    rows.map((r) => r.student.id),
    {
      onBatchDone: () => {
        if (activeTab === "summary") renderSummaryTab();
      }
    }
  );
};

window.printSummarySheet = function () {
  const rows = getFilteredSummaryRows();
  const printArea = document.getElementById("summaryPrintArea");
  if (!printArea) return;

  const chunkSize = 18;
  const chunks = [];
  for (let i = 0; i < rows.length; i += chunkSize) {
    chunks.push(rows.slice(i, i + chunkSize));
  }
  if (chunks.length === 0) chunks.push([]);

  printArea.innerHTML = chunks
    .map((chunk, pageIdx) => {
      const isLast = pageIdx === chunks.length - 1;
      const trHtml = chunk
        .map(({ student: s, events }, idx) => {
          const rowNum = pageIdx * chunkSize + idx + 1;
          const evList = events.map((ev) => `${ev.eventName} [${ev.slotLabel}]`).join(", ");
          return `
          <tr>
            <td class="border border-zinc-400 px-1.5 py-1 text-center">${rowNum}</td>
            <td class="border border-zinc-400 px-2 py-1 font-semibold">${escapeHtml(s.fullName)}</td>
            <td class="border border-zinc-400 px-1.5 py-1 text-center">${escapeHtml(s.className)}</td>
            <td class="border border-zinc-400 px-1.5 py-1 text-center">รุ่น ${s.minAgeGroup} ปี</td>
            <td class="border border-zinc-400 px-1.5 py-1 text-center font-bold">${events.length}</td>
            <td class="border border-zinc-400 px-2 py-1 text-xs">${escapeHtml(evList || "-")}</td>
          </tr>
        `;
        })
        .join("");

      return `
      <div class="a4-page">
        <div>
          <div class="flex justify-between items-center border-b-2 border-orange-600 pb-1.5 mb-2">
            <span class="bg-zinc-800 text-white text-xs font-bold px-2.5 py-0.5 rounded">โรงเรียนบ้านส้อเด่นพัฒนา (ส.ด.)</span>
            <span class="text-sm font-bold text-zinc-900">สรุปรายชื่อและจำนวนรายการแข่งขันนักกรีฑารายบุคคล 2569</span>
            <span class="text-xs font-semibold text-zinc-600">เชียงกลางเกมส์ 2569</span>
          </div>

          <div class="master-banner px-4 py-1.5 flex justify-between items-center mb-2.5">
            <div class="text-sm font-bold text-white">ตารางสรุปนักกีฬา (หน้า ${pageIdx + 1}/${chunks.length})</div>
            <div class="text-xs text-orange-100">รวมทั้งหมด ${rows.length} คน</div>
          </div>

          <table class="w-full border-collapse text-xs">
            <thead>
              <tr class="bg-zinc-800 text-white">
                <th class="border border-zinc-800 px-1.5 py-1.5 w-8">ที่</th>
                <th class="border border-zinc-800 px-2 py-1.5 w-44">ชื่อ - นามสกุล</th>
                <th class="border border-zinc-800 px-1.5 py-1.5 w-12">ชั้น</th>
                <th class="border border-zinc-800 px-1.5 py-1.5 w-16">เกณฑ์</th>
                <th class="border border-zinc-800 px-1.5 py-1.5 w-14">จำนวน</th>
                <th class="border border-zinc-800 px-2 py-1.5">รายการที่ลงแข่งขัน</th>
              </tr>
            </thead>
            <tbody>
              ${trHtml || `<tr><td colspan="6" class="border border-zinc-400 p-4 text-center text-zinc-400">ไม่มีข้อมูล</td></tr>`}
            </tbody>
          </table>
        </div>

        ${
          isLast
            ? renderDirectorSingleFooterBox()
            : `<div></div>`
        }
      </div>
    `;
    })
    .join("");

  document.body.dataset.printTarget = "summary";
  window.print();
};

// ==================== TAB 4: COMPETITION INFO & LANES ====================
function parseEventLanes(ev) {
  const laneMap = new Map();
  const rawParts = (ev.competitors || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  rawParts.forEach((p) => {
    const m = p.match(/^ช่อง\s*(\d+)\s*:\s*(.+)$/);
    if (m) {
      laneMap.set(Number(m[1]), { laneNo: Number(m[1]), school: m[2].trim(), isSoden: false });
    }
  });

  const sodenLaneNo = Number(ev.lane) || 0;
  if (sodenLaneNo > 0) {
    laneMap.set(sodenLaneNo, { laneNo: sodenLaneNo, school: "ส.ด.", isSoden: true });
  }

  const lanes = Array.from(laneMap.values()).sort((a, b) => a.laneNo - b.laneNo);
  const rivals = lanes.filter((l) => !l.isSoden).map((l) => l.school);
  return {
    lanes,
    rivals,
    rivalCount: rivals.length,
    rivalsJoined: rivals.join(", ")
  };
}

function getFilteredMatchEvents() {
  const ageFilter = document.getElementById("matchAgeFilter")?.value || "all";
  const catFilter = document.getElementById("matchCategoryFilter")?.value || "all";
  const groupFilter = document.getElementById("matchGroupFilter")?.value || "all";
  const highChanceOnly = document.getElementById("matchHighChanceOnly")?.checked || false;
  const search = (document.getElementById("matchSearchInput")?.value || "").trim().toLowerCase();

  return eventsList.filter((ev) => {
    if (ageFilter !== "all" && Number(ev.ageGroup) !== Number(ageFilter)) return false;
    if (catFilter === "track" && ev.category !== "วิ่งเดี่ยว") return false;
    if (catFilter === "relay" && ev.category !== "วิ่งผลัด") return false;
    if (catFilter === "field" && (ev.category === "วิ่งเดี่ยว" || ev.category === "วิ่งผลัด")) return false;
    if (groupFilter !== "all" && ev.group !== groupFilter) return false;
    if (highChanceOnly && Number(ev.totalTeams) > 5) return false;

    if (search) {
      const assignedText = (ev.athletes || [])
        .map((a) => studentsList.find((s) => s.id === a.studentId)?.fullName || "")
        .join(" ");
      const haystack = `${ev.name} ${ev.group} ช่อง ${ev.lane} ${ev.competitors} ${assignedText}`.toLowerCase();
      if (!haystack.includes(search)) return false;
    }
    return true;
  });
}

window.renderMatchesTab = function () {
  const totalEl = document.getElementById("match-kpi-total");
  if (!totalEl) return;

  totalEl.textContent = eventsList.length;
  document.getElementById("match-kpi-highchance").textContent = eventsList.filter((e) => Number(e.totalTeams) <= 5).length;
  document.getElementById("match-kpi-6teams").textContent = eventsList.filter((e) => Number(e.totalTeams) === 6).length;
  document.getElementById("match-kpi-7teams").textContent = eventsList.filter((e) => Number(e.totalTeams) >= 7).length;

  const filtered = getFilteredMatchEvents();
  const container = document.getElementById("matchesListContainer");

  if (filtered.length === 0) {
    container.innerHTML = `<div class="col-span-full bg-white rounded-xl border border-zinc-200 p-8 text-center text-zinc-400">ไม่พบรายการแข่งขันตามเงื่อนไขที่เลือก</div>`;
    return;
  }

  container.innerHTML = filtered
    .map((ev) => {
      const theme = AGE_PRINT_THEMES[ev.ageGroup] || AGE_PRINT_THEMES[10];
      const { lanes, rivalCount, rivalsJoined } = parseEventLanes(ev);
      const isHighChance = Number(ev.totalTeams) <= 5;
      const laneWord = ev.category === "วิ่งเดี่ยว" || ev.category === "วิ่งผลัด" ? "ลู่วิ่ง" : "ลำดับ/ช่อง";

      const laneChipsHtml = lanes
        .map((l) =>
          l.isSoden
            ? `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold bg-orange-600 text-white border border-orange-700 shadow-sm">
                 ช่อง ${l.laneNo}: ⭐ ส.ด. (เรา)
               </span>`
            : `<span class="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium bg-zinc-100 text-zinc-700 border border-zinc-300">
                 ช่อง ${l.laneNo}: ${escapeHtml(l.school)}
               </span>`
        )
        .join("");

      const assignedNames = (ev.athletes || [])
        .filter((a) => a.studentId)
        .map((a) => {
          const st = studentsList.find((s) => s.id === a.studentId);
          return st ? `${a.slotLabel}: ${st.shortName}` : "";
        })
        .filter(Boolean);

      return `
      <div class="bg-white rounded-xl border ${isHighChance ? "border-amber-300" : "border-zinc-200"} p-4 shadow-sm flex flex-col justify-between gap-3">
        <div class="space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-1.5">
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="text-xs font-bold text-white px-2 py-0.5 rounded" style="background:${theme.primary}">
                รุ่น ${ev.ageGroup} ปี • ${escapeHtml(ev.category)}
              </span>
              <span class="text-xs font-bold px-2 py-0.5 rounded bg-zinc-800 text-white">
                ${escapeHtml(ev.group)}
              </span>
            </div>
            <span class="text-xs font-bold px-2.5 py-0.5 rounded-full ${isHighChance ? "bg-amber-100 text-amber-900 border border-amber-300" : "bg-orange-100 text-orange-800"}">
              ${laneWord}ที่ ${escapeHtml(ev.lane)} • รวม ${ev.totalTeams} ทีม ${isHighChance ? "⭐" : ""}
            </span>
          </div>

          <div>
            <h3 class="font-bold text-zinc-900 text-base">${ev.no}. ${escapeHtml(ev.name)}</h3>
            <p class="text-xs sm:text-sm text-zinc-700 mt-1">
              📍 โรงเรียนเรา (<strong class="text-orange-700">ส.ด.</strong>) อยู่<strong>${laneWord}ที่ ${escapeHtml(ev.lane)}</strong>
              • แข่งกับ <strong>${rivalCount} โรง</strong> ได้แก่:
              <span class="font-semibold text-zinc-900">${escapeHtml(rivalsJoined || "-")}</span>
            </p>
          </div>

          <div class="pt-1">
            <div class="text-[11px] font-bold text-zinc-500 mb-1">ผังช่องแข่ง (${escapeHtml(ev.group)}):</div>
            <div class="flex flex-wrap gap-1.5">
              ${laneChipsHtml}
            </div>
          </div>
        </div>

        <div class="pt-2 border-t border-zinc-100 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div class="text-zinc-600 flex-1 min-w-[180px]">
            ${
              assignedNames.length > 0
                ? `🏃 <strong class="text-zinc-800">นักกีฬา ส.ด.:</strong> ${escapeHtml(assignedNames.join(", "))}`
                : `<span class="text-zinc-400 italic">ยังไม่ได้จัดตัวนักกีฬาลงรายการนี้</span>`
            }
          </div>
          <button onclick="openLineupModal('${ev.id}')" class="px-2.5 py-1 rounded-lg bg-zinc-100 hover:bg-orange-100 text-zinc-800 hover:text-orange-800 border border-zinc-300 font-semibold">
            ✏️ จัดตัว / แก้ไข
          </button>
        </div>
      </div>
    `;
    })
    .join("");
};

window.printMatchesSheet = function () {
  const filtered = getFilteredMatchEvents();
  const printArea = document.getElementById("matchesPrintArea");
  if (!printArea) return;

  const chunkSize = 18;
  const chunks = [];
  for (let i = 0; i < filtered.length; i += chunkSize) {
    chunks.push(filtered.slice(i, i + chunkSize));
  }
  if (chunks.length === 0) chunks.push([]);

  printArea.innerHTML = chunks
    .map((chunk, pageIdx) => {
      const rowsHtml = chunk
        .map((ev) => {
          const { rivalCount, rivalsJoined } = parseEventLanes(ev);
          const assigned = (ev.athletes || [])
            .filter((a) => a.studentId && !a.slotLabel.includes("สำรอง"))
            .map((a) => studentsList.find((s) => s.id === a.studentId)?.shortName || "")
            .filter(Boolean)
            .join(", ");

          return `
          <tr>
            <td class="border border-zinc-400 px-1.5 py-1 text-center font-semibold">${ev.no}</td>
            <td class="border border-zinc-400 px-2 py-1 font-semibold">${escapeHtml(ev.name)}</td>
            <td class="border border-zinc-400 px-1.5 py-1 text-center">${escapeHtml(ev.group)}</td>
            <td class="border border-zinc-400 px-1.5 py-1 text-center font-bold text-orange-700">${escapeHtml(ev.lane)}</td>
            <td class="border border-zinc-400 px-1.5 py-1 text-center">${ev.totalTeams} (${rivalCount} คู่แข่ง)</td>
            <td class="border border-zinc-400 px-2 py-1 text-xs">${escapeHtml(rivalsJoined || "-")}</td>
            <td class="border border-zinc-400 px-2 py-1 text-xs">${escapeHtml(assigned || "-")}</td>
          </tr>
        `;
        })
        .join("");

      return `
      <div class="a4-page">
        <div>
          <div class="flex justify-between items-center border-b-2 border-orange-600 pb-1.5 mb-2">
            <span class="bg-zinc-800 text-white text-xs font-bold px-2.5 py-0.5 rounded">โรงเรียนบ้านส้อเด่นพัฒนา (ส.ด.)</span>
            <span class="text-sm font-bold text-zinc-900">ตารางข้อมูลการแข่งขัน ช่องวิ่ง และโรงเรียนคู่แข่ง 2569</span>
            <span class="text-xs font-semibold text-zinc-600">เชียงกลางเกมส์ 2569</span>
          </div>

          <div class="master-banner px-4 py-1.5 flex justify-between items-center mb-2.5">
            <div class="text-sm font-bold text-white">โพยสนาม เชียงกลางเกมส์ 3-4 ธ.ค. 2569 (หน้า ${pageIdx + 1}/${chunks.length})</div>
            <div class="text-xs text-orange-100">รวม ${filtered.length} รายการ</div>
          </div>

          <table class="w-full border-collapse text-xs">
            <thead>
              <tr class="bg-zinc-800 text-white">
                <th class="border border-zinc-800 px-1.5 py-1.5 w-8">ที่</th>
                <th class="border border-zinc-800 px-2 py-1.5 w-44">รายการแข่งขัน</th>
                <th class="border border-zinc-800 px-1.5 py-1.5 w-14">กรุ๊ป</th>
                <th class="border border-zinc-800 px-1.5 py-1.5 w-14">ช่อง ส.ด.</th>
                <th class="border border-zinc-800 px-1.5 py-1.5 w-20">ทีมทั้งหมด</th>
                <th class="border border-zinc-800 px-2 py-1.5">โรงเรียนคู่แข่งร่วมกลุ่ม</th>
                <th class="border border-zinc-800 px-2 py-1.5 w-40">นักกีฬา ส.ด. (ตัวจริง)</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml || `<tr><td colspan="7" class="border border-zinc-400 p-4 text-center text-zinc-400">ไม่มีรายการ</td></tr>`}
            </tbody>
          </table>
        </div>
        <div class="text-[10px] text-zinc-500 text-right pt-2">โรงเรียนบ้านส้อเด่นพัฒนา (ส.ด.) • ณ สนามกีฬาโรงเรียนพระพุทธบาทวิทยา</div>
      </div>
    `;
    })
    .join("");

  document.body.dataset.printTarget = "matches";
  window.print();
};

// ==================== TAB 5: PRINT A4 STUDIO (SEPARATED ROSTER + PACKED EVIDENCE) ====================
function getSigAlignFlexClass() {
  if (printLayoutConfig.sigAlign === "center") return "justify-center";
  if (printLayoutConfig.sigAlign === "left") return "justify-start";
  return "justify-end";
}

function getIdCardMetrics() {
  if (printLayoutConfig.idCardSize === "compact") return { cardH: 48, imgH: 40 };
  if (printLayoutConfig.idCardSize === "large") return { cardH: 60, imgH: 52 };
  return { cardH: 54, imgH: 46 };
}

function applyPrintLayoutCssVars() {
  const root = document.documentElement;
  if (!root) return;
  const { cardH, imgH } = getIdCardMetrics();
  root.style.setProperty("--ev-id-h", `${cardH}mm`);
  root.style.setProperty("--ev-id-img-h", `${imgH}mm`);
  root.style.setProperty("--portrait-pos", printLayoutConfig.portraitPos || "center");
}

function updatePrintVersionButtons() {
  const b1 = document.getElementById("printVerBtnV1");
  const b2 = document.getElementById("printVerBtnV2");
  const catSel = document.getElementById("printCategorySelect");
  const isV2 = activePrintVersion === "v2";

  if (b1 && b2) {
    b1.className = `px-3.5 py-1.5 rounded-lg text-sm font-bold transition ${
      !isV2 ? "bg-orange-600 text-white shadow-sm" : "bg-zinc-100 text-zinc-700 hover:bg-zinc-200"
    }`;
    b2.className = `px-3.5 py-1.5 rounded-lg text-sm font-bold transition ${
      isV2 ? "bg-orange-600 text-white shadow-sm" : "bg-zinc-100 text-zinc-700 hover:bg-zinc-200"
    }`;
  }
  if (catSel) {
    catSel.classList.toggle("hidden", isV2);
  }
}

window.setPrintVersion = function (ver) {
  activePrintVersion = ver === "v2" ? "v2" : "v1";
  localStorage.setItem("soden_print_version", activePrintVersion);
  updatePrintVersionButtons();
  renderPrintPages();
};

function initPrintLayoutControls() {
  const fields = [
    ["printPortraitSize", "portraitSize"],
    ["printPortraitCols", "portraitCols"],
    ["printPortraitPos", "portraitPos"],
    ["printIdCardSize", "idCardSize"],
    ["printSigAlign", "sigAlign"]
  ];
  fields.forEach(([elId, key]) => {
    const el = document.getElementById(elId);
    if (el) el.value = printLayoutConfig[key] || PRINT_LAYOUT_DEFAULT[key];
  });
  const coverEl = document.getElementById("printIncludeCover");
  if (coverEl) {
    coverEl.checked = localStorage.getItem("soden_print_include_cover") === "1";
  }
  updatePrintVersionButtons();
  applyPrintLayoutCssVars();
}

window.onTogglePrintCover = function () {
  const checked = Boolean(document.getElementById("printIncludeCover")?.checked);
  localStorage.setItem("soden_print_include_cover", checked ? "1" : "0");
  renderPrintPages();
};

window.updatePrintLayoutConfig = function () {
  printLayoutConfig = {
    portraitSize: document.getElementById("printPortraitSize")?.value || "auto",
    portraitCols: document.getElementById("printPortraitCols")?.value || "auto",
    portraitPos: document.getElementById("printPortraitPos")?.value || "center",
    idCardSize: document.getElementById("printIdCardSize")?.value || "normal",
    sigAlign: document.getElementById("printSigAlign")?.value || "right"
  };
  localStorage.setItem("soden_print_layout_v1", JSON.stringify(printLayoutConfig));
  applyPrintLayoutCssVars();
  renderPrintPages();
};

window.resetPrintLayoutConfig = function () {
  printLayoutConfig = { ...PRINT_LAYOUT_DEFAULT };
  evidenceOrderMap = {};
  lastRenderedOrderByPkg = {};
  localStorage.removeItem("soden_print_layout_v1");
  localStorage.removeItem("soden_evidence_order_v1");
  initPrintLayoutControls();
  renderPrintPages();
  showToast("↺ คืนค่าการจัดวางเอกสารเริ่มต้นแล้ว");
};

window.moveEvidenceItem = function (pkgKey, studentId, delta) {
  const currentList = evidenceOrderMap[pkgKey] || lastRenderedOrderByPkg[pkgKey] || [];
  const list = [...currentList];
  const idx = list.indexOf(studentId);
  if (idx < 0) return;
  const targetIdx = idx + delta;
  if (targetIdx < 0 || targetIdx >= list.length) return;
  const tmp = list[idx];
  list[idx] = list[targetIdx];
  list[targetIdx] = tmp;
  evidenceOrderMap[pkgKey] = list;
  localStorage.setItem("soden_evidence_order_v1", JSON.stringify(evidenceOrderMap));
  renderPrintPages();
};

let printRenderToken = 0;

function collectPrintStudentIds(scope, categoryMode) {
  const targetAges =
    activePrintVersion === "v2"
      ? scope.startsWith("age_")
        ? [Number(scope.replace("age_", ""))]
        : V2_AGE_ORDER
      : scope.startsWith("age_")
      ? [Number(scope.replace("age_", ""))]
      : AGE_GROUPS;

  const ids = new Set();
  eventsList.forEach((ev) => {
    if (!targetAges.includes(Number(ev.ageGroup))) return;
    if (activePrintVersion === "v1") {
      if (categoryMode === "individual" && ev.category === "วิ่งผลัด") return;
      if (categoryMode === "relay" && ev.category !== "วิ่งผลัด") return;
    }
    (ev.athletes || []).forEach((a) => {
      if (a.studentId) ids.add(a.studentId);
    });
  });
  return Array.from(ids);
}

window.printA4Documents = async function () {
  const scope = document.getElementById("printScopeSelect")?.value || "assigned";
  const categoryMode = document.getElementById("printCategorySelect")?.value || "both";
  const neededIds = collectPrintStudentIds(scope, categoryMode);
  if (neededIds.length > 0) {
    await ensureMediaLoaded(neededIds);
    renderPrintPagesCore();
  }
  document.body.dataset.printTarget = "a4";
  window.print();
};

function renderEvidenceBottomSignature() {
  return `
    <div class="mt-2 flex ${getSigAlignFlexClass()}">
      <div class="text-center text-[11px] leading-tight text-zinc-900 w-64">
        <div class="mb-3">ขอรับรองว่าเป็นนักเรียนโรงเรียนบ้านส้อเด่นพัฒนาจริง</div>
        <div>ลงชื่อ ....................................................</div>
        <div class="font-bold mt-0.5">( นายนพคุณ เกรียงศักดานุกูล )</div>
        <div class="text-[10px]">ผู้อำนวยการโรงเรียนบ้านส้อเด่นพัฒนา</div>
      </div>
    </div>
  `;
}

function renderDirectorSingleFooterBox() {
  return `
    <div class="mt-3 flex ${getSigAlignFlexClass()}">
      <div class="px-4 py-1 text-center text-xs w-72 text-zinc-900">
        <div class="mb-5">ขอรับรองว่าเป็นนักเรียนโรงเรียนบ้านส้อเด่นพัฒนาจริง</div>
        <div>ลงชื่อ ............................................................</div>
        <div class="font-bold mt-0.5">( นายนพคุณ เกรียงศักดานุกูล )</div>
        <div class="text-[11px]">ผู้อำนวยการโรงเรียนบ้านส้อเด่นพัฒนา</div>
      </div>
    </div>
  `;
}

function renderFormalHeader(theme, titleText, bannerLeft, bannerRight) {
  return `
    <div>
      <div class="flex justify-between items-center pb-1 mb-1.5" style="border-bottom: 2px solid ${theme.primary};">
        <span class="text-white font-bold text-[11px] px-2.5 py-0.5 rounded" style="background: ${theme.primary};">โรงเรียนบ้านส้อเด่นพัฒนา (ส.ด.)</span>
        <span class="text-xs sm:text-sm font-bold" style="color: ${theme.text};">${escapeHtml(titleText)}</span>
        <span class="text-[11px] font-semibold text-zinc-600">เชียงกลางเกมส์ 2569</span>
      </div>
      <div class="px-3.5 py-1.5 rounded-lg flex flex-wrap justify-between items-center mb-2 text-white" style="background: ${theme.gradient};">
        <div class="text-sm font-bold">${escapeHtml(bannerLeft)}</div>
        <div class="text-[11px]" style="color: ${theme.subtext};">${escapeHtml(bannerRight)}</div>
      </div>
    </div>
  `;
}

function getEvidenceCategoryKey(docType) {
  if (docType === "สูติบัตร") return "birth";
  if (docType === "สำเนาทะเบียนบ้าน") return "house";
  return "id";
}

function renderEvidenceItemCard(item, theme, pkgKey, itemIdx, totalCount, isLastOnPage = false) {
  const st = item.student;
  const docType = st.docType || "บัตรประจำตัวประชาชน";
  const catKey = item.catKey;
  const cardClass =
    catKey === "birth"
      ? `ev-card-birth${isLastOnPage ? " ev-card-birth-last" : ""}`
      : catKey === "house"
      ? "ev-card-house"
      : "ev-card-id";
  const imgClass =
    catKey === "birth"
      ? "ev-img-birth"
      : catKey === "house"
      ? "ev-img-house"
      : "ev-img-id";
  const safePkg = escapeHtml(pkgKey);
  const docSrc = getStudentDoc(st);
  const hasDoc = hasStudentDoc(st);
  const dobText = st.dob && st.dob !== "-" ? `เกิด ${st.dob}` : "";
  const rightMaxWClass = catKey === "id" ? "max-w-[70px]" : "max-w-[200px]";

  return `
    <div class="${cardClass}" style="border: 1px solid ${theme.border};">
      <div class="flex justify-between items-center gap-1 px-1 pb-0.5" style="border-bottom: 1px solid ${theme.border}; background: ${theme.light};">
        <div class="font-bold text-[9.5px] min-w-0 flex-1 truncate" style="color: ${theme.text};">
          ${item.displayNo}. ${escapeHtml(st.shortName)} (${escapeHtml(st.className)})${dobText ? ` <span class="font-semibold text-zinc-700">• ${escapeHtml(dobText)}</span>` : ""}
        </div>
        <div class="flex items-center gap-1 shrink-0">
          <div class="text-[8.5px] text-zinc-600 truncate ${rightMaxWClass} text-right" title="${escapeHtml(docType)} • ${escapeHtml(item.eventSummary)}">
            ${escapeHtml(docType)} • ${escapeHtml(item.eventSummary)}
          </div>
          <div class="no-print flex items-center gap-0.5 ml-1">
            <button onclick="moveEvidenceItem('${safePkg}', '${st.id}', -1)" ${itemIdx === 0 ? "disabled" : ""} title="ย้ายขึ้น/ซ้าย" class="px-1 py-0 text-[9px] bg-white border border-zinc-300 rounded hover:bg-orange-50 disabled:opacity-30">◀</button>
            <button onclick="moveEvidenceItem('${safePkg}', '${st.id}', 1)" ${itemIdx === totalCount - 1 ? "disabled" : ""} title="ย้ายลง/ขวา" class="px-1 py-0 text-[9px] bg-white border border-zinc-300 rounded hover:bg-orange-50 disabled:opacity-30">▶</button>
            <select onchange="updateStudentDocType('${st.id}', this.value)" title="เปลี่ยนขนาด/ชนิดหลักฐาน" class="text-[9px] border border-zinc-300 rounded bg-white px-0.5 py-0">
              <option value="บัตรประจำตัวประชาชน" ${docType === "บัตรประจำตัวประชาชน" ? "selected" : ""}>บัตร</option>
              <option value="สำเนาทะเบียนบ้าน" ${docType === "สำเนาทะเบียนบ้าน" ? "selected" : ""}>ทะเบียนบ้าน</option>
              <option value="สูติบัตร" ${docType === "สูติบัตร" ? "selected" : ""}>สูติบัตร</option>
            </select>
            ${
              hasDoc
                ? `<button onclick="openRecropModal('${st.id}', 'docData')" title="ครอป/หมุนภาพหลักฐาน" class="px-1 py-0 text-[9px] bg-orange-50 text-orange-800 border border-orange-300 rounded hover:bg-orange-100">✂️</button>`
                : ""
            }
          </div>
        </div>
      </div>
      <div class="flex-1 flex items-center justify-center overflow-hidden bg-white">
        ${
          docSrc
            ? `<img src="${docSrc}" class="${imgClass}" alt="${escapeHtml(docType)}">`
            : hasDoc
            ? `<div class="text-xs text-orange-600 text-center animate-pulse">⏳ กำลังโหลดหลักฐาน...</div>`
            : `<div class="text-xs text-zinc-400 text-center">ยังไม่อัปโหลด${escapeHtml(docType)}</div>`
        }
      </div>
    </div>
  `;
}

// Smart A4 Evidence Packer:
// - Up to 8 ID cards per page in normal mode (2 cols x 4 rows)
// - Respects user printLayoutConfig (idCardSize) and per-package custom ordering
// - Compact borderless Director signature fits right below on the SAME page without orphaning
function buildEvidencePagesHtml(packageTitle, ageGroup, evidenceItems, pkgKey = packageTitle) {
  if (!evidenceItems || evidenceItems.length === 0) return "";
  const theme = AGE_PRINT_THEMES[ageGroup] || AGE_PRINT_THEMES[10];
  const { cardH: idRowH } = getIdCardMetrics();
  const customOrder = evidenceOrderMap[pkgKey];

  const orderRank = { id: 1, house: 2, birth: 3 };
  const typedItems = evidenceItems
    .map((entry, idx) => {
      const catKey = getEvidenceCategoryKey(entry.student.docType);
      return {
        kind: "student",
        orderNo: idx + 1,
        student: entry.student,
        eventSummary: entry.eventSummary,
        catKey,
        spanCols: catKey === "id" ? 1 : 2,
        rowHeight: catKey === "birth" ? 260 : catKey === "house" ? 106 : idRowH
      };
    });

  if (Array.isArray(customOrder) && customOrder.length > 0) {
    typedItems.sort((a, b) => {
      const ia = customOrder.indexOf(a.student.id);
      const ib = customOrder.indexOf(b.student.id);
      if (ia >= 0 && ib >= 0) return ia - ib;
      if (ia >= 0) return -1;
      if (ib >= 0) return 1;
      return orderRank[a.catKey] - orderRank[b.catKey] || a.orderNo - b.orderNo;
    });
  } else {
    typedItems.sort((a, b) => orderRank[a.catKey] - orderRank[b.catKey] || a.orderNo - b.orderNo);
  }

  typedItems.forEach((it, idx) => {
    it.displayNo = idx + 1;
    it.renderIdx = idx;
  });
  lastRenderedOrderByPkg[pkgKey] = typedItems.map((it) => it.student.id);

  // Pack items into grid rows
  const rows = [];
  let i = 0;
  while (i < typedItems.length) {
    const cur = typedItems[i];
    if (cur.spanCols === 2) {
      rows.push({ height: cur.rowHeight, items: [cur] });
      i += 1;
    } else {
      const next = typedItems[i + 1];
      if (next && next.spanCols === 1) {
        rows.push({ height: idRowH, items: [cur, next] });
        i += 2;
      } else {
        rows.push({ height: idRowH, items: [cur] });
        i += 1;
      }
    }
  }

  // Pack rows onto A4 pages (usable height below top bar = 264mm; signature reserve = 23mm)
  const MAX_PAGE_HEIGHT = 264;
  const SIG_HEIGHT = 23;
  const ROW_GAP = 2;
  const pages = []; // { rows, height }
  let currentRows = [];
  let currentHeight = 0;

  rows.forEach((row) => {
    const added = currentRows.length === 0 ? row.height : row.height + ROW_GAP;
    if (currentRows.length > 0 && currentHeight + added > MAX_PAGE_HEIGHT) {
      pages.push({ rows: currentRows, height: currentHeight });
      currentRows = [row];
      currentHeight = row.height;
    } else {
      currentRows.push(row);
      currentHeight += added;
    }
  });
  if (currentRows.length > 0) pages.push({ rows: currentRows, height: currentHeight });

  // Prevent signature from bouncing onto an extra page alone
  const lastPage = pages[pages.length - 1];
  if (lastPage && lastPage.height + SIG_HEIGHT > MAX_PAGE_HEIGHT && lastPage.rows.length > 1) {
    const movedRow = lastPage.rows.pop();
    lastPage.height -= movedRow.height + ROW_GAP;
    pages.push({ rows: [movedRow], height: movedRow.height });
  }

  const totalCount = typedItems.length;
  return pages
    .map((page, pageIdx) => {
      const isLast = pageIdx === pages.length - 1;
      const cardsHtml = page.rows
        .flatMap((r) => r.items)
        .map((item) => renderEvidenceItemCard(item, theme, pkgKey, item.renderIdx, totalCount, isLast))
        .join("");

      return `
      <div class="a4-evidence-page">
        <!-- Slim top bar only (No bottom footer to maximize space) -->
        <div class="flex justify-between items-center px-2.5 py-1 rounded mb-1.5 text-white" style="background: ${theme.gradient};">
          <div class="text-xs font-bold truncate">
            ส.ด. 2569 • หลักฐาน: ${escapeHtml(packageTitle)} (แผ่นที่ ${pageIdx + 1}/${pages.length})
          </div>
          <div class="text-[11px] whitespace-nowrap" style="color: ${theme.subtext};">
            โรงเรียนบ้านส้อเด่นพัฒนา
          </div>
        </div>

        <div class="evidence-grid">
          ${cardsHtml}
        </div>

        ${isLast ? renderEvidenceBottomSignature() : ""}
      </div>
    `;
    })
    .join("");
}

function renderPortraitPhotoSection(uniqueStudents, theme) {
  if (!uniqueStudents || uniqueStudents.length === 0) return "";
  const cfgCols = printLayoutConfig.portraitCols || "auto";
  const colsNum = cfgCols === "auto" ? (uniqueStudents.length > 8 ? 5 : 4) : Number(cfgCols);
  const gridClass = `portrait-grid portrait-grid-${colsNum}`;

  const cfgSize = printLayoutConfig.portraitSize || "auto";
  let imgClass = colsNum >= 5 ? "portrait-img-md" : "portrait-img-lg";
  if (cfgSize === "md") imgClass = "portrait-img-md";
  else if (cfgSize === "lg") imgClass = "portrait-img-lg";
  else if (cfgSize === "xl") imgClass = "portrait-img-xl";

  const cardsHtml = uniqueStudents
    .map((st) => {
      const pSrc = getStudentPhoto(st);
      const hasP = hasStudentPhoto(st);
      return `
      <div class="portrait-card">
        ${
          pSrc
            ? `<img src="${pSrc}" class="${imgClass}" alt="${escapeHtml(st.shortName)}">`
            : hasP
            ? `<div class="${imgClass} flex items-center justify-center text-[10px] text-orange-600 animate-pulse">⏳ โหลดรูป...</div>`
            : `<div class="${imgClass} flex items-center justify-center text-[10px] text-zinc-400">ไม่มีรูปถ่าย</div>`
        }
        <div class="text-[11px] font-bold text-zinc-900 mt-1 leading-tight">${escapeHtml(st.shortName)}</div>
        ${
          hasP
            ? `<button onclick="openRecropModal('${st.id}', 'photoData')" class="no-print mt-1 px-2 py-0.5 text-[10px] bg-orange-50 hover:bg-orange-100 text-orange-800 border border-orange-200 rounded font-semibold">✂️ ครอป</button>`
            : ""
        }
      </div>
    `;
    })
    .join("");

  return `
    <div class="mt-2.5">
      <div class="text-xs font-bold px-2.5 py-1 rounded text-white inline-block mb-1" style="background: ${theme.primary};">
        📸 รูปถ่ายนักกีฬา (${uniqueStudents.length} คน)
      </div>
      <div class="${gridClass}">
        ${cardsHtml}
      </div>
    </div>
  `;
}

function getUniqueStudentsFromRows(rows) {
  const seen = new Map();
  rows.forEach((r) => {
    if (r.student && !seen.has(r.student.id)) {
      seen.set(r.student.id, r.student);
    }
  });
  return Array.from(seen.values());
}

function buildRosterTableRowsHtml(rows, theme, showEventCol) {
  if (rows.length === 0) {
    return `<tr><td colspan="${showEventCol ? 7 : 6}" class="border border-zinc-400 p-3 text-center text-zinc-400">ยังไม่ได้จัดตัวนักกีฬา</td></tr>`;
  }

  return rows
    .map((r, idx) => {
      const st = r.student;
      if (!st) {
        if (showEventCol) {
          return `
          <tr>
            <td class="border border-zinc-400 px-1.5 py-1 text-center">${idx + 1}</td>
            <td class="border border-zinc-400 px-2 py-1 font-semibold text-zinc-600">${escapeHtml(r.labelCol)}</td>
            <td class="border border-zinc-400 px-1.5 py-1 text-center font-bold">${escapeHtml(r.slotLabel)}</td>
            <td class="border border-zinc-400 px-2 py-1 text-zinc-400 italic" colspan="4">ยังไม่ได้จัดตัวนักกีฬา</td>
          </tr>
        `;
        }
        return `
          <tr>
            <td class="border border-zinc-400 px-1.5 py-1 text-center">${idx + 1}</td>
            <td class="border border-zinc-400 px-1.5 py-1 text-center font-bold">${escapeHtml(r.slotLabel)}</td>
            <td class="border border-zinc-400 px-2 py-1 text-zinc-400 italic" colspan="4">ยังไม่ได้จัดตัวนักกีฬา</td>
          </tr>
        `;
      }

      return `
      <tr>
        <td class="border border-zinc-400 px-1.5 py-1 text-center font-semibold">${idx + 1}</td>
        ${
          showEventCol
            ? `<td class="border border-zinc-400 px-2 py-1 text-xs font-semibold text-zinc-800">${escapeHtml(r.labelCol)} <span class="text-[10px] text-zinc-500 font-normal">(${escapeHtml(r.group)} • ช่อง ${escapeHtml(r.lane)})</span></td>`
            : `<td class="border border-zinc-400 px-1.5 py-1 text-center font-bold" style="color: ${theme.text};">${escapeHtml(r.slotLabel)}</td>`
        }
        ${
          showEventCol
            ? `<td class="border border-zinc-400 px-1.5 py-1 text-center text-xs font-bold" style="color: ${theme.text};">${escapeHtml(r.slotLabel)}</td>`
            : ""
        }
        <td class="border border-zinc-400 px-2 py-1 font-semibold text-zinc-900">${escapeHtml(st.fullName)}</td>
        <td class="border border-zinc-400 px-1.5 py-1 text-center">${escapeHtml(st.className)}</td>
        <td class="border border-zinc-400 px-1.5 py-1 text-center text-xs">${escapeHtml(st.dob)}</td>
        <td class="border border-zinc-400 px-1.5 py-1 text-center text-xs">${escapeHtml(st.citizenId || "-")}</td>
      </tr>
    `;
    })
    .join("");
}

function buildIndividualTablesHtml(trackRows, fieldRows, theme) {
  const trackSectionHtml =
    trackRows.length > 0
      ? `
    <div class="mb-2">
      <div class="text-xs font-bold px-2.5 py-1 rounded-t text-white" style="background: ${theme.primary};">
        🏃 หมวด ก: ประเภทลู่ (วิ่งเดี่ยว)
      </div>
      <table class="w-full border-collapse text-xs">
        <thead>
          <tr style="background: ${theme.light}; color: ${theme.text};">
            <th class="border border-zinc-400 px-1 py-1 w-7">ที่</th>
            <th class="border border-zinc-400 px-1.5 py-1 w-48">รายการแข่งขัน</th>
            <th class="border border-zinc-400 px-1 py-1 w-14">ตำแหน่ง</th>
            <th class="border border-zinc-400 px-1.5 py-1">ชื่อ - นามสกุล</th>
            <th class="border border-zinc-400 px-1 py-1 w-10">ชั้น</th>
            <th class="border border-zinc-400 px-1 py-1 w-20">ว/ด/ป เกิด</th>
            <th class="border border-zinc-400 px-1 py-1 w-28">เลขประชาชน</th>
          </tr>
        </thead>
        <tbody>
          ${buildRosterTableRowsHtml(trackRows, theme, true)}
        </tbody>
      </table>
    </div>
  `
      : "";

  const fieldSectionHtml =
    fieldRows.length > 0
      ? `
    <div class="mb-2">
      <div class="text-xs font-bold px-2.5 py-1 rounded-t text-white" style="background: ${theme.primary};">
        🎯 หมวด ข: ประเภทลาน (กระโดดไกล / ทุ่มน้ำหนัก / เตะบอล)
      </div>
      <table class="w-full border-collapse text-xs">
        <thead>
          <tr style="background: ${theme.light}; color: ${theme.text};">
            <th class="border border-zinc-400 px-1 py-1 w-7">ที่</th>
            <th class="border border-zinc-400 px-1.5 py-1 w-48">รายการแข่งขัน</th>
            <th class="border border-zinc-400 px-1 py-1 w-14">ตำแหน่ง</th>
            <th class="border border-zinc-400 px-1.5 py-1">ชื่อ - นามสกุล</th>
            <th class="border border-zinc-400 px-1 py-1 w-10">ชั้น</th>
            <th class="border border-zinc-400 px-1 py-1 w-20">ว/ด/ป เกิด</th>
            <th class="border border-zinc-400 px-1 py-1 w-28">เลขประชาชน</th>
          </tr>
        </thead>
        <tbody>
          ${buildRosterTableRowsHtml(fieldRows, theme, true)}
        </tbody>
      </table>
    </div>
  `
      : "";

  return `${trackSectionHtml}${fieldSectionHtml}`;
}

function renderIndividualPackagePages(ageGroup, gender, trackEvents, fieldEvents, includeEvidence) {
  const theme = AGE_PRINT_THEMES[ageGroup] || AGE_PRINT_THEMES[10];
  const pkgTitle = `รายการแข่งเดี่ยว รุ่น ${ageGroup} ปี ${gender}`;

  const toRowEntries = (evList) => {
    const out = [];
    evList.forEach((ev) => {
      const assigned = (ev.athletes || []).filter((a) => a.studentId);
      if (assigned.length === 0) {
        out.push({
          labelCol: ev.name,
          slotLabel: "ตัวจริง",
          group: ev.group,
          lane: ev.lane,
          student: null
        });
      } else {
        assigned.forEach((a) => {
          const st = studentsList.find((s) => s.id === a.studentId);
          out.push({
            labelCol: ev.name,
            slotLabel: a.slotLabel,
            group: ev.group,
            lane: ev.lane,
            student: st || null
          });
        });
      }
    });
    return out;
  };

  const trackRows = toRowEntries(trackEvents).map((r) => ({ ...r, section: "track" }));
  const fieldRows = toRowEntries(fieldEvents).map((r) => ({ ...r, section: "field" }));
  const allRows = [...trackRows, ...fieldRows];
  const uniqueStudents = getUniqueStudentsFromRows(allRows);

  // Estimate whether tables + separated portrait grid + signature fit on 1 A4 page (~270mm)
  const tablesEstH =
    22 +
    (trackRows.length > 0 ? 14 : 0) +
    (fieldRows.length > 0 ? 14 : 0) +
    allRows.length * 7;
  const cols = uniqueStudents.length > 8 ? 5 : 4;
  const portraitRowsCnt = uniqueStudents.length > 0 ? Math.ceil(uniqueStudents.length / cols) : 0;
  const portraitsEstH = portraitRowsCnt > 0 ? 10 + portraitRowsCnt * (cols === 4 ? 51 : 45) : 0;
  const signatureEstH = 26;

  let html = "";

  if (tablesEstH + portraitsEstH + signatureEstH <= 270) {
    // Everything (Top Tables + Large Bottom Portrait Grid + ผอ. Signature) fits on 1 page!
    html += `
      <div class="a4-page">
        <div>
          ${renderFormalHeader(
            theme,
            "แบบส่งรายชื่อนักกรีฑา ประเภทเดี่ยว (แยกลู่และลาน)",
            pkgTitle,
            "เชียงกลางเกมส์ ปีการศึกษา 2569"
          )}
          ${buildIndividualTablesHtml(trackRows, fieldRows, theme)}
          ${renderPortraitPhotoSection(uniqueStudents, theme)}
        </div>
        ${renderDirectorSingleFooterBox()}
      </div>
    `;
  } else {
    // Split tables cleanly on page 1a, portraits + signature on page 1b (paginating tables if huge)
    const MAX_TABLE_ROWS = 24;
    const chunks = [];
    for (let i = 0; i < allRows.length; i += MAX_TABLE_ROWS) {
      chunks.push(allRows.slice(i, i + MAX_TABLE_ROWS));
    }
    if (chunks.length === 0) chunks.push([]);

    chunks.forEach((chunk, idx) => {
      const cTrack = chunk.filter((r) => r.section === "track");
      const cField = chunk.filter((r) => r.section === "field");
      html += `
        <div class="a4-page">
          <div>
            ${renderFormalHeader(
              theme,
              "แบบส่งรายชื่อนักกรีฑา ประเภทเดี่ยว (แยกลู่และลาน)",
              `${pkgTitle}${chunks.length > 1 ? ` (ตาราง ${idx + 1}/${chunks.length})` : ""}`,
              "เชียงกลางเกมส์ ปีการศึกษา 2569"
            )}
            ${buildIndividualTablesHtml(cTrack, cField, theme)}
          </div>
          ${uniqueStudents.length === 0 && idx === chunks.length - 1 ? renderDirectorSingleFooterBox() : `<div></div>`}
        </div>
      `;
    });

    if (uniqueStudents.length > 0) {
      // Chunk portraits max 20 per page
      const MAX_PORTRAITS = 20;
      for (let p = 0; p < uniqueStudents.length; p += MAX_PORTRAITS) {
        const pSlice = uniqueStudents.slice(p, p + MAX_PORTRAITS);
        const isLastP = p + MAX_PORTRAITS >= uniqueStudents.length;
        html += `
          <div class="a4-page">
            <div>
              ${renderFormalHeader(
                theme,
                "รูปถ่ายนักกรีฑา ประเภทเดี่ยว",
                `${pkgTitle} — รูปถ่ายนักกีฬา`,
                "เชียงกลางเกมส์ ปีการศึกษา 2569"
              )}
              ${renderPortraitPhotoSection(pSlice, theme)}
            </div>
            ${isLastP ? renderDirectorSingleFooterBox() : `<div></div>`}
          </div>
        `;
      }
    }
  }

  if (includeEvidence) {
    const uniqueMap = new Map();
    [...trackEvents, ...fieldEvents].forEach((ev) => {
      (ev.athletes || []).forEach((a) => {
        if (!a.studentId) return;
        const st = studentsList.find((s) => s.id === a.studentId);
        if (!st) return;
        const tag = `${ev.name.replace(/\s+รุ่น\s+\d+\s+ปี.*/, "")} (${a.slotLabel})`;
        if (!uniqueMap.has(st.id)) {
          uniqueMap.set(st.id, { student: st, tags: [tag] });
        } else {
          uniqueMap.get(st.id).tags.push(tag);
        }
      });
    });

    const evidenceItems = Array.from(uniqueMap.values()).map((entry) => ({
      student: entry.student,
      eventSummary: entry.tags.join(", ")
    }));

    html += buildEvidencePagesHtml(pkgTitle, ageGroup, evidenceItems, `ind_${ageGroup}_${gender}`);
  }

  return html;
}

function renderRelayPackagePages(ev, includeEvidence) {
  const theme = AGE_PRINT_THEMES[ev.ageGroup] || AGE_PRINT_THEMES[10];
  const assigned = (ev.athletes || []).filter((a) => a.studentId);

  const rosterRows = assigned.map((a) => ({
    labelCol: ev.name,
    slotLabel: a.slotLabel,
    group: ev.group,
    lane: ev.lane,
    student: studentsList.find((s) => s.id === a.studentId) || null
  }));
  const uniqueStudents = getUniqueStudentsFromRows(rosterRows);

  let html = `
    <div class="a4-page">
      <div>
        ${renderFormalHeader(
          theme,
          "แบบส่งรายชื่อนักกรีฑา ประเภทวิ่งผลัด เชียงกลางเกมส์ 2569",
          `${ev.name}`,
          `${ev.group} • ช่องวิ่งที่ ${ev.lane} (รุ่น ${ev.ageGroup} ปี)`
        )}

        <table class="w-full border-collapse text-xs">
          <thead>
            <tr style="background: ${theme.primary}; color: #ffffff;">
              <th class="border border-zinc-500 px-1.5 py-1.5 w-8">ที่</th>
              <th class="border border-zinc-500 px-1.5 py-1.5 w-16">ตำแหน่ง/ไม้</th>
              <th class="border border-zinc-500 px-2 py-1.5">ชื่อ - นามสกุล นักเรียน</th>
              <th class="border border-zinc-500 px-1.5 py-1.5 w-12">ชั้น</th>
              <th class="border border-zinc-500 px-1.5 py-1.5 w-24">ว/ด/ป เกิด</th>
              <th class="border border-zinc-500 px-1.5 py-1.5 w-32">เลขประจำตัวประชาชน</th>
            </tr>
          </thead>
          <tbody>
            ${buildRosterTableRowsHtml(rosterRows, theme, false)}
          </tbody>
        </table>

        ${renderPortraitPhotoSection(uniqueStudents, theme)}
      </div>

      ${renderDirectorSingleFooterBox()}
    </div>
  `;

  if (includeEvidence && assigned.length > 0) {
    const evidenceItems = assigned
      .map((a) => {
        const st = studentsList.find((s) => s.id === a.studentId);
        if (!st) return null;
        return {
          student: st,
          eventSummary: `${a.slotLabel}`
        };
      })
      .filter(Boolean);

    html += buildEvidencePagesHtml(ev.name, ev.ageGroup, evidenceItems, ev.id);
  }

  return html;
}

// ==================== VERSION 2 PRINT FORMAT (OFFICIAL MATRIX FORM) ====================
const V2_AGE_ORDER = [12, 10, 8, 6];

const V2_COLUMN_SPECS = {
  12: [
    { label: "80", match: (e) => e.category === "วิ่งเดี่ยว" && e.name.includes("80 เมตร") && !e.name.includes("800") },
    { label: "100", match: (e) => e.category === "วิ่งเดี่ยว" && e.name.includes("100 เมตร") },
    { label: "200", match: (e) => e.category === "วิ่งเดี่ยว" && e.name.includes("200 เมตร") },
    { label: "800", match: (e) => e.category === "วิ่งเดี่ยว" && e.name.includes("800 เมตร") },
    { label: "4x100", match: (e) => e.category === "วิ่งผลัด" && e.name.includes("4 × 100") },
    { label: "5x80", match: (e) => e.category === "วิ่งผลัด" && e.name.includes("5 × 80") },
    { label: "กระโดด<br>ไกล", match: (e) => e.category === "กระโดดไกล" },
    { label: "ทุ่ม<br>น้ำหนัก", match: (e) => e.category === "ทุ่มน้ำหนัก" }
  ],
  10: [
    { label: "60", match: (e) => e.category === "วิ่งเดี่ยว" && e.name.includes("60 เมตร") },
    { label: "80", match: (e) => e.category === "วิ่งเดี่ยว" && e.name.includes("80 เมตร") },
    { label: "100", match: (e) => e.category === "วิ่งเดี่ยว" && e.name.includes("100 เมตร") },
    { label: "4x100", match: (e) => e.category === "วิ่งผลัด" && e.name.includes("4 × 100") },
    { label: "5x80", match: (e) => e.category === "วิ่งผลัด" && e.name.includes("5 × 80") },
    { label: "8x50", match: (e) => e.category === "วิ่งผลัด" && e.name.includes("8 × 50") },
    { label: "กระโดด<br>ไกล", match: (e) => e.category === "กระโดดไกล" }
  ],
  8: [
    { label: "60", match: (e) => e.category === "วิ่งเดี่ยว" && e.name.includes("60 เมตร") },
    { label: "80", match: (e) => e.category === "วิ่งเดี่ยว" && e.name.includes("80 เมตร") },
    { label: "5x80", match: (e) => e.category === "วิ่งผลัด" && e.name.includes("5 × 80") },
    { label: "8x50", match: (e) => e.category === "วิ่งผลัด" && e.name.includes("8 × 50") },
    { label: "กระโดดไกล", match: (e) => e.category === "กระโดดไกล" }
  ],
  6: [
    { label: "30", match: (e) => e.category === "วิ่งเดี่ยว" && e.name.includes("30 เมตร") },
    { label: "50", match: (e) => e.category === "วิ่งเดี่ยว" && e.name.includes("50 เมตร") },
    { label: "5x20", match: (e) => e.category === "วิ่งผลัด" && e.name.includes("5 × 20") },
    { label: "เตะบอล<br>กระทบเป้า", match: (e) => e.category === "เตะบอลกระทบเป้า" },
    { label: "ยืนกระโดดไกล", match: (e) => e.category === "กระโดดไกล" }
  ]
};

function getV2PackageTitle(ageGroup, gender) {
  return ageGroup === 6
    ? `รุ่นอายุไม่เกิน 6 ปี${gender}ระดับชั้นอนุบาล`
    : `รุ่นอายุไม่เกิน ${ageGroup} ปี${gender}`;
}

function renderV2Header(titleText, theme, pageSuffix = "") {
  return `
    <div class="rounded-lg px-4 py-1.5 text-center text-white mb-2 shadow-sm" style="background: ${theme.gradient};">
      <div class="text-base font-bold leading-snug">${escapeHtml(titleText)}${escapeHtml(pageSuffix)}</div>
      <div class="text-xs font-semibold" style="color: ${theme.subtext};">โรงเรียนบ้านส้อเด่นพัฒนา</div>
    </div>
  `;
}

function getV2PortraitSizing(count) {
  const cfgCols = printLayoutConfig.portraitCols || "auto";
  const cfgSize = printLayoutConfig.portraitSize || "auto";

  let colsNum;
  if (cfgCols !== "auto") {
    colsNum = Number(cfgCols);
  } else if (count <= 4) {
    colsNum = 4;
  } else if (count <= 10) {
    colsNum = 5;
  } else {
    colsNum = 6;
  }

  let imgClass;
  let rowHeightMm;
  if (cfgSize !== "auto") {
    imgClass = `portrait-img-${cfgSize}`;
    rowHeightMm = cfgSize === "xl" ? 56 : cfgSize === "lg" ? 50 : 44;
  } else if (count <= 5) {
    imgClass = "portrait-img-lg";
    rowHeightMm = 50;
  } else if (count <= 10) {
    imgClass = "portrait-img-md";
    rowHeightMm = 43;
  } else if (count <= 12) {
    imgClass = "portrait-img-sm";
    rowHeightMm = 37;
  } else {
    imgClass = "portrait-img-xs";
    rowHeightMm = 33;
  }

  const rowsCnt = count > 0 ? Math.ceil(count / colsNum) : 0;
  return {
    colsNum,
    imgClass,
    estHeightMm: rowsCnt > 0 ? rowsCnt * rowHeightMm + 4 : 0
  };
}

function renderV2PortraitGrid(uniqueStudents, sizing) {
  if (!uniqueStudents || uniqueStudents.length === 0) return "";
  const cardsHtml = uniqueStudents
    .map((st) => {
      const pSrc = getStudentPhoto(st);
      const hasP = hasStudentPhoto(st);
      return `
      <div class="portrait-card" style="padding: 1mm;">
        ${
          pSrc
            ? `<img src="${pSrc}" class="${sizing.imgClass}" alt="${escapeHtml(st.shortName)}">`
            : hasP
            ? `<div class="${sizing.imgClass} flex items-center justify-center text-[9px] text-orange-600 animate-pulse">⏳ โหลด...</div>`
            : `<div class="${sizing.imgClass} flex items-center justify-center text-[9px] text-zinc-400">ไม่มีรูปถ่าย</div>`
        }
        <div class="text-[10px] font-bold text-zinc-900 mt-0.5 leading-tight truncate w-full">${escapeHtml(st.shortName)}</div>
        ${
          hasP
            ? `<button onclick="openRecropModal('${st.id}', 'photoData')" class="no-print mt-0.5 px-1.5 py-0 text-[9px] bg-orange-50 hover:bg-orange-100 text-orange-800 border border-orange-200 rounded font-semibold">✂️ ครอป</button>`
            : ""
        }
      </div>
    `;
    })
    .join("");

  return `
    <div class="portrait-grid portrait-grid-${sizing.colsNum} mb-2" style="gap: 2mm; margin-top: 0;">
      ${cardsHtml}
    </div>
  `;
}

function getV2CellMark(ev, studentId) {
  if (!ev) return "";
  const matches = (ev.athletes || []).filter((a) => a.studentId === studentId);
  if (matches.length === 0) return "";

  if (ev.category === "วิ่งผลัด") {
    return matches.map((m) => m.slotLabel).join(", ");
  }
  const hasReserveOnly = matches.every((m) => m.slotLabel.includes("สำรอง"));
  return hasReserveOnly ? "สำรอง" : "✓";
}

function getV2AutoRemark(student, ageGroup) {
  if (Number(student.minAgeGroup) < Number(ageGroup)) {
    return `${student.minAgeGroup}ปีขึ้นช่วย`;
  }
  if (Number(ageGroup) === 6 && student.className === "ป.1") {
    return "ป.1 ช่วยรุ่น 6 ปี";
  }
  return "";
}

function renderV2MatrixTable(rowsSubset, columns, colEvents, ageGroup, theme) {
  const headersHtml = columns
    .map(
      (col) => `
      <th class="border border-zinc-600 px-1 py-1 text-center text-[11px] font-bold text-white leading-tight" style="background: ${theme.primary}; min-width: 11mm;">
        ${col.label}
      </th>`
    )
    .join("");

  const bodyHtml =
    rowsSubset.length > 0
      ? rowsSubset
          .map((st) => {
            const cellsHtml = colEvents
              .map((ev) => {
                const mark = getV2CellMark(ev, st.id);
                return `<td class="border border-zinc-500 px-1 py-1 text-center font-bold text-xs" style="color: ${mark ? theme.text : "#27272a"};">${escapeHtml(mark)}</td>`;
              })
              .join("");

            return `
            <tr>
              <td class="border border-zinc-500 px-2 py-1 font-semibold text-zinc-900 whitespace-nowrap text-xs">${escapeHtml(st.shortName)}</td>
              ${cellsHtml}
              <td class="border border-zinc-500 px-1.5 py-1 text-center text-[11px] text-zinc-700"></td>
            </tr>
          `;
          })
          .join("")
      : Array.from({ length: 5 })
          .map(
            () => `
          <tr>
            <td class="border border-zinc-500 px-2 py-2.5 text-zinc-400 text-xs">&nbsp;</td>
            ${columns.map(() => `<td class="border border-zinc-500 px-1 py-2.5"></td>`).join("")}
            <td class="border border-zinc-500 px-1.5 py-2.5"></td>
          </tr>
        `
          )
          .join("");

  return `
    <table class="w-full border-collapse text-xs">
      <thead>
        <tr>
          <th class="v2-diag-cell border border-zinc-600 font-bold" style="background: ${theme.light}; color: ${theme.text}; width: 46mm;">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" style="position:absolute; inset:0; width:100%; height:100%; pointer-events:none;">
              <line x1="0" y1="0" x2="100" y2="100" stroke="${theme.primary}" stroke-width="1.5" />
            </svg>
            <span style="position:absolute; top:1.2mm; right:2mm; font-size:10px;">รายการ</span>
            <span style="position:absolute; bottom:1.2mm; left:2mm; font-size:10px;">ชื่อ-สกุล</span>
          </th>
          ${headersHtml}
          <th class="border border-zinc-600 px-1.5 py-1 text-center text-[11px] font-bold text-white" style="background: ${theme.primary}; min-width: 24mm;">
            หมายเหตุ
          </th>
        </tr>
      </thead>
      <tbody>
        ${bodyHtml}
      </tbody>
    </table>
  `;
}

function renderV2AgeGenderPackage(ageGroup, gender, scope, includeEvidence) {
  const theme = AGE_PRINT_THEMES[ageGroup] || AGE_PRINT_THEMES[10];
  const columns = V2_COLUMN_SPECS[ageGroup] || [];
  const pkgEvents = eventsList.filter(
    (ev) => Number(ev.ageGroup) === ageGroup && ev.gender === gender
  );

  // Match each matrix column to its event object
  const colEvents = columns.map((col) => pkgEvents.find((ev) => col.match(ev)) || null);

  // Deduplicate all assigned athletes across this (ageGroup, gender)
  const athleteIdsSet = new Set();
  const studentEventTags = new Map();

  pkgEvents.forEach((ev) => {
    (ev.athletes || []).forEach((a) => {
      if (!a.studentId) return;
      athleteIdsSet.add(a.studentId);
      const shortEv = ev.name.replace(/\s+รุ่น\s+\d+\s+ปี.*/, "").trim();
      const tag = ev.category === "วิ่งผลัด" ? `${shortEv} (${a.slotLabel})` : shortEv;
      if (!studentEventTags.has(a.studentId)) studentEventTags.set(a.studentId, [tag]);
      else studentEventTags.get(a.studentId).push(tag);
    });
  });

  if (scope === "assigned" && athleteIdsSet.size === 0) {
    return "";
  }

  const uniqueStudents = studentsList
    .filter((s) => athleteIdsSet.has(s.id))
    .sort((a, b) => (a.no || 0) - (b.no || 0));

  const titleText = getV2PackageTitle(ageGroup, gender);
  const sizing = getV2PortraitSizing(uniqueStudents.length);

  // Compute exact capacity on Page 1 so portraits + table + signature fit within 270mm
  const HEADER_H = 16;
  const THEAD_H = 12;
  const ROW_H = 6.6;
  const SIG_H = 24;
  const MAX_BODY_H = 270;

  const firstPageAvailForRows = MAX_BODY_H - HEADER_H - sizing.estHeightMm - THEAD_H - SIG_H;
  const maxRowsPage1 = Math.max(4, Math.floor(firstPageAvailForRows / ROW_H));

  let html = "";

  if (uniqueStudents.length <= maxRowsPage1) {
    html += `
      <div class="a4-page">
        <div>
          ${renderV2Header(titleText, theme)}
          ${renderV2PortraitGrid(uniqueStudents, sizing)}
          ${renderV2MatrixTable(uniqueStudents, columns, colEvents, ageGroup, theme)}
        </div>
        ${renderDirectorSingleFooterBox()}
      </div>
    `;
  } else {
    // Split cleanly with repeated header and repeated table header (never leave orphan rows without header)
    const firstChunkRowsMax = Math.max(6, Math.floor((MAX_BODY_H - HEADER_H - sizing.estHeightMm - THEAD_H - 4) / ROW_H));
    const page1Rows = uniqueStudents.slice(0, firstChunkRowsMax);
    const remaining = uniqueStudents.slice(firstChunkRowsMax);
    const contRowsPerPage = Math.max(18, Math.floor((MAX_BODY_H - HEADER_H - THEAD_H - SIG_H) / ROW_H));

    const contChunks = [];
    for (let i = 0; i < remaining.length; i += contRowsPerPage) {
      contChunks.push(remaining.slice(i, i + contRowsPerPage));
    }

    html += `
      <div class="a4-page">
        <div>
          ${renderV2Header(titleText, theme, ` (หน้า 1/${1 + contChunks.length})`)}
          ${renderV2PortraitGrid(uniqueStudents, sizing)}
          ${renderV2MatrixTable(page1Rows, columns, colEvents, ageGroup, theme)}
        </div>
        <div></div>
      </div>
    `;

    contChunks.forEach((chunk, idx) => {
      const isLast = idx === contChunks.length - 1;
      html += `
        <div class="a4-page">
          <div>
            ${renderV2Header(titleText, theme, ` (หน้า ${idx + 2}/${1 + contChunks.length})`)}
            ${renderV2MatrixTable(chunk, columns, colEvents, ageGroup, theme)}
          </div>
          ${isLast ? renderDirectorSingleFooterBox() : `<div></div>`}
        </div>
      `;
    });
  }

  if (includeEvidence && uniqueStudents.length > 0) {
    const evidenceItems = uniqueStudents.map((st) => ({
      student: st,
      eventSummary: (studentEventTags.get(st.id) || []).join(", ")
    }));
    html += buildEvidencePagesHtml(titleText, ageGroup, evidenceItems, `v2_${ageGroup}_${gender}`);
  }

  return html;
}

function renderBookCoverPageHtml(scope, categoryMode) {
  const targetAges =
    activePrintVersion === "v2"
      ? scope.startsWith("age_")
        ? [Number(scope.replace("age_", ""))]
        : V2_AGE_ORDER
      : scope.startsWith("age_")
      ? [Number(scope.replace("age_", ""))]
      : AGE_GROUPS;

  let filteredEvents = eventsList.filter((ev) => targetAges.includes(Number(ev.ageGroup)));
  if (activePrintVersion !== "v2") {
    if (categoryMode === "individual") {
      filteredEvents = filteredEvents.filter((ev) => ev.category !== "วิ่งผลัด");
    } else if (categoryMode === "relay") {
      filteredEvents = filteredEvents.filter((ev) => ev.category === "วิ่งผลัด");
    }
  }
  if (scope === "assigned") {
    filteredEvents = filteredEvents.filter((ev) => (ev.athletes || []).some((a) => a.studentId));
  }

  const uniqueStudentIds = new Set();
  const activeAgesSet = new Set();
  filteredEvents.forEach((ev) => {
    const assigned = (ev.athletes || []).filter((a) => a.studentId);
    if (assigned.length > 0 || scope !== "assigned") {
      activeAgesSet.add(Number(ev.ageGroup));
    }
    assigned.forEach((a) => uniqueStudentIds.add(a.studentId));
  });

  const sortedAges = [...activeAgesSet].sort((a, b) => a - b);
  const ageBadgesHtml =
    sortedAges.length > 0
      ? sortedAges
          .map((age) => {
            const theme = AGE_PRINT_THEMES[age] || AGE_PRINT_THEMES[10];
            return `<span class="px-3 py-1 rounded-full text-xs font-bold text-white" style="background: ${theme.primary};">${escapeHtml(theme.label)}</span>`;
          })
          .join("")
      : `<span class="px-3 py-1 rounded-full text-xs font-bold bg-zinc-700 text-white">ทุกรุ่นอายุ</span>`;

  const scopeLabelMap = {
    assigned: "ชุดที่จัดตัวนักกีฬาแล้ว",
    age_6: "รุ่นอายุ 6 ปี (อนุบาล)",
    age_8: "รุ่นอายุ 8 ปี",
    age_10: "รุ่นอายุ 10 ปี",
    age_12: "รุ่นอายุ 12 ปี",
    all: "ทุกรายการทั้งหมด"
  };
  const scopeLabel = scopeLabelMap[scope] || scopeLabelMap.assigned;
  const formatVersionLabel =
    activePrintVersion === "v2"
      ? "แบบฟอร์มตารางรวม (เวอร์ชัน 2)"
      : "แบบฟอร์มแยกประเภท (เวอร์ชัน 1)";

  return `
    <div class="a4-page" style="border: 2px solid #ea580c; border-radius: 6px; padding: 14mm 16mm;">
      <div class="flex justify-between items-center pb-3 border-b-2 border-orange-500">
        <div class="flex items-center gap-3">
          <div class="px-4 py-1.5 rounded-lg font-bold text-lg text-white" style="background: linear-gradient(135deg, #c2410c, #ea580c);">
            ส.ด. 2569
          </div>
          <div>
            <div class="text-sm font-bold text-zinc-700">โรงเรียนบ้านส้อเด่นพัฒนา</div>
            <div class="text-xs text-zinc-500">กลุ่มโรงเรียน / อำเภอเชียงกลาง • ปีการศึกษา 2569</div>
          </div>
        </div>
        <div class="text-right text-xs font-semibold text-zinc-600">
          ${escapeHtml(formatVersionLabel)}
        </div>
      </div>

      <div class="my-auto py-8 flex flex-col items-center text-center space-y-6">
        <div class="w-24 h-1.5 rounded-full bg-orange-600"></div>

        <div class="space-y-2">
          <div class="text-sm font-bold tracking-wide text-orange-700">
            เอกสารประกอบการแข่งขันกรีฑานักเรียน
          </div>
          <h1 class="text-3xl font-bold text-zinc-900 leading-snug">
            เอกสารลงทะเบียนนักกรีฑา<br>และหลักฐานประกอบการแข่งขัน
          </h1>
          <div class="text-xl font-bold text-orange-700 pt-2">
            การแข่งขันกรีฑานักเรียน "เชียงกลางเกมส์ 2569"
          </div>
        </div>

        <div class="w-full max-w-md bg-zinc-50 border border-zinc-300 rounded-xl p-5 space-y-3">
          <div class="text-lg font-bold text-zinc-900">โรงเรียนบ้านส้อเด่นพัฒนา</div>
          <div class="text-xs font-semibold text-zinc-600">ขอบเขตเอกสาร: ${escapeHtml(scopeLabel)}</div>
          <div class="flex flex-wrap justify-center gap-1.5 pt-1">
            ${ageBadgesHtml}
          </div>

          <div class="grid grid-cols-3 gap-2 pt-3 border-t border-zinc-200 text-center">
            <div class="bg-white border border-zinc-200 rounded-lg py-2 px-1">
              <div class="text-xl font-bold text-orange-700">${sortedAges.length}</div>
              <div class="text-[11px] font-semibold text-zinc-600">รุ่นอายุ</div>
            </div>
            <div class="bg-white border border-zinc-200 rounded-lg py-2 px-1">
              <div class="text-xl font-bold text-zinc-800">${filteredEvents.length}</div>
              <div class="text-[11px] font-semibold text-zinc-600">รายการแข่งขัน</div>
            </div>
            <div class="bg-white border border-zinc-200 rounded-lg py-2 px-1">
              <div class="text-xl font-bold text-emerald-700">${uniqueStudentIds.size}</div>
              <div class="text-[11px] font-semibold text-zinc-600">นักกีฬา (คน)</div>
            </div>
          </div>
        </div>

        <div class="w-24 h-1.5 rounded-full bg-zinc-700"></div>
      </div>

      <div class="pt-4 border-t border-zinc-300 flex justify-between items-center text-xs text-zinc-600">
        <div>ชุดเอกสารรับรองคุณสมบัติและหลักฐานนักกีฬา</div>
        <div class="font-bold text-zinc-800">โรงเรียนบ้านส้อเด่นพัฒนา • ปีการศึกษา 2569</div>
      </div>
    </div>
  `;
}

function renderPrintPagesV2(scope, includeEvidence, includeCover) {
  const container = document.getElementById("printPagesContainer");
  if (!container) return;

  const targetAges = scope.startsWith("age_")
    ? [Number(scope.replace("age_", ""))]
    : V2_AGE_ORDER;

  let pagesHtml = includeCover ? renderBookCoverPageHtml(scope, "both") : "";
  targetAges.forEach((age) => {
    GENDERS.forEach((gender) => {
      pagesHtml += renderV2AgeGenderPackage(age, gender, scope, includeEvidence);
    });
  });

  if (!pagesHtml) {
    container.innerHTML = `
      <div class="bg-white rounded-xl p-10 text-center text-zinc-500 border border-zinc-200">
        ยังไม่มีรายการแข่งขันที่จัดตัวนักกีฬาในขอบเขตที่เลือกครับ กรุณาไปที่แท็บ <b>"2. จัดตัวนักกีฬา"</b> หรือเลือกพิมพ์ <b>"ทุกรายการทั้งหมด"</b> เพื่อดูแบบฟอร์มว่างครับ
      </div>
    `;
    return;
  }

  container.innerHTML = pagesHtml;
}

function renderPrintPagesCore() {
  const scope = document.getElementById("printScopeSelect")?.value || "assigned";
  const categoryMode = document.getElementById("printCategorySelect")?.value || "both";
  const includeEvidence = document.getElementById("printIncludeEvidence")?.checked ?? true;
  const includeCover = document.getElementById("printIncludeCover")?.checked ?? false;

  if (activePrintVersion === "v2") {
    renderPrintPagesV2(scope, includeEvidence, includeCover);
    return;
  }

  const container = document.getElementById("printPagesContainer");
  if (!container) return;

  const targetAges = scope.startsWith("age_") ? [Number(scope.replace("age_", ""))] : AGE_GROUPS;
  let pagesHtml = includeCover ? renderBookCoverPageHtml(scope, categoryMode) : "";

  // 1. Individual Events Packages (Merged per Age + Gender, Track & Field separated)
  if (categoryMode === "both" || categoryMode === "individual") {
    targetAges.forEach((age) => {
      GENDERS.forEach((gender) => {
        let indEvents = eventsList.filter(
          (ev) =>
            Number(ev.ageGroup) === age &&
            ev.gender === gender &&
            ev.category !== "วิ่งผลัด"
        );

        if (scope === "assigned") {
          indEvents = indEvents.filter((ev) => (ev.athletes || []).some((a) => a.studentId));
        }

        if (indEvents.length === 0) return;

        const trackEvents = indEvents.filter((ev) => ev.category === "วิ่งเดี่ยว");
        const fieldEvents = indEvents.filter((ev) => ev.category !== "วิ่งเดี่ยว");

        pagesHtml += renderIndividualPackagePages(age, gender, trackEvents, fieldEvents, includeEvidence);
      });
    });
  }

  // 2. Relay Events Packages (1 package per Relay Event)
  if (categoryMode === "both" || categoryMode === "relay") {
    let relayEvents = eventsList.filter(
      (ev) => ev.category === "วิ่งผลัด" && targetAges.includes(Number(ev.ageGroup))
    );
    if (scope === "assigned") {
      relayEvents = relayEvents.filter((ev) => (ev.athletes || []).some((a) => a.studentId));
    }

    relayEvents.forEach((ev) => {
      pagesHtml += renderRelayPackagePages(ev, includeEvidence);
    });
  }

  if (!pagesHtml) {
    container.innerHTML = `
      <div class="bg-white rounded-xl p-10 text-center text-zinc-500 border border-zinc-200">
        ยังไม่มีรายการแข่งขันที่จัดตัวนักกีฬาในขอบเขตที่เลือกครับ กรุณาไปที่แท็บ <b>"2. จัดตัวนักกีฬา"</b> หรือเปลี่ยนขอบเขตการพิมพ์ด้านบนครับ
      </div>
    `;
    return;
  }

  container.innerHTML = pagesHtml;
}

window.renderPrintPages = async function () {
  const token = ++printRenderToken;
  const scope = document.getElementById("printScopeSelect")?.value || "assigned";
  const categoryMode = document.getElementById("printCategorySelect")?.value || "both";
  renderPrintPagesCore();

  const neededIds = collectPrintStudentIds(scope, categoryMode);
  const hasMissing = neededIds.some((id) => {
    const s = studentsList.find((x) => x.id === id);
    return s && needsMediaFetch(s);
  });

  if (hasMissing) {
    await ensureMediaLoaded(neededIds, {
      onBatchDone: () => {
        if (token === printRenderToken && activeTab === "print") {
          renderPrintPagesCore();
        }
      }
    });
  }
};

// ==================== TAB 5: LIVE RESULTS & MEDAL TALLY ====================
function renderResultsTab() {
  const gold = eventsList.filter((e) => e.resultMedal === "gold").length;
  const silver = eventsList.filter((e) => e.resultMedal === "silver").length;
  const bronze = eventsList.filter((e) => e.resultMedal === "bronze").length;

  const gEl = document.getElementById("medal-gold-count");
  if (!gEl) return;
  gEl.textContent = gold;
  document.getElementById("medal-silver-count").textContent = silver;
  document.getElementById("medal-bronze-count").textContent = bronze;
  document.getElementById("medal-total-count").textContent = gold + silver + bronze;

  renderResultsList();
}

window.setResultFilter = function (mode) {
  activeResultFilter = mode;
  document.querySelectorAll(".res-filter-btn").forEach((b) => {
    const match = b.dataset.res === mode;
    b.className = `res-filter-btn px-3 py-1 rounded-lg text-sm font-semibold ${
      match ? "bg-orange-600 text-white" : "bg-zinc-100 text-zinc-700"
    }`;
  });
  renderResultsList();
};

window.renderResultsList = function () {
  const search = (document.getElementById("resultSearchInput")?.value || "").trim().toLowerCase();
  const filtered = eventsList.filter((ev) => {
    const hasResult = Boolean(ev.resultMedal);
    if (activeResultFilter === "completed" && !hasResult) return false;
    if (activeResultFilter === "pending" && hasResult) return false;
    if (search && !ev.name.toLowerCase().includes(search)) return false;
    return true;
  });

  const container = document.getElementById("resultsListContainer");
  if (!container) return;

  container.innerHTML = filtered
    .map((ev) => {
      const m = ev.resultMedal || "";
      const athletesNames = (ev.athletes || [])
        .filter((a) => a.studentId && !a.slotLabel.includes("สำรอง"))
        .map((a) => {
          const st = studentsList.find((s) => s.id === a.studentId);
          return st ? st.shortName : "";
        })
        .filter(Boolean)
        .join(", ");

      return `
      <div class="bg-white rounded-xl border border-zinc-200 p-3 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div class="flex-1 min-w-[220px]">
          <div class="flex items-center gap-2">
            <span class="text-xs font-bold bg-zinc-700 text-white px-2 py-0.5 rounded">รุ่น ${ev.ageGroup} ปี</span>
            <span class="text-xs font-semibold text-zinc-500">${escapeHtml(ev.group)} • ช่อง ${escapeHtml(ev.lane)}</span>
          </div>
          <div class="font-bold text-zinc-900 text-base mt-1">${ev.no}. ${escapeHtml(ev.name)}</div>
          <div class="text-xs text-zinc-500">นักกีฬา: ${escapeHtml(athletesNames || "ยังไม่ระบุตัวจริง")}</div>
          ${
            m && ev.resultUpdatedBy
              ? `<div class="text-[11px] font-semibold text-emerald-700 mt-0.5">✅ บันทึกผลโดย ${escapeHtml(ev.resultUpdatedBy)}${ev.resultUpdatedAt ? ` • ${escapeHtml(ev.resultUpdatedAt)}` : ""}</div>`
              : ""
          }
        </div>

        <div class="flex flex-wrap items-center gap-1.5">
          <button onclick="saveEventResult('${ev.id}', 'gold')"
            class="px-3 py-1.5 rounded-lg text-xs font-bold border ${m === "gold" ? "bg-amber-400 text-amber-950 border-amber-500 shadow" : "bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100"}">
            🥇 ทอง (ที่ 1)
          </button>
          <button onclick="saveEventResult('${ev.id}', 'silver')"
            class="px-3 py-1.5 rounded-lg text-xs font-bold border ${m === "silver" ? "bg-zinc-400 text-white border-zinc-500 shadow" : "bg-zinc-100 text-zinc-700 border-zinc-300 hover:bg-zinc-200"}">
            🥈 เงิน (ที่ 2)
          </button>
          <button onclick="saveEventResult('${ev.id}', 'bronze')"
            class="px-3 py-1.5 rounded-lg text-xs font-bold border ${m === "bronze" ? "bg-orange-500 text-white border-orange-600 shadow" : "bg-orange-50 text-orange-800 border-orange-200 hover:bg-orange-100"}">
            🥉 ทองแดง (ที่ 3)
          </button>
          <button onclick="saveEventResult('${ev.id}', 'other')"
            class="px-3 py-1.5 rounded-lg text-xs font-bold border ${m === "other" ? "bg-zinc-700 text-white border-zinc-800 shadow" : "bg-zinc-50 text-zinc-600 border-zinc-200 hover:bg-zinc-100"}">
            ร่วมแข่ง (4+)
          </button>
          ${
            m
              ? `<button onclick="saveEventResult('${ev.id}', '')" class="px-2 py-1.5 text-xs text-red-500 hover:underline">ล้าง</button>`
              : ""
          }
        </div>
      </div>
    `;
    })
    .join("");
};

window.saveEventResult = async function (eventId, medal) {
  if (
    !requireTeacherLogin(
      () => window.saveEventResult(eventId, medal),
      "กรุณาเข้าสู่ระบบครูเพื่อบันทึกผลการแข่งขัน"
    )
  ) {
    return;
  }

  const ev = eventsList.find((e) => e.id === eventId);
  const currentMedal = (ev && ev.resultMedal) || "";
  if (currentMedal === medal) return;

  const editorName = getCurrentTeacherName();
  const labels = {
    gold: "🥇 เหรียญทอง (ที่ 1)",
    silver: "🥈 เหรียญเงิน (ที่ 2)",
    bronze: "🥉 เหรียญทองแดง (ที่ 3)",
    other: "ร่วมแข่ง (อันดับ 4+)",
    "": "ล้างผลการแข่งขัน"
  };

  const eventTitle = ev ? `${ev.no}. ${ev.name}` : "รายการนี้";
  let confirmMsg = "";
  if (medal === "") {
    confirmMsg = `ยืนยันการล้างผลการแข่งขัน?\n\nรายการ: ${eventTitle}\nผลเดิม: ${labels[currentMedal] || currentMedal}\nบันทึกในชื่อ: ${editorName}`;
  } else if (currentMedal !== "") {
    confirmMsg = `ยืนยันการเปลี่ยนผลการแข่งขัน?\n\nรายการ: ${eventTitle}\nจากเดิม: ${labels[currentMedal] || currentMedal}\nเปลี่ยนเป็น: ${labels[medal]}\nบันทึกในชื่อ: ${editorName}`;
  } else {
    confirmMsg = `ยืนยันการบันทึกผลการแข่งขัน?\n\nรายการ: ${eventTitle}\nผลที่เลือก: ${labels[medal]}\nบันทึกในชื่อ: ${editorName}`;
  }

  if (!confirm(confirmMsg)) return;

  try {
    await updateDoc(doc(db, "events", eventId), {
      resultMedal: medal,
      resultUpdatedBy: medal ? editorName : "",
      resultUpdatedAt: medal ? formatThaiTimeArabic() : ""
    });
    showToast(`อัปเดตผล: ${labels[medal]} (โดย ${editorName})`);
  } catch (err) {
    console.error("Save result error:", err);
    showToast("⚠️ บันทึกผลการแข่งขันไม่สำเร็จ กรุณาลองใหม่");
  }
};

// Start Application
initApp();
