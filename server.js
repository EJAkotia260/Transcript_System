"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { db, tx, DB_PATH, getSetting, setSetting } = require("./db");
const { hashPassword, verifyPassword, normAnswer } = require("./auth");
const { seedDatabase } = require("./seed-lib");

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, "public");
const SESSION_MS = 8 * 60 * 60 * 1000;
const MAX_BODY = 6 * 1024 * 1024; // backups are not used here; keep a sane cap anyway
const LEVELS = [100, 200, 300, 400];
const SETUP_PASSWORD = process.env.ADMIN_PASSWORD || "admin123";   // demo password asked for on first run
const SETUP_HINT = process.env.ADMIN_PASSWORD ? null : SETUP_PASSWORD;   // shown on the sign-in page only when it is the default
const MIN_PASSWORD = 8, MIN_INITIAL = 6;
const EMAIL_RE = /^[^\s@]+@htu\.edu\.gh$/;

const SECURITY_QUESTIONS = [
  "What was the name of your primary school?",
  "What is your mother's maiden name?",
  "What was the name of your first pet?",
  "In which town were you born?",
  "What is your favourite food?"
];

/* ---------- first run: test data (the administrator is created in the browser, see /api/setup) ---------- */
if (getSetting("seeded", null) === null) {
  const empty = !db.prepare("SELECT 1 FROM students LIMIT 1").get() && !db.prepare("SELECT 1 FROM courses LIMIT 1").get();
  if (empty && !process.env.NO_SEED) {
    const r = seedDatabase(db, tx, hashPassword);
    console.log("First run: loaded test data (" + r.students + " students, " + r.courses + " courses, " + r.results + " results). Set NO_SEED=1 to start empty.");
  }
  setSetting("seeded", "1");
}
const DUMMY_HASH = hashPassword("dummy-password-for-timing");

/* ---------- helpers ---------- */
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = m => new HttpError(400, m);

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
// min = 8 for passwords people choose themselves, 6 for first/reset passwords typed by the administrator
function newPassword(v, label, min = MIN_PASSWORD) {
  if (typeof v !== "string" || v.length < min) throw bad((label || "The password") + " must be at least " + min + " characters.");
  if (v.length > 40) throw bad((label || "The password") + " must be at most 40 characters.");
  return v;
}
const sameSecret = (a, b) => {
  const x = crypto.createHash("sha256").update(String(a)).digest(), y = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};
const adminCount = () => db.prepare("SELECT COUNT(*) n FROM users WHERE role = 'admin'").get().n;
// An ID typed on the sign-in or recovery page: Student ID (digits) or administrator school email
function anyId(v, name) {
  const s = str(v, name, 80).toLowerCase();
  if (!/^\d{1,20}$/.test(s) && !EMAIL_RE.test(s)) throw bad(name + " must be a Student ID (numbers only) or a school email.");
  return s;
}
const digits = (v, name) => {
  const s = str(v, name, 20);
  if (!/^\d+$/.test(s)) throw bad(name + " must contain numbers only.");
  return s;
};
const CODE_RE = /^[A-Za-z0-9]{3,12}$/;

const studentOut = s => ({ id: s.id, name: s.name, programme: s.programme, level: s.level });
const resultOut = r => ({ id: r.id, studentId: r.student_id, courseCode: r.course_code, sem: r.level + "-" + r.semester, score: r.score });

/* ---------- sessions + throttling ---------- */
const sessions = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [t, s] of sessions) if (s.exp < now) sessions.delete(t);
  for (const [k, a] of attempts) if (a.until && a.until < now) attempts.delete(k);
}, 10 * 60 * 1000).unref();
function dropSessions(userId) {
  for (const [t, s] of sessions) if (s.userId === userId) sessions.delete(t);
}

