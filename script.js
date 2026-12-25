"use strict";

/* =====================================================================
   1. GRADING RULES (edit here to change the scale for the whole app)
   ===================================================================== */
const GRADE_SCALE = [
  { min: 80, letter: "A",  point: 4.0, interp: "Excellent",      def: "Pass" },
  { min: 75, letter: "B+", point: 3.5, interp: "Very Good",      def: "Pass" },
  { min: 70, letter: "B",  point: 3.0, interp: "Good",           def: "Pass" },
  { min: 65, letter: "C+", point: 2.5, interp: "Fairly Good",    def: "Pass" },
  { min: 60, letter: "C",  point: 2.0, interp: "Average",        def: "Pass" },
  { min: 55, letter: "D+", point: 1.5, interp: "Below Average",  def: "Pass" },
  { min: 50, letter: "D",  point: 1.0, interp: "Marginal Pass",  def: "Fail" },
  { min: 45, letter: "E",  point: 0.5, interp: "Unsatisfactory", def: "Fail" },
  { min: 0,  letter: "F",  point: 0.0, interp: "Fail",           def: "Fail" }
];

// Ordered from highest to lowest. Compared against the FCGPA rounded to 2 decimals.
const CLASS_BANDS = [
  { min: 3.60, label: "1st Class" },
  { min: 3.00, label: "2nd Class Upper" },
  { min: 2.50, label: "2nd Class Lower" },
  { min: 2.01, label: "3rd Class" },
  { min: 1.00, label: "Pass" },
  { min: 0.00, label: "Fail" }
];

const SCHOOL_DOMAIN = "@htu.edu.gh";
const MIN_PASSWORD = 8;   // passwords people choose for themselves
const MIN_INITIAL = 6;    // first / reset passwords typed by the administrator (the person must change them)
const ROLE_LABEL = { admin: "Administrator", student: "Student" };

// Must match the list the server accepts.
const SECURITY_QUESTIONS = [
  "What was the name of your primary school?",
  "What is your mother's maiden name?",
  "What was the name of your first pet?",
  "In which town were you born?",
  "What is your favourite food?"
];

const MAX_ROWS = 200;       // result rows shown at once
const MAX_USER_ROWS = 100;  // account rows shown at once

function gradeFor(score) {
  return GRADE_SCALE.find(g => score >= g.min) || GRADE_SCALE[GRADE_SCALE.length - 1];
}

function classFor(fcgpa) {
  return (CLASS_BANDS.find(b => fcgpa >= b.min) || CLASS_BANDS[CLASS_BANDS.length - 1]).label;
}

// GPA = sum(grade point x credit hours) / sum(credit hours)
function computeGpa(rows) {
  const credits = rows.reduce((s, r) => s + r.credits, 0);
  if (credits === 0) return { gpa: null, credits: 0 };
  const points = rows.reduce((s, r) => s + r.point * r.credits, 0);
  return { gpa: Math.round((points / credits) * 100) / 100, credits };
}

/* =====================================================================
   2. DATA ACCESS. All data lives behind Backend (the Node server's SQLite
      database, or this browser's storage in the local version). This file
      is identical in both versions.
   ===================================================================== */
const TOKEN_KEY = "transcriptSystem.token";
let token = null;
try { token = sessionStorage.getItem(TOKEN_KEY); } catch (e) { /* storage blocked */ }

const session = { role: null, userId: null, studentId: null, name: "", initial: false, question: null };
let db = { students: [], courses: [], results: [], users: [] };
let trId = null;                    // student whose transcript the administrator is viewing
let publicInfo = { needsSetup: false, demoHint: null };
let selectedLoginRole = "admin";
let demoPassword = "";              // setup password, kept in memory only while the setup form is open
let pendingOldPassword = "";        // password just used to sign in, needed to change it at first login

async function api(method, url, body) {
  try {
    return await Backend.call(method, url, body, token);
  } catch (e) {
    if (e.status === 401 && token) {
      signOut("Your session has expired. Please sign in again.");
      throw new Error("Session expired.");
    }
    throw e;
  }
}

function normResult(r) { return { id: r.id, studentId: r.studentId, courseCode: r.courseCode, sem: r.sem, score: r.score }; }

async function refresh(...names) {
  const jobs = {
    students: async () => { db.students = await api("GET", "/api/students"); },
    courses:  async () => { db.courses = await api("GET", "/api/courses"); },
    results:  async () => { db.results = (await api("GET", "/api/results")).map(normResult); },
    users:    async () => { db.users = await api("GET", "/api/users"); }
  };
  await Promise.all(names.map(n => jobs[n]()));
}

async function loadOwnTranscript() {
  const t = await api("GET", "/api/transcript/" + encodeURIComponent(session.studentId));
  db.students = [t.student];
  db.courses = t.courses;
  db.results = t.results.map(normResult);
}

async function loadPublic() {
  try { publicInfo = await Backend.call("GET", "/api/public"); } catch (e) { publicInfo = { needsSetup: false, demoHint: null }; }
  updateLoginFields();
}

