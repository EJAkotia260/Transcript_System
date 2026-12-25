"use strict";
// Test-data generator: 200 students, 53 courses, 2,225 results (deterministic: same data every run).
// Student IDs follow the HTU pattern 03 + entry year + 08 + 4-digit number, e.g. 0325080072.
// Every test student gets a login with the password "student123" (they are asked to change it).

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const COMMON = [
  { code: "COM101", title: "Communication Skills I", credits: 2, level: 100, sem: 1 },
  { code: "MAT101", title: "Algebra and Trigonometry", credits: 3, level: 100, sem: 1 },
  { code: "COM102", title: "Communication Skills II", credits: 2, level: 100, sem: 2 },
  { code: "MAT102", title: "Calculus I", credits: 3, level: 100, sem: 2 },
  { code: "ENT301", title: "Entrepreneurship Studies", credits: 2, level: 300, sem: 1 }
];

// Two programme courses per semester, in order 100-1, 100-2, 200-1, ... 400-2.
const PROGRAMMES = [
  { name: "BSc Computer Science", prefix: "CSC", titles: [
    "Introduction to Programming", "Digital Logic Design", "Object-Oriented Programming", "Computer Organisation",
    "Data Structures and Algorithms", "Database Systems", "Web Applications Development", "Computer Networks",
    "Operating Systems", "Software Engineering", "Artificial Intelligence", "Information Security",
    "Machine Learning", "Distributed Systems", "Mobile Application Development", "Final Year Project" ] },
  { name: "BEng Electrical and Electronic Engineering", prefix: "EEE", titles: [
    "Basic Electricity", "Engineering Drawing", "Workshop Practice", "Electronic Devices I",
    "Circuit Theory", "Digital Electronics", "Electrical Machines I", "Signals and Systems",
    "Power Systems I", "Control Systems", "Microprocessor Systems", "Telecommunications Principles",
    "Power Electronics", "High Voltage Engineering", "Renewable Energy Systems", "Final Year Project" ] },
  { name: "BTech Accountancy", prefix: "ACC", titles: [
    "Principles of Accounting I", "Introduction to Business", "Principles of Accounting II", "Business Statistics",
    "Financial Accounting I", "Cost Accounting", "Financial Accounting II", "Business Law",
    "Auditing I", "Taxation I", "Management Accounting", "Public Sector Accounting",
    "Advanced Financial Reporting", "Auditing II", "Corporate Finance", "Research Project" ] }
];

const FEMALE = ["Ama", "Akosua", "Abena", "Adwoa", "Efua", "Esi", "Yaa", "Afia", "Akua", "Araba", "Mavis", "Gifty", "Linda", "Comfort", "Patience", "Priscilla", "Eunice", "Mercy", "Felicia", "Josephine", "Dorcas", "Belinda", "Cynthia", "Gloria", "Rebecca", "Selina", "Vida", "Nana Ama", "Elorm", "Dzifa"];
const MALE = ["Kofi", "Kwame", "Kwabena", "Kwaku", "Yaw", "Kojo", "Fiifi", "Nii", "Nana Kofi", "Emmanuel", "Samuel", "Daniel", "Isaac", "Michael", "Prince", "Richard", "Eric", "Francis", "Joseph", "Benjamin", "Bright", "Jonathan", "Felix", "Edem", "Selorm", "Mawuli", "Kwesi", "Kelvin", "Dennis", "Godwin"];
const SURNAMES = ["Mensah", "Boateng", "Owusu", "Asante", "Agyeman", "Appiah", "Osei", "Addo", "Ofori", "Acheampong", "Adjei", "Amoah", "Antwi", "Quaye", "Tetteh", "Nartey", "Lamptey", "Ankrah", "Darko", "Yeboah", "Gyamfi", "Badu", "Sarpong", "Frimpong", "Amponsah", "Kumi", "Bonsu", "Tagoe", "Dogbe", "Agbeko", "Amegashie", "Kpodo", "Ahiabor", "Fiawoo", "Gbeddy", "Tsikata", "Mawuenyega", "Attipoe", "Adzraku", "Akpabli"];

const LEVEL_COUNTS = { 100: 60, 200: 55, 300: 45, 400: 40 }; // = 200 students
const ENTRY_YEAR = { 100: 26, 200: 25, 300: 24, 400: 23 };     // two-digit entry year
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