const attempts = new Map();
const MAX_FAILS = 5, LOCK_MS = 10 * 60 * 1000;
function lockedFor(key) {
  const a = attempts.get(key);
  return a && a.until > Date.now() ? Math.ceil((a.until - Date.now()) / 60000) : 0;
}
function recordFail(key) {
  const a = attempts.get(key) || { n: 0, until: 0 };
  if (a.until && a.until <= Date.now()) { a.n = 0; a.until = 0; }
  a.n++;
  if (a.n >= MAX_FAILS) a.until = Date.now() + LOCK_MS;
  attempts.set(key, a);
}
function checkLock(key) {
  const wait = lockedFor(key);
  if (wait) throw new HttpError(429, "Too many failed attempts. Try again in " + wait + " minute(s).");
}

// A session is valid only while its account still exists (deleted accounts are signed out at once).
function authenticate(req) {
  const h = req.headers.authorization || "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : "";
  const s = token && sessions.get(token);
  if (!s || s.exp < Date.now()) return null;
  const u = db.prepare("SELECT id, role, initial FROM users WHERE id = ?").get(s.userId);
  if (!u || u.role !== s.role) { sessions.delete(token); return null; }
  return { token, role: s.role, userId: s.userId, studentId: s.role === "student" ? s.userId : null, initial: u.initial === 1 };
}
// While a person still has a first-time / reset password, only these requests are allowed.
const OPEN_WHEN_INITIAL = new Set(["/api/me", "/api/me/password", "/api/logout", "/api/public"]);
const needUser = ctx => { if (!ctx.user) throw new HttpError(401, "Please sign in."); };
const needAdmin = ctx => {
  needUser(ctx);
  if (ctx.user.role !== "admin") throw new HttpError(403, "Administrator access required.");
};
const getUser = id => db.prepare("SELECT * FROM users WHERE id = ?").get(id);

/* ---------- routes ---------- */
const routes = [];
const route = (method, pattern, handler) => routes.push({ method, re: new RegExp("^" + pattern + "$"), handler });

/* public */
function startSession(row) {
  const token = crypto.randomBytes(32).toString("hex");
  sessions.set(token, { userId: row.id, role: row.role, exp: Date.now() + SESSION_MS });
  return { token, role: row.role, userId: row.id, studentId: row.role === "student" ? row.id : null, name: row.name, initial: row.initial === 1 };
}

route("GET", "/api/public", () => ({ needsSetup: adminCount() === 0, demoHint: adminCount() === 0 ? SETUP_HINT : null }));

// First-time setup, step 1: is the demo password right? (so a wrong one is reported before the form is filled in)
route("POST", "/api/setup/check", ctx => {
  if (adminCount() > 0) throw new HttpError(409, "An administrator already exists. Please sign in.");
  const key = "setup|" + ctx.ip;
  checkLock(key);
  const pw = typeof ctx.body.password === "string" ? ctx.body.password : "";
  if (!pw || !sameSecret(pw, SETUP_PASSWORD)) { recordFail(key); throw new HttpError(401, "That is not the demo password."); }
  attempts.delete(key);
  return { ok: true };
});

// Step 2: create the first administrator. Allowed only while there is no administrator at all.
route("POST", "/api/setup", ctx => {
  if (adminCount() > 0) throw new HttpError(409, "An administrator already exists. Please sign in.");
  const key = "setup|" + ctx.ip;
  checkLock(key);
  const demo = typeof ctx.body.demoPassword === "string" ? ctx.body.demoPassword : "";
  if (!sameSecret(demo, SETUP_PASSWORD)) { recordFail(key); throw new HttpError(401, "That is not the demo password."); }
  const email = str(ctx.body.email, "School email", 80).toLowerCase();
  if (!EMAIL_RE.test(email)) throw bad("Use your school email, like name@htu.edu.gh.");
  const pw = newPassword(ctx.body.password, "The password");
  if (pw === SETUP_PASSWORD) throw bad("Choose a different password from the demo password.");
  attempts.delete(key);
  db.prepare("INSERT INTO users (id, role, name, password_hash, initial) VALUES (?, 'admin', 'Administrator', ?, 0)").run(email, hashPassword(pw));
  return startSession(getUser(email));
});