/* =====================================================================
   3. HELPERS
   ===================================================================== */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function esc(v) {
  return String(v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

let toastTimer;
function toast(msg, bad = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = "show" + (bad ? " bad" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ""; }, 3600);
}

function norm(s) { return String(s).trim().toLowerCase(); }
function semKey(level, sem) { return level + "-" + sem; }
function semLabel(key) { const [l, s] = key.split("-"); return "Level " + l + ", Semester " + s; }
function findStudent(id) { return db.students.find(s => s.id === id); }
function findCourse(code) { return db.courses.find(c => c.code === code); }
function findUser(id) { return db.users.find(u => u.id === id); }
function fmt2(n) { return n === null ? "-" : n.toFixed(2); }

// IDs and index numbers may contain digits only (leading zeros are kept)
function isDigits(v) { return /^\d+$/.test(v); }
function isSchoolEmail(v) { return /^[^\s@]+@htu\.edu\.gh$/i.test(v); }
// A student's school email is made from the Student ID
function studentEmail(id) { return id ? id + SCHOOL_DOMAIN : ""; }

function options(items, valueFn, labelFn, placeholder) {
  const head = placeholder ? '<option value="">' + esc(placeholder) + "</option>" : "";
  return head + items.map(i => '<option value="' + esc(valueFn(i)) + '">' + esc(labelFn(i)) + "</option>").join("");
}

function confirmDelete(msg) { return window.confirm(msg); }

// Runs an async handler and shows any error as a message instead of failing silently.
function guard(fn) {
  return async function (...args) {
    try { await fn.apply(this, args); }
    catch (e) { if (e.message !== "Session expired.") toast(e.message, true); }
  };
}

// Every ID / index number box removes anything that is not a digit as the user types or pastes
$$(".digits-only").forEach(el => {
  el.addEventListener("input", () => {
    const clean = el.value.replace(/\D/g, "");
    if (clean !== el.value) el.value = clean;
  });
});

$("#sq-question").innerHTML = options(SECURITY_QUESTIONS, q => q, q => q);

/* =====================================================================
   4. TRANSCRIPT LOGIC
   ===================================================================== */
function buildTranscript(studentId) {
  const student = findStudent(studentId);
  if (!student) return null;

  const rows = db.results
    .filter(r => r.studentId === studentId)
    .map(r => {
      const course = findCourse(r.courseCode);
      const g = gradeFor(r.score);
      return {
        sem: r.sem,
        code: r.courseCode,
        title: course ? course.title : "(course removed)",
        credits: course ? course.credits : 0,
        score: r.score,
        letter: g.letter,
        point: g.point,
        def: g.def
      };
    })
    .sort((a, b) => a.sem.localeCompare(b.sem) || a.code.localeCompare(b.code));

  const semesters = {};
  rows.forEach(r => { (semesters[r.sem] = semesters[r.sem] || []).push(r); });

  const semList = Object.keys(semesters).sort().map(key => ({
    key, rows: semesters[key], ...computeGpa(semesters[key])
  }));

  const total = computeGpa(rows);
  return {
    student,
    semList,
    totalCredits: total.credits,
    fcgpa: total.gpa,
    cls: total.gpa === null ? "-" : classFor(total.gpa)
  };
}

/* =====================================================================
   5. NAVIGATION + LOGIN
   ===================================================================== */
function showView(name) {
  if (!session.role) return;
  // Students can only open their own transcript and their settings
  if (session.role !== "admin" && name !== "transcript" && name !== "settings") name = "transcript";

  $$(".view").forEach(v => v.classList.toggle("active", v.id === "view-" + name));
  $$("#sidebar button[data-view]").forEach(b => b.classList.toggle("active", b.dataset.view === name));
  $("#sidebar").classList.remove("open");
  const render = {
    dashboard: renderDashboard,
    students: renderStudents,
    courses: renderCourses,
    results: renderResults,
    transcript: renderTranscript,
    settings: renderSettings
  }[name];
  if (render) Promise.resolve(render()).catch(e => { if (e.message !== "Session expired.") toast(e.message, true); });
}

/* ---- which screen is showing ---- */
function showScreen(name) {
  $("#login-view").hidden = name !== "login";
  $("#admin-setup-view").hidden = name !== "setup";
  $("#password-change-view").hidden = name !== "change";
  $("#app").hidden = name !== "app";
}

async function enterApp() {
  const admin = session.role === "admin";
  Object.assign(session, await api("GET", "/api/me"));
  if (admin) await refresh("students", "courses", "results");
  else await loadOwnTranscript();

  showScreen("app");
  $$(".admin-only").forEach(el => { el.hidden = !admin; });
  $("#local-tools").hidden = !(admin && Backend.local);
  $("#who").textContent = session.name;
  $("#who-role").textContent = ROLE_LABEL[session.role];
  showView(admin ? "dashboard" : "transcript");
}

// Called with the server's sign-in answer. A first-time or reset password must be replaced before anything else.
async function afterSignIn(r, typedPassword) {
  token = r.token;
  try { sessionStorage.setItem(TOKEN_KEY, token); } catch (x) { /* ignore */ }
  Object.assign(session, { role: r.role, userId: r.userId, studentId: r.studentId, name: r.name, initial: r.initial });
  if (session.initial) {
    pendingOldPassword = typedPassword;
    $("#password-change-form").reset();
    $("#change-password-error").textContent = "";
    showScreen("change");
    $("#new-password").focus();
    return;
  }
  await enterApp();
}

/* ---- sign-in page: role buttons, labels and hint ---- */
function updateLoginFields() {
  const student = selectedLoginRole === "student";
  const setup = !student && publicInfo.needsSetup;

  $$("[data-login-role]").forEach(b => {
    const on = b.dataset.loginRole === selectedLoginRole;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", on ? "true" : "false");
  });
  $("#admin-login-fields").hidden = student;
  $("#student-login-fields").hidden = !student;
  $("#admin-email-field").hidden = setup;
  $("#login-secret-label").textContent = setup ? "Demo password" : "Password";
  $("#login-btn").textContent = setup ? "Continue" : "Login";
  $("#forgot-link").parentElement.hidden = setup;

  let hint = "";
  if (student) {
    hint = "Use your Student ID. Your first password is your Student ID, and you will then choose a new one.";
  } else if (setup) {
    hint = publicInfo.demoHint
      ? "No administrator exists yet. Enter the demo password <code>" + esc(publicInfo.demoHint) + "</code> to set one up."
      : "No administrator exists yet. Enter the setup password to create the first administrator.";
  }
  $("#login-hint").innerHTML = hint;
}

function setLoginRole(role) {
  selectedLoginRole = role;
  $("#login-error").textContent = "";
  ["#admin-login-email", "#login-secret", "#login-student-id", "#login-student-password"].forEach(sel => { $(sel).value = ""; });
  resetPasswordToggles();
  updateLoginFields();
}

$$("[data-login-role]").forEach(b => b.addEventListener("click", () => setLoginRole(b.dataset.loginRole)));

/* ---- Show / Hide password buttons ---- */
function resetPasswordToggles() {
  $$("[data-toggle-password]").forEach(b => {
    $(b.dataset.togglePassword).type = "password";
    b.textContent = "Show";
    b.setAttribute("aria-label", "Show password");
    b.setAttribute("aria-pressed", "false");
  });
}

document.addEventListener("click", e => {
  const b = e.target.closest("[data-toggle-password]");
  if (!b) return;
  const input = $(b.dataset.togglePassword);
  const show = input.type === "password";
  input.type = show ? "text" : "password";
  b.textContent = show ? "Hide" : "Show";
  b.setAttribute("aria-label", show ? "Hide password" : "Show password");
  b.setAttribute("aria-pressed", show ? "true" : "false");
});

/* ---- switching between sign in / recover ---- */
let recoverId = null;   // set once the account's security question is showing

function showAuth(name) {
  showScreen("login");
  ["login", "recover"].forEach(n => {
    $("#" + n + "-form").hidden = n !== name;
    $("#" + n + "-error").textContent = "";
  });
  $("#recover-form").reset();
  recoverId = null;
  $("#rc-step2").hidden = true;
  $("#rc-id").readOnly = false;
  $("#rc-submit").textContent = "Find my account";
  resetPasswordToggles();
  updateLoginFields();
}

document.addEventListener("click", e => {
  const a = e.target.closest("[data-auth]");
  if (!a) return;
  e.preventDefault();
  showAuth(a.dataset.auth);
});

function forgetSession() {
  token = null;
  pendingOldPassword = "";
  demoPassword = "";
  try { sessionStorage.removeItem(TOKEN_KEY); } catch (e) { /* ignore */ }
  Object.assign(session, { role: null, userId: null, studentId: null, name: "", initial: false, question: null });
}

$("#login-form").addEventListener("submit", async e => {
  e.preventDefault();
  const err = $("#login-error");
  const btn = $("#login-btn");
  err.textContent = "";

  const student = selectedLoginRole === "student";
  const setup = !student && publicInfo.needsSetup;

  let id = "", secret = "";
  if (student) {
    id = $("#login-student-id").value.trim();
    secret = $("#login-student-password").value;
    if (!isDigits(id)) { err.textContent = "The Student ID must contain numbers only."; return; }
  } else {
    secret = $("#login-secret").value;
    if (!setup) {
      id = $("#admin-login-email").value.trim().toLowerCase();
      if (!isSchoolEmail(id)) { err.textContent = "Enter your school email, like name" + SCHOOL_DOMAIN + "."; return; }
    }
  }
  if (!secret) { err.textContent = "Please enter your password."; return; }

  btn.disabled = true;
  try {
    if (setup) {
      // Step 1 of first-time setup: prove you know the demo password, then create the account.
      await api("POST", "/api/setup/check", { password: secret });
      demoPassword = secret;
      $("#admin-setup-form").reset();
      $("#admin-setup-error").textContent = "";
      $("#login-form").reset();
      showScreen("setup");
      $("#admin-setup-email").focus();
      return;
    }
    const r = await api("POST", "/api/login", { role: selectedLoginRole, id, password: secret });
    $("#login-form").reset();
    resetPasswordToggles();
    await afterSignIn(r, secret);
  } catch (x) {
    if (!session.initial) forgetSession();
    if (x.message !== "Session expired.") err.textContent = x.message;
  } finally {
    btn.disabled = false;
  }
});

/* ---- first-time administrator setup ---- */
$("#admin-setup-form").addEventListener("submit", async e => {
  e.preventDefault();
  const err = $("#admin-setup-error");
  const btn = $("#admin-setup-btn");
  err.textContent = "";

  const email = $("#admin-setup-email").value.trim().toLowerCase();
  const pass = $("#admin-setup-password").value;
  const pass2 = $("#admin-setup-confirm").value;
  if (!isSchoolEmail(email)) { err.textContent = "Use your school email, like name" + SCHOOL_DOMAIN + "."; return; }
  if (pass.length < MIN_PASSWORD) { err.textContent = "The password must be at least " + MIN_PASSWORD + " characters."; return; }
  if (pass !== pass2) { err.textContent = "The two passwords do not match."; return; }
  if (pass === demoPassword) { err.textContent = "Choose a different password from the demo password."; return; }

  btn.disabled = true;
  try {
    const r = await api("POST", "/api/setup", { email, demoPassword, password: pass });
    $("#admin-setup-form").reset();
    resetPasswordToggles();
    demoPassword = "";
    publicInfo.needsSetup = false;
    await afterSignIn(r, pass);
  } catch (x) {
    if (!session.initial) forgetSession();
    err.textContent = x.message;
    if (/already/i.test(x.message)) { loadPublic(); }
  } finally {
    btn.disabled = false;
  }
});

$("#admin-setup-cancel").addEventListener("click", () => {
  demoPassword = "";
  $("#admin-setup-form").reset();
  resetPasswordToggles();
  showAuth("login");
});

/* ---- forced password change (first sign-in, or after an administrator reset) ---- */
$("#password-change-form").addEventListener("submit", async e => {
  e.preventDefault();
  const err = $("#change-password-error");
  const btn = $("#change-password-btn");
  err.textContent = "";

  const pass = $("#new-password").value;
  const pass2 = $("#confirm-password").value;
  if (pass.length < MIN_PASSWORD) { err.textContent = "The password must be at least " + MIN_PASSWORD + " characters."; return; }
  if (pass !== pass2) { err.textContent = "The two passwords do not match."; return; }
  if (pass === pendingOldPassword) { err.textContent = "The new password must be different from your current one."; return; }
  if (pass === session.userId || pass === session.studentId) { err.textContent = "The password must be different from your ID."; return; }

  btn.disabled = true;
  try {
    await api("POST", "/api/me/password", { old: pendingOldPassword, password: pass });
    session.initial = false;
    pendingOldPassword = "";
    $("#password-change-form").reset();
    resetPasswordToggles();
    await enterApp();
    toast("Password changed. Welcome!");
  } catch (x) {
    if (x.message !== "Session expired.") err.textContent = x.message;
  } finally {
    btn.disabled = false;
  }
});

$("#change-password-cancel").addEventListener("click", async () => {
  try { await api("POST", "/api/logout"); } catch (e) { /* signing out anyway */ }
  signOut();
});

/* ---- forgot password (two steps: find the account, then answer the question) ---- */
$("#recover-form").addEventListener("submit", async e => {
  e.preventDefault();
  const err = $("#recover-error");
  const btn = $("#rc-submit");
  err.textContent = "";
  btn.disabled = true;
  try {
    if (!recoverId) {
      const id = $("#rc-id").value.trim().toLowerCase();
      if (!isDigits(id) && !isSchoolEmail(id)) { err.textContent = "Enter a Student ID (numbers only) or your school email."; return; }
      const r = await api("POST", "/api/recover/question", { id });
      recoverId = id;
      $("#rc-question").textContent = r.question;
      $("#rc-step2").hidden = false;
      $("#rc-id").readOnly = true;
      btn.textContent = "Reset password";
      return;
    }

    const answer = $("#rc-answer").value;
    const pass = $("#rc-pass").value;
    const pass2 = $("#rc-pass2").value;
    if (!answer.trim()) { err.textContent = "Please type your answer."; return; }
    if (pass.length < MIN_PASSWORD) { err.textContent = "The new password must be at least " + MIN_PASSWORD + " characters."; return; }
    if (pass !== pass2) { err.textContent = "The two passwords do not match."; return; }

    await api("POST", "/api/recover/reset", { id: recoverId, answer, password: pass });
    showAuth("login");
    toast("Password changed. You can sign in now.");
    loadPublic();
  } catch (x) {
    err.textContent = x.message;
  } finally {
    btn.disabled = false;
  }
});

// Clears everything the signed-in user could see, then shows the sign-in page.
function signOut(message) {
  forgetSession();
  db = { students: [], courses: [], results: [], users: [] };
  trId = null;
  ["#transcript", "#students-table", "#courses-table", "#results-table", "#recent-table", "#stats", "#class-chart",
   "#users-table", "#tr-matches", "#account-info"].forEach(sel => { $(sel).innerHTML = ""; });
  $("#tr-search").value = "";
  resetStudentForm();
  resetCourseForm();
  $("#password-form").reset();
  $("#question-form").reset();
  $("#user-form").reset();
  $("#password-change-form").reset();
  $("#admin-setup-form").reset();
  $("#login-form").reset();
  selectedLoginRole = "admin";
  showAuth("login");
  if (message) $("#login-error").textContent = message;
  loadPublic();
}

$("#logout").addEventListener("click", async () => {
  try { await api("POST", "/api/logout"); } catch (e) { /* signing out anyway */ }
  signOut();
});

$("#sidebar").addEventListener("click", e => {
  const b = e.target.closest("button[data-view]");
  if (b) showView(b.dataset.view);
});

$("#menu-toggle").addEventListener("click", () => {
  $("#sidebar").classList.toggle("open");
});

// On small screens, tapping outside the open menu closes it
document.addEventListener("click", e => {
  if (!e.target.closest("#sidebar") && !e.target.closest("#menu-toggle")) $("#sidebar").classList.remove("open");
});

/* =====================================================================
   6. DASHBOARD
   ===================================================================== */
function renderDashboard() {
  const classCounts = {};
  CLASS_BANDS.forEach(b => { classCounts[b.label] = 0; });
  let graded = 0;
  db.students.forEach(s => {
    const t = buildTranscript(s.id);
    if (t && t.fcgpa !== null) { classCounts[t.cls]++; graded++; }
  });

  $("#stats").innerHTML = [
    [db.students.length, "Students"],
    [db.courses.length, "Courses"],
    [db.results.length, "Results recorded"],
    [graded, "Students with results"]
  ].map(([n, l]) => '<div class="stat"><b>' + n + "</b><span>" + l + "</span></div>").join("");

  const max = Math.max(1, ...Object.values(classCounts));
  $("#class-chart").innerHTML = Object.entries(classCounts).map(([label, n]) =>
    '<div class="bar-row"><span>' + esc(label) + '</span><div class="bar-track"><div class="bar-fill" style="width:' +
    (n / max * 100) + '%"></div></div><b>' + n + "</b></div>"
  ).join("");

  const recent = db.results.slice(-5).reverse();
  $("#recent-table").innerHTML = recent.length
    ? "<tr><th>Student</th><th>Course</th><th>Semester</th><th class='num'>Score</th><th>Grade</th></tr>" +
      recent.map(r => {
        const s = findStudent(r.studentId);
        return "<tr><td>" + esc(s ? s.name : r.studentId) + "</td><td>" + esc(r.courseCode) + "</td><td>" +
          esc(semLabel(r.sem)) + "</td><td class='num'>" + r.score + "</td><td>" + gradeFor(r.score).letter + "</td></tr>";
      }).join("")
    : "<tr><td class='empty'>No results yet.</td></tr>";
}

async function reloadAll() {
  await refresh("students", "courses", "results");
  trId = null;
  $("#tr-search").value = "";
  $("#tr-matches").innerHTML = "";
}

document.addEventListener("click", guard(async e => {
  const a = e.target.closest("[data-action]");
  if (!a) return;
  const act = a.dataset.action;

  if (act === "seed") {
    if ((db.students.length || db.courses.length) && !confirmDelete("This replaces ALL current students, courses and results with the 200-student test data. Continue?")) return;
    const r = await api("POST", "/api/seed");
    await reloadAll();
    renderDashboard();
    toast("Test data loaded. A student can sign in with an ID such as " + r.sampleId + " and password student123, then chooses a new password.");
  } else if (act === "reset") {
    if (!confirmDelete("Delete ALL students, courses and results? Administrator logins are kept. This cannot be undone.")) return;
    await api("DELETE", "/api/data");
    await reloadAll();
    renderDashboard();
    toast("All data deleted.");
  } else if (act === "backup") {
    const data = await api("GET", "/api/backup");
    const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "transcript-backup-" + new Date().toISOString().slice(0, 10) + ".json";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    toast("Backup downloaded.");
  } else if (act === "restore") {
    $("#restore-file").click();
  }
}));

$("#restore-file").addEventListener("change", guard(async e => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  let data;
  try { data = JSON.parse(await f.text()); } catch (x) { throw new Error("That file is not a valid backup."); }
  if (!confirmDelete("Replace ALL current data with the backup? This cannot be undone.")) return;
  await api("POST", "/api/restore-backup", data);
  await reloadAll();
  renderDashboard();
  toast("Backup restored.");
}));

