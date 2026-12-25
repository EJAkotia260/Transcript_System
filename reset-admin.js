"use strict";
// Lost the administrator password?   node reset-admin.js <school email> <new password>
// (npm run reset-admin -- name@htu.edu.gh NewPass123). The administrator must choose a new password after signing in.
// Run it with the server stopped or running; it only changes that one account.
const { db } = require("./db");
const { hashPassword } = require("./auth");

const email = (process.argv[2] || "").trim().toLowerCase();
const pw = process.argv[3];
if (!/^[^\s@]+@htu\.edu\.gh$/.test(email) || !pw || pw.length < 6 || pw.length > 40) {
  console.error("Usage: node reset-admin.js <administrator school email> <new password, 6 to 40 characters>");
  const list = db.prepare("SELECT id FROM users WHERE role = 'admin'").all().map(r => r.id);
  console.error(list.length ? "Administrators: " + list.join(", ") : "There is no administrator yet. Open the site and use the first-time setup.");
  process.exit(1);
}
const r = db.prepare("UPDATE users SET password_hash = ?, initial = 1 WHERE id = ? AND role = 'admin'").run(hashPassword(pw), email);
if (!r.changes) { console.error("No administrator with the email " + email + "."); process.exit(1); }
console.log("Password for administrator " + email + " has been reset. They must choose a new one at next sign-in.");