route("POST", "/api/login", ctx => {
  const role = ctx.body.role;
  const id = typeof ctx.body.id === "string" ? ctx.body.id.trim().toLowerCase() : "";
  const pw = typeof ctx.body.password === "string" ? ctx.body.password : "";
  if (!["admin", "student"].includes(role)) throw bad("Choose Administrator or Student.");
  if (role === "student" && !/^\d{1,20}$/.test(id)) throw bad("The Student ID must contain numbers only.");
  if (role === "admin" && !EMAIL_RE.test(id)) throw bad("Enter your school email, like name@htu.edu.gh.");
  if (!pw) throw bad("Enter your password.");

  const key = "login|" + ctx.ip + "|" + role + "|" + id;
  checkLock(key);
  const row = db.prepare("SELECT * FROM users WHERE id = ? AND role = ?").get(id, role);
  const ok = verifyPassword(pw, row ? row.password_hash : DUMMY_HASH) && !!row;
  if (!ok) { recordFail(key); throw new HttpError(401, "Incorrect ID or password."); }

  attempts.delete(key);
  return startSession(row);
});

// Password recovery, step 1: ask for the security question.
// The same message is returned whether the ID is unknown or has no question, so IDs cannot be probed.
const NO_RECOVERY = "Password recovery is not available for this ID. Please ask the administrator to reset your password.";
route("POST", "/api/recover/question", ctx => {
  const id = anyId(ctx.body.id, "The ID");
  const u = getUser(id);
  if (!u || !u.question || !u.answer_hash) throw bad(NO_RECOVERY);
  return { question: u.question };
});

// Step 2: answer the question and choose a new password.
route("POST", "/api/recover/reset", ctx => {
  const id = anyId(ctx.body.id, "The ID");
  const key = "recover|" + ctx.ip + "|" + id;
  checkLock(key);
  const u = getUser(id);
  if (!u || !u.question || !u.answer_hash) throw bad(NO_RECOVERY);
  const answer = typeof ctx.body.answer === "string" ? ctx.body.answer : "";
  if (!verifyPassword(normAnswer(answer), u.answer_hash)) { recordFail(key); throw bad("That answer is not correct."); }
  const pw = newPassword(ctx.body.password, "The new password");
  if (pw === u.id) throw bad("The password must be different from your ID.");
  attempts.delete(key);
  db.prepare("UPDATE users SET password_hash = ?, initial = 0 WHERE id = ?").run(hashPassword(pw), u.id);
  dropSessions(u.id);
  return { ok: true };
});

/* signed-in user */
route("POST", "/api/logout", ctx => {
  if (ctx.user) sessions.delete(ctx.user.token);
  return { ok: true };
});

route("GET", "/api/me", ctx => {
  needUser(ctx);
  const u = getUser(ctx.user.userId);
  return { role: u.role, userId: u.id, studentId: ctx.user.studentId, name: u.name, initial: u.initial === 1, question: u.question || null };
});

route("POST", "/api/me/password", ctx => {
  needUser(ctx);
  const u = getUser(ctx.user.userId);
  const key = "pwchange|" + u.id;
  checkLock(key);
  if (!verifyPassword(typeof ctx.body.old === "string" ? ctx.body.old : "", u.password_hash)) {
    recordFail(key);
    throw bad("The current password is incorrect.");
  }
  const pw = newPassword(ctx.body.password, "The new password");
  if (pw === ctx.body.old) throw bad("The new password must be different from the current one.");
  if (pw === u.id) throw bad("The password must be different from your ID.");
  attempts.delete(key);
  db.prepare("UPDATE users SET password_hash = ?, initial = 0 WHERE id = ?").run(hashPassword(pw), u.id);
  return { ok: true };
});