/* =====================================================================
   7. STUDENTS
   ===================================================================== */
function renderStudents() {
  const q = norm($("#st-search").value);
  const list = db.students.filter(s => !q || norm(s.name).includes(q) || norm(s.id).includes(q) || norm(studentEmail(s.id)).includes(q));
  $("#students-table").innerHTML = list.length
    ? "<tr><th>ID</th><th>Name</th><th>Email</th><th>Programme</th><th>Level</th><th></th></tr>" +
      list.map(s => "<tr><td>" + esc(s.id) + "</td><td>" + esc(s.name) + "</td><td>" + esc(studentEmail(s.id)) + "</td><td>" + esc(s.programme) + "</td><td>" +
        esc(s.level) + "</td><td><button class='btn small' data-edit-student='" + esc(s.id) + "'>Edit</button>" +
        "<button class='btn small danger' data-del-student='" + esc(s.id) + "'>Delete</button></td></tr>").join("")
    : "<tr><td class='empty'>" + (db.students.length ? "No match." : "No students yet. Add one above.") + "</td></tr>";
}

function resetStudentForm() {
  $("#student-form").reset();
  $("#student-edit-id").value = "";
  $("#st-id").disabled = false;
  $("#st-submit").textContent = "Add student";
  $("#st-cancel").hidden = true;
}

