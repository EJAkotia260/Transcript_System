"use strict";
/* =====================================================================
   LOCAL BACKEND. Replaces the Node server: the same "API" the page uses,
   but all data is kept in this browser (localStorage). No server needed.
   Every request re-reads storage, so several tabs never overwrite each other.
   ===================================================================== */
const Backend = (function () {
  const KEY = "htuTranscript.local.v2";
  const SESS_KEY = "htuTranscript.local.sessions";
  const LEVELS = [100, 200, 300, 400];
  const SESSION_MS = 8 * 60 * 60 * 1000;
  const SETUP_PASSWORD = "admin123";   // demo password asked for when the first administrator is created
  const MIN_PASSWORD = 8, MIN_INITIAL = 6;
  const EMAIL_RE = /^[^\s@]+@htu\.edu\.gh$/;
  const SECURITY_QUESTIONS = [
    "What was the name of your primary school?",
    "What is your mother's maiden name?",
    "What was the name of your first pet?",
    "In which town were you born?",
    "What is your favourite food?"
  ];

  /* ---------- SHA-256 (pure JS: works on file:// and in every browser) ---------- */
  function primes(n) {
    const out = [];
    for (let i = 2; out.length < n; i++) {
      let p = true;
      for (let j = 2; j * j <= i; j++) if (i % j === 0) { p = false; break; }
      if (p) out.push(i);
    }
    return out;
  }
  const K = primes(64).map(p => (Math.pow(p, 1 / 3) * 4294967296) | 0);
  const H0 = primes(8).map(p => (Math.pow(p, 0.5) * 4294967296) | 0);

  function sha256(msg) {
    const bytes = Array.from(new TextEncoder().encode(msg));
    const bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    for (let i = 7; i >= 0; i--) bytes.push(i >= 4 ? 0 : (bitLen >>> (i * 8)) & 255);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
    let H = H0.slice();
    for (let o = 0; o < bytes.length; o += 64) {
      const w = new Array(64);
      for (let i = 0; i < 16; i++) w[i] = (bytes[o + i * 4] << 24) | (bytes[o + i * 4 + 1] << 16) | (bytes[o + i * 4 + 2] << 8) | bytes[o + i * 4 + 3];
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      let [a, b, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
        const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      H = [H[0] + a, H[1] + b, H[2] + c, H[3] + d, H[4] + e, H[5] + f, H[6] + g, H[7] + h].map(x => x | 0);
    }
    return H.map(x => (x >>> 0).toString(16).padStart(8, "0")).join("");
  }
  function randHex(n) {
    const a = new Uint8Array(n);
    (window.crypto && crypto.getRandomValues) ? crypto.getRandomValues(a) : a.forEach((_, i) => { a[i] = Math.floor(Math.random() * 256); });
    return Array.from(a, b => b.toString(16).padStart(2, "0")).join("");
  }
  // Salted SHA-256, repeated 2,000 times to slow down guessing. Stored as salt$hash.
  function stretch(salt, text) { let h = sha256(salt + text); for (let i = 0; i < 2000; i++) h = sha256(h + salt + text); return h; }
  function hashPw(text) { const salt = randHex(8); return salt + "$" + stretch(salt, text); }
  function checkPw(text, stored) {
    const i = String(stored).indexOf("$");
    if (i <= 0) return false;
    const salt = stored.slice(0, i), want = stored.slice(i + 1);
    return stretch(salt, text) === want;
  }
  const normAnswer = a => String(a).trim().toLowerCase();

  /* ---------- storage ---------- */
  let memory = null; // fallback when localStorage is blocked
  function fresh() { return JSON.parse(JSON.stringify(window.SEED_DATA)); }
  function valid(d) { return d && ["students", "courses", "results", "users"].every(k => Array.isArray(d[k])) && d.settings && typeof d.settings === "object"; }

  function load() {
    let d = null, raw = null;
    try { raw = localStorage.getItem(KEY); } catch (e) { d = memory; }
    if (raw) {
      try { const p = JSON.parse(raw); if (valid(p)) d = p; } catch (e) { /* corrupt, handled below */ }
      if (!d) { try { localStorage.setItem(KEY + ".corrupt", raw); } catch (e) { /* ignore */ } }
    }
    let changed = false;
    if (!d) { d = memory && !raw ? memory : fresh(); changed = true; }
    if (changed) { memory = d; try { localStorage.setItem(KEY, JSON.stringify(d)); } catch (e) { /* kept in memory */ } }
    return d;
  }
  function save(d) {
    memory = d;
    try { localStorage.setItem(KEY, JSON.stringify(d)); }
    catch (e) { throw httpErr(500, "Could not save data in this browser (storage full or blocked)."); }
  }

  /* ---------- helpers ---------- */
  function httpErr(status, message) { const e = new Error(message); e.status = status; return e; }
  const bad = m => httpErr(400, m);
  function str(v, name, max) {
    if (typeof v !== "string" || !v.trim()) throw bad(name + " is required.");
    const s = v.trim();
    if (s.length > max) throw bad(name + " must be at most " + max + " characters.");
    return s;
  }
  function int(v, name, min, max) {
    if (v === "" || v === null || v === undefined || typeof v === "boolean") throw bad(name + " is required.");
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw bad(name + " must be a whole number from " + min + " to " + max + ".");
    return n;
  }
  function level(v) {
    const n = int(v, "Level", 100, 400);
    if (!LEVELS.includes(n)) throw bad("Level must be 100, 200, 300 or 400.");
    return n;
  }
  function newPassword(v, label, min = MIN_PASSWORD) {
    if (typeof v !== "string" || v.length < min) throw bad((label || "The password") + " must be at least " + min + " characters.");
    if (v.length > 40) throw bad((label || "The password") + " must be at most 40 characters.");
    return v;
  }
  function digits(v, name) {
    const s = str(v, name, 20);
    if (!/^\d+$/.test(s)) throw bad(name + " must contain numbers only.");
    return s;
  }
  const adminCount = d => d.users.filter(u => u.role === "admin").length;
  function anyId(v, name) {
    const s = str(v, name, 80).toLowerCase();
    if (!/^\d{1,20}$/.test(s) && !EMAIL_RE.test(s)) throw bad(name + " must be a Student ID (numbers only) or a school email.");
    return s;
  }
  const CODE_RE = /^[A-Za-z0-9]{3,12}$/;
  const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const studentOut = s => ({ id: s.id, name: s.name, programme: s.programme, level: s.level });
  const resultOut = r => ({ id: r.id, studentId: r.studentId, courseCode: r.courseCode, sem: r.level + "-" + r.semester, score: r.score });
  const getUser = (d, id) => d.users.find(u => u.id === id);

  /* ---------- sessions + throttling ---------- */
  let memSessions = {};
  function loadSessions() { try { const s = JSON.parse(sessionStorage.getItem(SESS_KEY)); if (s) return s; } catch (e) { /* ignore */ } return memSessions; }
  function putSessions(s) { memSessions = s; try { sessionStorage.setItem(SESS_KEY, JSON.stringify(s)); } catch (e) { /* in memory only */ } }
  function dropSessions(userId) {
    const s = loadSessions();
    Object.keys(s).forEach(t => { if (s[t].userId === userId) delete s[t]; });
    putSessions(s);
  }

  const attempts = {};
  const MAX_FAILS = 5, LOCK_MS = 5 * 60 * 1000;
  function checkLock(key) {
    const a = attempts[key];
    if (a && a.until > Date.now()) throw httpErr(429, "Too many failed attempts. Try again in " + Math.ceil((a.until - Date.now()) / 60000) + " minute(s).");
  }
  function recordFail(key) {
    let a = attempts[key];
    if (!a || (a.until && a.until <= Date.now())) a = attempts[key] = { n: 0, until: 0 };
    a.n++;
    if (a.n >= MAX_FAILS) a.until = Date.now() + LOCK_MS;
  }

  // A session is valid only while its account still exists.
  function authenticate(d, token) {
    const s = loadSessions(), sess = token && s[token];
    if (!sess || sess.exp < Date.now()) return null;
    const u = getUser(d, sess.userId);
    if (!u || u.role !== sess.role) { delete s[token]; putSessions(s); return null; }
    return { token, role: u.role, userId: u.id, studentId: u.role === "student" ? u.id : null, initial: !!u.initial };
  }
  // While a person still has a first-time / reset password, only these requests are allowed.
  const OPEN_WHEN_INITIAL = new Set(["/api/me", "/api/me/password", "/api/logout", "/api/public"]);
  const needUser = c => { if (!c.user) throw httpErr(401, "Please sign in."); };
  const needAdmin = c => { needUser(c); if (c.user.role !== "admin") throw httpErr(403, "Administrator access required."); };

  /* ---------- routes (same paths and replies as server.js) ---------- */
  const routes = [];
  const route = (m, re, fn) => routes.push({ m, re: new RegExp("^" + re + "$"), fn });

  function startSession(u) {
    const token = randHex(24), s = loadSessions();
    s[token] = { userId: u.id, role: u.role, exp: Date.now() + SESSION_MS };
    putSessions(s);
    return { token, role: u.role, userId: u.id, studentId: u.role === "student" ? u.id : null, name: u.name, initial: !!u.initial };
  }

  route("GET", "/api/public", c => ({ needsSetup: adminCount(c.d) === 0, demoHint: adminCount(c.d) === 0 ? SETUP_PASSWORD : null }));

  route("POST", "/api/setup/check", c => {
    if (adminCount(c.d) > 0) throw httpErr(409, "An administrator already exists. Please sign in.");
    checkLock("setup");
    if (c.body.password !== SETUP_PASSWORD) { recordFail("setup"); throw httpErr(401, "That is not the demo password."); }
    delete attempts.setup;
    return { ok: true };
  });

  route("POST", "/api/setup", c => {
    if (adminCount(c.d) > 0) throw httpErr(409, "An administrator already exists. Please sign in.");
    checkLock("setup");
    if (c.body.demoPassword !== SETUP_PASSWORD) { recordFail("setup"); throw httpErr(401, "That is not the demo password."); }
    const email = str(c.body.email, "School email", 80).toLowerCase();
    if (!EMAIL_RE.test(email)) throw bad("Use your school email, like name@htu.edu.gh.");
    const pw = newPassword(c.body.password, "The password");
    if (pw === SETUP_PASSWORD) throw bad("Choose a different password from the demo password.");
    delete attempts.setup;
    const u = { id: email, role: "admin", name: "Administrator", pw: hashPw(pw), initial: false };
    c.d.users.push(u);
    save(c.d);
    return startSession(u);
  });

  route("POST", "/api/login", c => {
    const role = c.body.role;
    const id = typeof c.body.id === "string" ? c.body.id.trim().toLowerCase() : "";
    const pw = typeof c.body.password === "string" ? c.body.password : "";
    if (!["admin", "student"].includes(role)) throw bad("Choose Administrator or Student.");
    if (role === "student" && !/^\d{1,20}$/.test(id)) throw bad("The Student ID must contain numbers only.");
    if (role === "admin" && !EMAIL_RE.test(id)) throw bad("Enter your school email, like name@htu.edu.gh.");
    if (!pw) throw bad("Enter your password.");
    const key = "login|" + role + "|" + id;
    checkLock(key);
    const u = c.d.users.find(x => x.id === id && x.role === role);
    if (!u || !checkPw(pw, u.pw)) { recordFail(key); throw httpErr(401, "Incorrect ID or password."); }
    delete attempts[key];
    return startSession(u);
  });

  const NO_RECOVERY = "Password recovery is not available for this ID. Please ask the administrator to reset your password.";
  route("POST", "/api/recover/question", c => {
    const id = anyId(c.body.id, "The ID");
    const u = getUser(c.d, id);
    if (!u || !u.question || !u.answer) throw bad(NO_RECOVERY);
    return { question: u.question };
  });

  route("POST", "/api/recover/reset", c => {
    const id = anyId(c.body.id, "The ID");
    const key = "recover|" + id;
    checkLock(key);
    const u = getUser(c.d, id);
    if (!u || !u.question || !u.answer) throw bad(NO_RECOVERY);
    const answer = typeof c.body.answer === "string" ? c.body.answer : "";
    if (!checkPw(normAnswer(answer), u.answer)) { recordFail(key); throw bad("That answer is not correct."); }
    const pw = newPassword(c.body.password, "The new password");
    if (pw === u.id) throw bad("The password must be different from your ID.");
    delete attempts[key];
    u.pw = hashPw(pw); u.initial = false;
    save(c.d); dropSessions(u.id);
    return { ok: true };
  });

  route("POST", "/api/logout", c => {
    if (c.user) { const s = loadSessions(); delete s[c.user.token]; putSessions(s); }
    return { ok: true };
  });

  route("GET", "/api/me", c => {
    needUser(c);
    const u = getUser(c.d, c.user.userId);
    return { role: u.role, userId: u.id, studentId: c.user.studentId, name: u.name, initial: !!u.initial, question: u.question || null };
  });

  route("POST", "/api/me/password", c => {
    needUser(c);
    const u = getUser(c.d, c.user.userId), key = "pwchange|" + u.id;
    checkLock(key);
    if (!checkPw(typeof c.body.old === "string" ? c.body.old : "", u.pw)) { recordFail(key); throw bad("The current password is incorrect."); }
    const pw = newPassword(c.body.password, "The new password");
    if (pw === c.body.old) throw bad("The new password must be different from the current one.");
    if (pw === u.id) throw bad("The password must be different from your ID.");
    delete attempts[key];
    u.pw = hashPw(pw); u.initial = false;
    save(c.d);
    return { ok: true };
  });

  route("POST", "/api/me/question", c => {
    needUser(c);
    if (!SECURITY_QUESTIONS.includes(c.body.question)) throw bad("Choose one of the listed questions.");
    const a = str(c.body.answer, "The answer", 60);
    const u = getUser(c.d, c.user.userId);
    u.question = c.body.question; u.answer = hashPw(normAnswer(a));
    save(c.d);
    return { ok: true };
  });

  route("GET", "/api/users", c => {
    needAdmin(c);
    return c.d.users.slice().sort((a, b) => cmp(a.role, b.role) || cmp(a.id, b.id))
      .map(u => ({ id: u.id, name: u.name, role: u.role, initial: !!u.initial, hasQuestion: !!u.question }));
  });

  route("POST", "/api/users", c => {
    needAdmin(c);
    const id = digits(c.body.id, "The Student ID");
    const pw = newPassword(c.body.password, "The password", MIN_INITIAL);
    const s = c.d.students.find(x => x.id === id);
    if (getUser(c.d, id)) throw httpErr(409, "That Student ID already has an account.");
    if (!s) throw bad("Add this student under Students first.");
    c.d.users.push({ id: s.id, role: "student", name: s.name, pw: hashPw(pw), initial: true });
    save(c.d);
    return { ok: true };
  });

  route("POST", "/api/users/([^/]+)/reset", c => {
    needAdmin(c);
    const u = getUser(c.d, c.params[0]);
    if (!u) throw httpErr(404, "User not found.");
    const pw = newPassword(c.body.password, "The password", MIN_INITIAL);
    u.pw = hashPw(pw); u.initial = u.role === "student";
    save(c.d);
    if (u.id !== c.user.userId) dropSessions(u.id);
    return { ok: true };
  });

  route("DELETE", "/api/users/([^/]+)", c => {
    needAdmin(c);
    const u = getUser(c.d, c.params[0]);
    if (!u) throw httpErr(404, "User not found.");
    if (u.id === c.user.userId) throw bad("You cannot delete your own login.");
    if (u.role === "admin" && adminCount(c.d) <= 1) throw bad("The last administrator cannot be deleted.");
    c.d.users = c.d.users.filter(x => x !== u);
    save(c.d); dropSessions(u.id);
    return { ok: true };
  });

  route("GET", "/api/students", c => { needAdmin(c); return c.d.students.map(studentOut).sort((a, b) => cmp(a.id, b.id)); });

  route("POST", "/api/students", c => {
    needAdmin(c);
    const b = c.body;
    const id = digits(b.id, "The Student ID");
    if (id.length < 3) throw bad("The Student ID must have at least 3 digits.");
    const name = str(b.name, "Full name", 80), programme = str(b.programme, "Programme", 80), lvl = level(b.level);
    if (c.d.students.some(s => s.id === id)) throw httpErr(409, "That student ID already exists.");
    if (getUser(c.d, id)) throw httpErr(409, "That ID is already used by a login account.");
    c.d.students.push({ id, name, programme, level: lvl });
    // The student's login is created together with the record: first password = the Student ID.
    c.d.users.push({ id, role: "student", name, pw: hashPw(id), initial: true });
    save(c.d);
    return { ok: true };
  });

  route("PUT", "/api/students/(\\d+)", c => {
    needAdmin(c);
    const s = c.d.students.find(x => x.id === c.params[0]);
    if (!s) throw httpErr(404, "Student not found.");
    const b = c.body;
    s.name = str(b.name, "Full name", 80); s.programme = str(b.programme, "Programme", 80); s.level = level(b.level);
    const u = getUser(c.d, s.id);
    if (u && u.role === "student") u.name = s.name;
    save(c.d);
    return { ok: true };
  });

  route("DELETE", "/api/students/(\\d+)", c => {
    needAdmin(c);
    const id = c.params[0];
    if (!c.d.students.some(s => s.id === id)) throw httpErr(404, "Student not found.");
    c.d.students = c.d.students.filter(s => s.id !== id);
    c.d.results = c.d.results.filter(r => r.studentId !== id);
    c.d.users = c.d.users.filter(u => !(u.role === "student" && u.id === id));
    save(c.d); dropSessions(id);
    return { ok: true };
  });

  route("GET", "/api/courses", c => { needAdmin(c); return c.d.courses.map(x => ({ code: x.code, title: x.title, credits: x.credits })).sort((a, b) => cmp(a.code, b.code)); });

  route("POST", "/api/courses", c => {
    needAdmin(c);
    const b = c.body;
    const code = str(b.code, "Course code", 12).toUpperCase();
    if (!CODE_RE.test(code)) throw bad("Course code may only contain letters and digits (3 to 12 characters).");
    const title = str(b.title, "Title", 80), credits = int(b.credits, "Credit hours", 1, 6);
    if (c.d.courses.some(x => same(x.code, code))) throw httpErr(409, "That course code already exists.");
    c.d.courses.push({ code, title, credits });
    save(c.d);
    return { ok: true };
  });

  route("PUT", "/api/courses/([^/]+)", c => {
    needAdmin(c);
    const co = c.d.courses.find(x => same(x.code, c.params[0]));
    if (!co) throw httpErr(404, "Course not found.");
    co.title = str(c.body.title, "Title", 80); co.credits = int(c.body.credits, "Credit hours", 1, 6);
    save(c.d);
    return { ok: true };
  });

  route("DELETE", "/api/courses/([^/]+)", c => {
    needAdmin(c);
    const co = c.d.courses.find(x => same(x.code, c.params[0]));
    if (!co) throw httpErr(404, "Course not found.");
    c.d.courses = c.d.courses.filter(x => x !== co);
    c.d.results = c.d.results.filter(r => !same(r.courseCode, co.code));
    save(c.d);
    return { ok: true };
  });

  route("GET", "/api/results", c => { needAdmin(c); return c.d.results.slice().sort((a, b) => a.id - b.id).map(resultOut); });

  route("POST", "/api/results", c => {
    needAdmin(c);
    const b = c.body;
    const sid = str(b.studentId, "Student", 20), cc = str(b.courseCode, "Course", 12);
    const lvl = level(b.level), semester = int(b.semester, "Semester", 1, 2), score = int(b.score, "Score", 0, 100);
    const st = c.d.students.find(s => s.id === sid), co = c.d.courses.find(x => same(x.code, cc));
    if (!st) throw httpErr(404, "Student not found.");
    if (!co) throw httpErr(404, "Course not found.");
    const ex = c.d.results.find(r => r.studentId === st.id && same(r.courseCode, co.code));
    if (ex) Object.assign(ex, { level: lvl, semester, score });
    else c.d.results.push({ id: c.d.results.reduce((m, r) => Math.max(m, r.id), 0) + 1, studentId: st.id, courseCode: co.code, level: lvl, semester, score });
    save(c.d);
    return { ok: true, updated: !!ex };
  });

  route("DELETE", "/api/results/(\\d+)", c => {
    needAdmin(c);
    const n = c.d.results.length;
    c.d.results = c.d.results.filter(r => r.id !== Number(c.params[0]));
    if (c.d.results.length === n) throw httpErr(404, "Result not found.");
    save(c.d);
    return { ok: true };
  });

  route("GET", "/api/transcript/(\\d+)", c => {
    needUser(c);
    const st = c.d.students.find(s => s.id === c.params[0]);
    if (c.user.role === "student" && (!st || st.id !== c.user.studentId)) throw httpErr(403, "You can only view your own transcript.");
    if (!st) throw httpErr(404, "Student not found.");
    const results = c.d.results.filter(r => r.studentId === st.id).sort((a, b) => a.id - b.id);
    const codes = new Set(results.map(r => r.courseCode.toLowerCase()));
    const courses = c.d.courses.filter(x => codes.has(x.code.toLowerCase())).map(x => ({ code: x.code, title: x.title, credits: x.credits })).sort((a, b) => cmp(a.code, b.code));
    return { student: studentOut(st), courses, results: results.map(resultOut) };
  });

  route("DELETE", "/api/data", c => {
    needAdmin(c);
    c.d.students = []; c.d.courses = []; c.d.results = [];
    c.d.users = c.d.users.filter(u => u.role === "admin");
    save(c.d);
    return { ok: true };
  });

  route("POST", "/api/seed", c => {
    needAdmin(c);
    const f = fresh();
    c.d.students = f.students; c.d.courses = f.courses; c.d.results = f.results;
    c.d.users = c.d.users.filter(u => u.role === "admin").concat(f.users);
    save(c.d);
    const s = loadSessions();
    Object.keys(s).forEach(t => { if (s[t].role === "student") delete s[t]; });
    putSessions(s);
    return { ok: true, students: f.students.length, courses: f.courses.length, results: f.results.length, sampleId: f.students[0].id };
  });

  // Local-only: backup file download / restore
  route("GET", "/api/backup", c => { needAdmin(c); return JSON.parse(JSON.stringify(c.d)); });
  route("POST", "/api/restore-backup", c => {
    needAdmin(c);
    const b = c.body;
    if (!valid(b)) throw bad("That file is not a valid backup.");
    if (!b.users.some(u => u.role === "admin")) throw bad("That backup has no administrator login.");
    save(b);
    putSessions({});
    return { ok: true };
  });

  /* ---------- entry point used by script.js ---------- */
  return {
    local: true,
    call(method, url, body, token) {
      return new Promise((resolve, reject) => {
        try {
          const path = String(url).split("?")[0];
          let hit = null, params = null;
          for (const r of routes) {
            if (r.m !== method) continue;
            const m = r.re.exec(path);
            if (m) { hit = r; params = m.slice(1).map(p => decodeURIComponent(p)); break; }
          }
          if (!hit) throw httpErr(404, "Not found.");
          const d = load();
          const user = authenticate(d, token);
          if (user && user.initial && !OPEN_WHEN_INITIAL.has(path)) throw httpErr(403, "Please choose a new password before continuing.");
          const out = hit.fn({ d, body: body && typeof body === "object" ? JSON.parse(JSON.stringify(body)) : {}, params, user });
          setTimeout(() => resolve(out === undefined ? {} : JSON.parse(JSON.stringify(out))), 0);
        } catch (e) { reject(e); }
      });
    }
  };
})();