route("POST", "/api/me/question", ctx => {
  needUser(ctx);
  const q = ctx.body.question;
  if (!SECURITY_QUESTIONS.includes(q)) throw bad("Choose one of the listed questions.");
  const a = str(ctx.body.answer, "The answer", 60);
  db.prepare("UPDATE users SET question = ?, answer_hash = ? WHERE id = ?").run(q, hashPassword(normAnswer(a)), ctx.user.userId);
  return { ok: true };
});

/* administrator: login accounts */
route("GET", "/api/users", ctx => {
  needAdmin(ctx);
  return db.prepare("SELECT id, name, role, initial, (question IS NOT NULL) AS has_question FROM users ORDER BY role, id")
    .all().map(u => ({ id: u.id, name: u.name, role: u.role, initial: u.initial === 1, hasQuestion: !!u.has_question }));
});

route("POST", "/api/users", ctx => {
  needAdmin(ctx);
  const id = digits(ctx.body.id, "The Student ID");
  const pw = newPassword(ctx.body.password, "The password", MIN_INITIAL);
  const s = db.prepare("SELECT id, name FROM students WHERE id = ?").get(id);
  if (getUser(id)) throw new HttpError(409, "That Student ID already has an account.");
  if (!s) throw bad("Add this student under Students first.");
  db.prepare("INSERT INTO users (id, role, name, password_hash, initial) VALUES (?, 'student', ?, ?, 1)").run(s.id, s.name, hashPassword(pw));
  return { ok: true };
});

route("POST", "/api/users/([^/]+)/reset", ctx => {
  needAdmin(ctx);
  const u = getUser(ctx.params[0]);
  if (!u) throw new HttpError(404, "User not found.");
  const pw = newPassword(ctx.body.password, "The password", MIN_INITIAL);
  db.prepare("UPDATE users SET password_hash = ?, initial = ? WHERE id = ?").run(hashPassword(pw), u.role === "student" ? 1 : 0, u.id);
  if (u.id !== ctx.user.userId) dropSessions(u.id);
  return { ok: true };
});

route("DELETE", "/api/users/([^/]+)", ctx => {
  needAdmin(ctx);
  const u = getUser(ctx.params[0]);
  if (!u) throw new HttpError(404, "User not found.");
  if (u.id === ctx.user.userId) throw bad("You cannot delete your own login.");
  if (u.role === "admin" && adminCount() <= 1) throw bad("The last administrator cannot be deleted.");
  db.prepare("DELETE FROM users WHERE id = ?").run(u.id);
  dropSessions(u.id);
  return { ok: true };
});

/* students */
route("GET", "/api/students", ctx => {
  needAdmin(ctx);
  return db.prepare("SELECT id, name, programme, level FROM students ORDER BY id").all().map(studentOut);
});

route("POST", "/api/students", ctx => {
  needAdmin(ctx);
  const b = ctx.body;
  const id = digits(b.id, "The Student ID");
  if (id.length < 3) throw bad("The Student ID must have at least 3 digits.");
  const name = str(b.name, "Full name", 80);
  const programme = str(b.programme, "Programme", 80);
  const lvl = level(b.level);
  if (db.prepare("SELECT 1 FROM students WHERE id = ?").get(id)) throw new HttpError(409, "That student ID already exists.");
  if (getUser(id)) throw new HttpError(409, "That ID is already used by a login account.");
  // The student record and the student's login are created together. First password = the Student ID,
  // and the student must choose a new one at first sign-in.
  tx(() => {
    db.prepare("INSERT INTO students (id, name, programme, level) VALUES (?,?,?,?)").run(id, name, programme, lvl);
    db.prepare("INSERT INTO users (id, role, name, password_hash, initial) VALUES (?, 'student', ?, ?, 1)").run(id, name, hashPassword(id));
  });
  return { ok: true };
});

route("PUT", "/api/students/(\\d+)", ctx => {
  needAdmin(ctx);
  const id = ctx.params[0];
  if (!db.prepare("SELECT 1 FROM students WHERE id = ?").get(id)) throw new HttpError(404, "Student not found.");
  const b = ctx.body;
  db.prepare("UPDATE students SET name = ?, programme = ?, level = ? WHERE id = ?")
    .run(str(b.name, "Full name", 80), str(b.programme, "Programme", 80), level(b.level), id);
  return { ok: true };
});