$("#st-search").addEventListener("input", renderStudents);
$("#st-id").addEventListener("input", () => { $("#st-email").value = studentEmail($("#st-id").value.trim()); });
$("#st-cancel").addEventListener("click", resetStudentForm);

$("#student-form").addEventListener("submit", guard(async e => {
  e.preventDefault();
  const editing = $("#student-edit-id").value;
  const body = {
    id: $("#st-id").value.trim(),
    name: $("#st-name").value.trim(),
    programme: $("#st-prog").value.trim(),
    level: $("#st-level").value
  };

  if (!body.id || !body.name || !body.programme) { toast("Please fill in every field.", true); return; }
  if (!editing && !isDigits(body.id)) { toast("The Student ID must contain numbers only.", true); return; }

  if (editing) {
    await api("PUT", "/api/students/" + encodeURIComponent(editing), body);
    toast("Student updated.");
  } else {
    await api("POST", "/api/students", body);
    toast("Student added. Their first password is their Student ID.");
  }
  await refresh("students");
  resetStudentForm();
  renderStudents();
}));

$("#students-table").addEventListener("click", guard(async e => {
  const edit = e.target.closest("[data-edit-student]");
  const del = e.target.closest("[data-del-student]");
  if (edit) {
    const s = findStudent(edit.dataset.editStudent);
    if (!s) return;
    $("#student-edit-id").value = s.id;
    $("#st-id").value = s.id;
    $("#st-email").value = studentEmail(s.id);
    $("#st-id").disabled = true;
    $("#st-name").value = s.name;
    $("#st-prog").value = s.programme;
    $("#st-level").value = s.level;
    $("#st-submit").textContent = "Save changes";
    $("#st-cancel").hidden = false;
    window.scrollTo({ top: 0, behavior: "smooth" });
  } else if (del) {
    const id = del.dataset.delStudent;
    if (!confirmDelete("Delete this student, their login and all of their results?")) return;
    await api("DELETE", "/api/students/" + encodeURIComponent(id));
    await refresh("students", "results");
    if ($("#student-edit-id").value === id) resetStudentForm();
    if (trId === id) { trId = null; $("#tr-search").value = ""; $("#tr-matches").innerHTML = ""; }
    renderStudents();
    toast("Student deleted.");
  }
}));

