"use strict";
// npm run seed  : replaces ALL students, courses, results and student logins with the 200-student test data.
// Administrator accounts are kept. Every test student's password is "student123".
const { db, tx, DB_PATH, setSetting } = require("./db");
const { hashPassword } = require("./auth");
const { seedDatabase } = require("./seed-lib");

const r = seedDatabase(db, tx, hashPassword);
setSetting("seeded", "1");
console.log("Database: " + DB_PATH);
console.log("Seeded " + r.students + " students, " + r.courses + " courses, " + r.results + " results (and " + r.students + " student logins).");
console.log('Try student ID ' + r.sampleId + ' with password "student123".');
