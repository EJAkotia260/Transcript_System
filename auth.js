"use strict";
const crypto = require("crypto");

// Format: scrypt$<salt b64>$<hash b64>
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 32);
  return "scrypt$" + salt.toString("base64") + "$" + hash.toString("base64");
}

function verifyPassword(password, stored) {
  try {
    const [scheme, saltB64, hashB64] = String(stored).split("$");
    if (scheme !== "scrypt") return false;
    const expected = Buffer.from(hashB64, "base64");
    const actual = crypto.scryptSync(password, Buffer.from(saltB64, "base64"), expected.length);
    return crypto.timingSafeEqual(actual, expected);
  } catch (e) {
    return false;
  }
}

// Security answers are compared ignoring case and surrounding spaces.
const normAnswer = a => String(a).trim().toLowerCase();

module.exports = { hashPassword, verifyPassword, normAnswer };