/* =====================================================================
   8. COURSES
   ===================================================================== */
function renderCourses() {
  $("#courses-table").innerHTML = db.courses.length
    ? "<tr><th>Code</th><th>Title</th><th class='num'>Credit hours</th><th></th></tr>" +
      db.courses.map(c => "<tr><td>" + esc(c.code) + "</td><td>" + esc(c.title) + "</td><td class='num'>" + c.credits +
        "</td><td><button class='btn small' data-edit-course='" + esc(c.code) + "'>Edit</button>" +
        "<button class='btn small danger' data-del-course='" + esc(c.code) + "'>Delete</button></td></tr>").join("")
    : "<tr><td class='empty'>No courses yet. Add one above.</td></tr>";
}

function resetCourseForm() {
  $("#course-form").reset();
  $("#co-edit-code").value = "";
  $("#co-code").disabled = false;
  $("#co-submit").textContent = "Add course";
  $("#co-cancel").hidden = true;
}

$("#co-cancel").addEventListener("click", resetCourseForm);

$("#course-form").addEventListener("submit", guard(async e => {
  e.preventDefault();
  const editing = $("#co-edit-code").value;
  const code = $("#co-code").value.trim().toUpperCase();
  const title = $("#co-title").value.trim();
  const credits = Number($("#co-credits").value);

  if (!code || !title) { toast("Please fill in every field.", true); return; }
  if (!Number.isInteger(credits) || credits < 1 || credits > 6) { toast("Credit hours must be a whole number from 1 to 6.", true); return; }

  if (editing) {
    await api("PUT", "/api/courses/" + encodeURIComponent(editing), { title, credits });
    toast("Course updated.");
  } else {
    await api("POST", "/api/courses", { code, title, credits });
    toast("Course added.");
  }
  await refresh("courses");
  resetCourseForm();
  renderCourses();
}));