function generate() {
  const rand = mulberry32(2026);
  const pick = arr => arr[Math.floor(rand() * arr.length)];
  const gauss = () => { const u = 1 - rand(), v = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };

  const courses = COMMON.map(c => ({ code: c.code, title: c.title, credits: c.credits, level: c.level, sem: c.sem, programme: null }));
  const progCourses = PROGRAMMES.map(() => ({}));
  PROGRAMMES.forEach((p, pi) => {
    p.titles.forEach((title, i) => {
      const semIndex = Math.floor(i / 2);
      const level = 100 + Math.floor(semIndex / 2) * 100;
      const sem = (semIndex % 2) + 1;
      const code = p.prefix + (level / 100) + String(i % 2 + (sem - 1) * 2 + 1).padStart(2, "0");
      const c = { code, title, credits: i % 3 === 2 ? 2 : 3, level, sem, programme: p.name };
      courses.push(c);
      (progCourses[pi][level + "-" + sem] = progCourses[pi][level + "-" + sem] || []).push(c);
    });
  });

  const students = [], usedNames = new Set(), seq = {};
  for (const lvl of [100, 200, 300, 400]) {
    for (let i = 0; i < LEVEL_COUNTS[lvl]; i++) {
      let name;
      do {
        const first = rand() < 0.5 ? pick(FEMALE) : pick(MALE);
        name = first + " " + pick(SURNAMES);
      } while (usedNames.has(name));
      usedNames.add(name);
      const yy = ENTRY_YEAR[lvl];
      seq[yy] = (seq[yy] || 0) + 1;
      const r = rand();
      const pi = r < 0.45 ? 0 : r < 0.75 ? 1 : 2;
      students.push({
        id: "03" + yy + "08" + String(seq[yy]).padStart(4, "0"),
        name, programme: PROGRAMMES[pi].name, level: lvl, _pi: pi,
        _ability: 63 + gauss() * 11
      });
    }
  }

  const results = [];
  for (const s of students) {
    const sems = [];
    for (let l = 100; l < s.level; l += 100) sems.push([l, 1], [l, 2]);
    sems.push([s.level, 1]);
    for (const [lvl, sem] of sems) {
      const list = [...COMMON.filter(c => c.level === lvl && c.sem === sem), ...(progCourses[s._pi][lvl + "-" + sem] || [])];
      for (const c of list) {
        results.push({ studentId: s.id, courseCode: c.code, level: lvl, semester: sem, score: clamp(Math.round(s._ability + gauss() * 9), 15, 98) });
      }
    }
  }

  return {
    students: students.map(s => ({ id: s.id, name: s.name, programme: s.programme, level: s.level })),
    courses: courses.map(c => ({ code: c.code, title: c.title, credits: c.credits })),
    results
  };
}

// Replaces all students, courses, results and student logins in the database. Administrator accounts are kept.
function seedDatabase(db, tx, hashPassword) {
  const data = generate();
  const hash = hashPassword("student123"); // one shared hash keeps seeding fast
  tx(() => {
    db.exec("DELETE FROM results; DELETE FROM students; DELETE FROM courses; DELETE FROM users WHERE role = 'student';");
    db.exec("DELETE FROM sqlite_sequence WHERE name = 'results'");
    const insC = db.prepare("INSERT INTO courses (code, title, credits) VALUES (?,?,?)");
    data.courses.forEach(c => insC.run(c.code, c.title, c.credits));
    const insS = db.prepare("INSERT INTO students (id, name, programme, level) VALUES (?,?,?,?)");
    const insU = db.prepare("INSERT INTO users (id, role, name, password_hash, initial) VALUES (?, 'student', ?, ?, 1)");
    data.students.forEach(s => { insS.run(s.id, s.name, s.programme, s.level); insU.run(s.id, s.name, hash); });
    const insR = db.prepare("INSERT INTO results (student_id, course_code, level, semester, score) VALUES (?,?,?,?,?)");
    data.results.forEach(r => insR.run(r.studentId, r.courseCode, r.level, r.semester, r.score));
  });
  return { students: data.students.length, courses: data.courses.length, results: data.results.length, sampleId: data.students[0].id };
}

module.exports = { generate, seedDatabase };