route("DELETE", "/api/students/(\\d+)", ctx => {
  needAdmin(ctx);
  const r = db.prepare("DELETE FROM students WHERE id = ?").run(ctx.params[0]);   // results + login removed by the database
  if (!r.changes) throw new HttpError(404, "Student not found.");
  dropSessions(ctx.params[0]);
  return { ok: true };
});

/* courses */
route("GET", "/api/courses", ctx => {
  needAdmin(ctx);
  return db.prepare("SELECT code, title, credits FROM courses ORDER BY code").all();
});

route("POST", "/api/courses", ctx => {
  needAdmin(ctx);
  const b = ctx.body;
  const code = str(b.code, "Course code", 12).toUpperCase();
  if (!CODE_RE.test(code)) throw bad("Course code may only contain letters and digits (3 to 12 characters).");
  const title = str(b.title, "Title", 80);
  const credits = int(b.credits, "Credit hours", 1, 6);
  if (db.prepare("SELECT 1 FROM courses WHERE code = ?").get(code)) throw new HttpError(409, "That course code already exists.");
  db.prepare("INSERT INTO courses (code, title, credits) VALUES (?,?,?)").run(code, title, credits);
  return { ok: true };
});

route("PUT", "/api/courses/([^/]+)", ctx => {
  needAdmin(ctx);
  const title = str(ctx.body.title, "Title", 80);
  const credits = int(ctx.body.credits, "Credit hours", 1, 6);
  const r = db.prepare("UPDATE courses SET title = ?, credits = ? WHERE code = ?").run(title, credits, ctx.params[0]);
  if (!r.changes) throw new HttpError(404, "Course not found.");
  return { ok: true };
});

route("DELETE", "/api/courses/([^/]+)", ctx => {
  needAdmin(ctx);
  const r = db.prepare("DELETE FROM courses WHERE code = ?").run(ctx.params[0]);
  if (!r.changes) throw new HttpError(404, "Course not found.");
  return { ok: true };
});

/* results */
route("GET", "/api/results", ctx => {
  needAdmin(ctx);
  return db.prepare("SELECT id, student_id, course_code, level, semester, score FROM results ORDER BY id").all().map(resultOut);
});

route("POST", "/api/results", ctx => {
  needAdmin(ctx);
  const b = ctx.body;
  const studentId = str(b.studentId, "Student", 20);
  const courseCode = str(b.courseCode, "Course", 12);
  const lvl = level(b.level);
  const semester = int(b.semester, "Semester", 1, 2);
  const score = int(b.score, "Score", 0, 100);
  const st = db.prepare("SELECT id FROM students WHERE id = ?").get(studentId);
  const co = db.prepare("SELECT code FROM courses WHERE code = ?").get(courseCode);
  if (!st) throw new HttpError(404, "Student not found.");
  if (!co) throw new HttpError(404, "Course not found.");
  const existing = db.prepare("SELECT id FROM results WHERE student_id = ? AND course_code = ?").get(st.id, co.code);
  db.prepare(`INSERT INTO results (student_id, course_code, level, semester, score) VALUES (?,?,?,?,?)
              ON CONFLICT(student_id, course_code)
              DO UPDATE SET level = excluded.level, semester = excluded.semester, score = excluded.score, updated_at = datetime('now')`)
    .run(st.id, co.code, lvl, semester, score);
  return { ok: true, updated: !!existing };
});

route("DELETE", "/api/results/(\\d+)", ctx => {
  needAdmin(ctx);
  const r = db.prepare("DELETE FROM results WHERE id = ?").run(Number(ctx.params[0]));
  if (!r.changes) throw new HttpError(404, "Result not found.");
  return { ok: true };
});