$("#courses-table").addEventListener("click", guard(async e => {
  const edit = e.target.closest("[data-edit-course]");
  const del = e.target.closest("[data-del-course]");
  if (edit) {
    const c = findCourse(edit.dataset.editCourse);
    if (!c) return;
    $("#co-edit-code").value = c.code;
    $("#co-code").value = c.code;
    $("#co-code").disabled = true;
    $("#co-title").value = c.title;
    $("#co-credits").value = c.credits;
    $("#co-submit").textContent = "Save changes";
    $("#co-cancel").hidden = false;
    window.scrollTo({ top: 0, behavior: "smooth" });
  } else if (del) {
    const code = del.dataset.delCourse;
    if (!confirmDelete("Delete this course and every result recorded for it?")) return;
    await api("DELETE", "/api/courses/" + encodeURIComponent(code));
    await refresh("courses", "results");
    if ($("#co-edit-code").value === code) resetCourseForm();
    renderCourses();
    toast("Course deleted.");
  }
}));

/* =====================================================================
   9. RESULTS
   ===================================================================== */
function renderResults() {
  const keepStudent = $("#rs-student").value;
  const keepCourse = $("#rs-course").value;
  const keepFilter = $("#rs-filter").value;

  $("#rs-student").innerHTML = options(db.students, s => s.id, s => s.id + " - " + s.name, "Select student…");
  $("#rs-course").innerHTML = options(db.courses, c => c.code, c => c.code + " - " + c.title + " (" + c.credits + " cr)", "Select course…");
  $("#rs-filter").innerHTML = options(db.students, s => s.id, s => s.id + " - " + s.name, "All students");
  $("#rs-student").value = keepStudent;
  $("#rs-course").value = keepCourse;
  $("#rs-filter").value = keepFilter;

  const filter = $("#rs-filter").value;
  const all = db.results
    .filter(r => !filter || r.studentId === filter)
    .sort((a, b) => a.studentId.localeCompare(b.studentId) || a.sem.localeCompare(b.sem) || a.courseCode.localeCompare(b.courseCode));
  const list = all.slice(0, MAX_ROWS);

  $("#results-note").textContent = all.length > MAX_ROWS
    ? "Showing the first " + MAX_ROWS + " of " + all.length + " results. Pick a student above to see the rest."
    : "";

  $("#results-table").innerHTML = list.length
    ? "<tr><th>Student</th><th>Course</th><th>Semester</th><th class='num'>Score</th><th>Grade</th><th class='num'>Grade point</th><th></th></tr>" +
      list.map(r => {
        const s = findStudent(r.studentId);
        const g = gradeFor(r.score);
        return "<tr class='" + (g.def === "Fail" ? "fail" : "") + "'><td>" + esc(s ? s.name : r.studentId) + "</td><td>" +
          esc(r.courseCode) + "</td><td>" + esc(semLabel(r.sem)) + "</td><td class='num'>" + r.score + "</td><td>" + g.letter +
          "</td><td class='num'>" + g.point.toFixed(1) + "</td><td><button class='btn small danger' data-del-result='" + r.id + "'>Delete</button></td></tr>";
      }).join("")
    : "<tr><td class='empty'>No results to show.</td></tr>";
}

$("#rs-filter").addEventListener("change", renderResults);

// Picking a student pre-selects their current level (still editable).
$("#rs-student").addEventListener("change", () => {
  const s = findStudent($("#rs-student").value);
  if (s) $("#rs-level").value = s.level;
});

$("#rs-score").addEventListener("input", () => {
  const raw = $("#rs-score").value;
  const p = $("#rs-preview");
  if (raw === "") { p.textContent = ""; p.className = "preview"; return; }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 100) { p.textContent = "Score must be a whole number from 0 to 100."; p.className = "preview failtxt"; return; }
  const g = gradeFor(n);
  p.textContent = "Grade " + g.letter + " · " + g.point.toFixed(1) + " points · " + g.interp;
  p.className = "preview " + (g.def === "Pass" ? "pass" : "failtxt");
});

$("#result-form").addEventListener("submit", guard(async e => {
  e.preventDefault();
  const studentId = $("#rs-student").value;
  const courseCode = $("#rs-course").value;
  const score = Number($("#rs-score").value);

  if (!studentId || !courseCode) { toast("Choose a student and a course.", true); return; }
  if ($("#rs-score").value === "" || !Number.isInteger(score) || score < 0 || score > 100) {
    toast("Score must be a whole number from 0 to 100.", true); return;
  }

  const r = await api("POST", "/api/results", {
    studentId, courseCode, level: $("#rs-level").value, semester: $("#rs-sem").value, score
  });
  await refresh("results");
  toast(r.updated ? "Existing result for this course was updated." : "Result saved.");
  $("#rs-score").value = "";
  $("#rs-preview").textContent = "";
  renderResults();
}));

$("#results-table").addEventListener("click", guard(async e => {
  const del = e.target.closest("[data-del-result]");
  if (!del) return;
  if (!confirmDelete("Delete this result?")) return;
  await api("DELETE", "/api/results/" + encodeURIComponent(del.dataset.delResult));
  await refresh("results");
  renderResults();
  toast("Result deleted.");
}));

/* =====================================================================
   10. STUDENT ACCOUNTS (administrator creates logins, shown under Settings)
   ===================================================================== */
function renderUsers() {
  const q = norm($("#us-search").value);
  const admins = db.users.filter(u => u.role === "admin").length;
  const all = db.users.filter(u => !q || norm(u.name).includes(q) || norm(u.id).includes(q));
  const list = all.slice(0, MAX_USER_ROWS);

  $("#users-note").textContent = all.length > MAX_USER_ROWS
    ? "Showing the first " + MAX_USER_ROWS + " of " + all.length + " accounts. Use the search box to find others."
    : "";

  $("#users-table").innerHTML = list.length
    ? "<tr><th>User ID / Email</th><th>Name</th><th>Role</th><th></th></tr>" +
      list.map(u => {
        const self = u.id === session.userId;
        const lastAdmin = u.role === "admin" && admins === 1;
        return "<tr><td>" + esc(u.id) + "</td><td>" + esc(u.name) + (u.initial ? "<span class='badge'>initial password</span>" : "") +
          "</td><td>" + esc(ROLE_LABEL[u.role]) + "</td><td>" +
          "<button class='btn small' data-reset-user='" + esc(u.id) + "'>Reset password</button>" +
          (self || lastAdmin ? "" : "<button class='btn small danger' data-del-user='" + esc(u.id) + "'>Delete</button>") +
          "</td></tr>";
      }).join("")
    : "<tr><td class='empty'>" + (db.users.length ? "No match." : "No users yet.") + "</td></tr>";
}

$("#us-search").addEventListener("input", renderUsers);

$("#us-gen").addEventListener("click", () => {
  // letters and digits without look-alike characters
  const chars = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = new Uint8Array(8);
  (window.crypto && crypto.getRandomValues) ? crypto.getRandomValues(bytes) : bytes.forEach((_, i) => { bytes[i] = Math.floor(Math.random() * 256); });
  $("#us-pass").value = Array.from(bytes, b => chars[b % chars.length]).join("");
});

$("#user-form").addEventListener("submit", guard(async e => {
  e.preventDefault();
  const id = $("#us-id").value.trim();
  const password = $("#us-pass").value;

  if (!isDigits(id)) { toast("The Student ID must contain numbers only.", true); return; }
  if (password.length < MIN_INITIAL) { toast("The password must be at least " + MIN_INITIAL + " characters.", true); return; }

  await api("POST", "/api/users", { id, password });
  $("#user-form").reset();
  await refresh("users");
  renderUsers();
  toast("Account created. Give the student their ID and initial password.");
}));

$("#users-table").addEventListener("click", guard(async e => {
  const reset = e.target.closest("[data-reset-user]");
  const del = e.target.closest("[data-del-user]");
  if (reset) {
    const u = findUser(reset.dataset.resetUser);
    if (!u) return;
    const p = window.prompt("New password for " + u.name + " (at least " + MIN_INITIAL + " characters). They must change it when they next sign in:");
    if (p === null) return;
    if (p.length < MIN_INITIAL) { toast("The password must be at least " + MIN_INITIAL + " characters.", true); return; }
    await api("POST", "/api/users/" + encodeURIComponent(u.id) + "/reset", { password: p });
    await refresh("users");
    renderUsers();
    toast("Password reset.");
  } else if (del) {
    if (!confirmDelete("Delete this login? The student record and results are kept.")) return;
    await api("DELETE", "/api/users/" + encodeURIComponent(del.dataset.delUser));
    await refresh("users");
    renderUsers();
    toast("Login deleted.");
  }
}));

/* =====================================================================
   11. TRANSCRIPT VIEW
   ===================================================================== */