/* transcript (administrator: any student, student: only their own) */
route("GET", "/api/transcript/(\\d+)", ctx => {
  needUser(ctx);
  const student = db.prepare("SELECT id, name, programme, level FROM students WHERE id = ?").get(ctx.params[0]);
  if (ctx.user.role === "student" && (!student || student.id !== ctx.user.studentId)) {
    throw new HttpError(403, "You can only view your own transcript.");
  }
  if (!student) throw new HttpError(404, "Student not found.");
  const results = db.prepare("SELECT id, student_id, course_code, level, semester, score FROM results WHERE student_id = ? ORDER BY id").all(student.id);
  const courses = db.prepare(`SELECT DISTINCT c.code, c.title, c.credits FROM courses c
                              JOIN results r ON r.course_code = c.code WHERE r.student_id = ? ORDER BY c.code`).all(student.id);
  return { student: studentOut(student), courses, results: results.map(resultOut) };
});

/* data management */
route("DELETE", "/api/data", ctx => {
  needAdmin(ctx);
  tx(() => { db.exec("DELETE FROM results; DELETE FROM students; DELETE FROM courses;"); }); // student logins go with their students
  return { ok: true };
});

route("POST", "/api/seed", ctx => {
  needAdmin(ctx);
  const r = seedDatabase(db, tx, hashPassword);
  for (const [t, s] of sessions) if (s.role === "student") sessions.delete(t);
  return { ok: true, ...r };
});

/* ---------- HTTP plumbing ---------- */
const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".jpeg": "image/jpeg", ".jpg": "image/jpeg", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon"
};

function secureHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'");
}

function sendJson(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", c => {
      size += c.length;
      if (size > MAX_BODY) { reject(new HttpError(413, "Request too large.")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        resolve(v && typeof v === "object" && !Array.isArray(v) ? v : {});
      } catch (e) { reject(bad("Invalid JSON.")); }
    });
    req.on("error", reject);
  });
}

function serveStatic(req, res, pathname) {
  if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405); return res.end(); }
  let rel;
  try { rel = decodeURIComponent(pathname); } catch (e) { res.writeHead(400); return res.end(); }
  if (rel === "/") rel = "/index.html";
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end("Forbidden"); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { "Content-Type": "text/plain" }); return res.end("Not found"); }
    const type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
    res.writeHead(200, { "Content-Type": type, "Cache-Control": type.startsWith("image/") ? "public, max-age=86400" : "no-cache" });
    res.end(req.method === "HEAD" ? undefined : data);
  });
}

const server = http.createServer(async (req, res) => {
  secureHeaders(res);
  const url = new URL(req.url, "http://localhost");
  if (!url.pathname.startsWith("/api/")) return serveStatic(req, res, url.pathname);

  try {
    const match = routes.map(r => ({ r, m: r.method === req.method ? r.re.exec(url.pathname) : null })).find(x => x.m);
    if (!match) {
      const pathExists = routes.some(r => r.re.test(url.pathname));
      throw new HttpError(pathExists ? 405 : 404, pathExists ? "Method not allowed." : "Not found.");
    }
    const body = req.method === "GET" || req.method === "DELETE" ? {} : await readBody(req);
    const params = match.m.slice(1).map(p => { try { return decodeURIComponent(p); } catch (e) { throw bad("Bad URL."); } });
    const ctx = { body, params, user: authenticate(req), ip: req.socket.remoteAddress || "?" };
    if (ctx.user && ctx.user.initial && !OPEN_WHEN_INITIAL.has(url.pathname)) {
      throw new HttpError(403, "Please choose a new password before continuing.");
    }
    sendJson(res, 200, await match.r.handler(ctx));
  } catch (e) {
    if (e instanceof HttpError) return sendJson(res, e.status, { error: e.message });
    console.error(e);
    sendJson(res, 500, { error: "Server error." });
  }
});

server.listen(PORT, () => {
  console.log("HTU Student Transcript System running at http://localhost:" + PORT);
  console.log("Database file: " + DB_PATH);
});