function renderTranscript() {
  const box = $("#transcript");

  // A student always gets their own transcript, never anyone else's
  const id = session.role === "admin" ? trId : session.studentId;
  const t = id ? buildTranscript(id) : null;

  if (!t) {
    box.innerHTML = "<p class='muted'>" + (session.role === "admin"
      ? "Type a Student ID above to view the transcript."
      : "No transcript is available for your account yet.") + "</p>";
    return;
  }

  const s = t.student;
  let html = "<img class='watermark' src='images/htu-logo.png' alt=''>" +
    "<div class='tr-head'>" +
    "<img class='tr-logo' src='images/htu-logo.png' alt='HTU logo'>" +
    "<div class='tr-uni'><div class='uni-name'>HO TECHNICAL UNIVERSITY</div>" +
    "<div class='uni-loc'>Ho, Volta Region, Ghana</div></div></div>" +
    "<h1>Academic Transcript</h1><p class='sub'>Official record of results</p>" +
    "<div class='info'>" +
    "<div><span>Student name</span>" + esc(s.name) + "</div>" +
    "<div><span>Student ID</span>" + esc(s.id) + "</div>" +
    "<div><span>Student email</span>" + esc(studentEmail(s.id)) + "</div>" +
    "<div><span>Programme</span>" + esc(s.programme) + "</div>" +
    "<div><span>Current level</span>" + esc(s.level) + "</div></div>";

  if (!t.semList.length) {
    html += "<p class='muted'>No results have been recorded for this student yet.</p>";
  }

  t.semList.forEach(sem => {
    html += "<div class='sem'><h3>" + esc(semLabel(sem.key)) + "</h3><div class='table-wrap'><table>" +
      "<tr><th>Code</th><th>Course title</th><th class='num'>Credits</th><th class='num'>Score</th><th>Grade</th><th class='num'>Grade point</th></tr>" +
      sem.rows.map(r => "<tr class='" + (r.def === "Fail" ? "fail" : "") + "'><td>" + esc(r.code) + "</td><td>" + esc(r.title) +
        "</td><td class='num'>" + r.credits + "</td><td class='num'>" + r.score + "</td><td>" + r.letter + "</td><td class='num'>" +
        r.point.toFixed(1) + "</td></tr>").join("") +
      "</table></div><div class='gpa'>Semester GPA: " + fmt2(sem.gpa) + " (" + sem.credits + " credits)</div></div>";
  });

  html += "<div class='summary'>" +
    "<div><span>Total credits</span><b>" + t.totalCredits + "</b></div>" +
    "<div><span>FCGPA</span><b>" + fmt2(t.fcgpa) + "</b></div>" +
    "<div><span>Class obtained</span><b>" + esc(t.cls) + "</b></div></div>" +
    "<p class='note'>FCGPA = Final Cumulative Grade Point Average. Printed " + new Date().toLocaleDateString() + ".</p>" +
    "<footer class='transcript-signatories' aria-label='Transcript authorizations'>" +
    "<div class='transcript-signature'><span class='signature-line'></span><strong>Registrar</strong></div>" +
    "<div class='transcript-signature'><span class='signature-line'></span><strong>Dean of Students</strong></div>" +
    "</footer>";

  box.innerHTML = html;
}

// Administrator search: type any part of the ID. One match opens straight away,
// several matches are shown as buttons to pick from.
function searchTranscript() {
  const q = $("#tr-search").value;
  const matches = $("#tr-matches");
  matches.innerHTML = "";
  trId = null;

  if (q) {
    const found = db.students.filter(s => s.id.includes(q));
    const exact = found.find(s => s.id === q);
    if (exact) {
      trId = exact.id;
    } else if (found.length === 1) {
      trId = found[0].id;
    } else if (found.length > 1) {
      matches.innerHTML = found.slice(0, 8).map(s =>
        "<button type='button' class='chip' data-pick='" + esc(s.id) + "'>" + esc(s.id) + " - " + esc(s.name) + "</button>").join("") +
        (found.length > 8 ? "<span class='muted'>" + (found.length - 8) + " more. Keep typing to narrow the list.</span>" : "");
    } else {
      matches.innerHTML = "<span class='muted'>No student found with that ID.</span>";
    }
  }
  renderTranscript();
}

$("#tr-search").addEventListener("input", searchTranscript);
$("#tr-matches").addEventListener("click", e => {
  const b = e.target.closest("[data-pick]");
  if (!b) return;
  $("#tr-search").value = b.dataset.pick;
  searchTranscript();
});
$("#tr-print").addEventListener("click", () => window.print());

/* =====================================================================
   12. SETTINGS (change password, recovery question, administrator tools)
   ===================================================================== */
async function renderSettings() {
  if (session.role === "admin") {
    await refresh("users");
    renderUsers();
  }
  $("#account-info").innerHTML =
    "<div><span>Name</span>" + esc(session.name) + "</div>" +
    "<div><span>" + (session.role === "admin" ? "School email" : "Student ID") + "</span>" + esc(session.userId) + "</div>" +
    (session.role === "student" ? "<div><span>Student email</span>" + esc(studentEmail(session.studentId)) + "</div>" : "") +
    "<div><span>Role</span>" + esc(ROLE_LABEL[session.role]) + "</div>";
  $("#sq-question").value = session.question || SECURITY_QUESTIONS[0];
}

$("#password-form").addEventListener("submit", guard(async e => {
  e.preventDefault();
  const old = $("#pw-old").value;
  const pass = $("#pw-new").value;
  const pass2 = $("#pw-new2").value;

  if (pass.length < MIN_PASSWORD) { toast("The new password must be at least " + MIN_PASSWORD + " characters.", true); return; }
  if (pass !== pass2) { toast("The two new passwords do not match.", true); return; }
  if (pass === old) { toast("The new password must be different from the current one.", true); return; }
  if (pass === session.userId || pass === session.studentId) { toast("The password must be different from your ID.", true); return; }

  await api("POST", "/api/me/password", { old, password: pass });
  session.initial = false;
  $("#password-form").reset();
  toast("Password changed.");
}));

$("#question-form").addEventListener("submit", guard(async e => {
  e.preventDefault();
  const question = $("#sq-question").value;
  const answer = $("#sq-answer").value;
  if (!norm(answer)) { toast("Please type an answer.", true); return; }

  await api("POST", "/api/me/question", { question, answer });
  session.question = question;
  $("#sq-answer").value = "";
  toast("Recovery question saved.");
}));

/* =====================================================================
   13. START-UP: show the sign-in page, or restore a session after a page refresh
   ===================================================================== */
(async function boot() {
  updateLoginFields();
  await loadPublic();
  if (!token) return;
  try {
    const me = await api("GET", "/api/me");
    Object.assign(session, me);
    if (session.initial) { signOut("Please sign in again to choose your new password."); return; }
    await enterApp();
  } catch (e) {
    if (token) signOut();
  }
})();
