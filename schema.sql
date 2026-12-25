-- HTU Student Transcript System: database schema (SQLite)
-- Applied automatically by db.js on every start (all statements are idempotent).

-- Student records (academic data). IDs are digits only, leading zeros kept (text).
CREATE TABLE IF NOT EXISTS students (
  id         TEXT PRIMARY KEY CHECK (length(id) BETWEEN 3 AND 20 AND id NOT GLOB '*[^0-9]*'),
  name       TEXT NOT NULL CHECK (length(trim(name)) > 0),
  programme  TEXT NOT NULL CHECK (length(trim(programme)) > 0),
  level      INTEGER NOT NULL CHECK (level IN (100, 200, 300, 400)),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Login accounts (administrators and students). A student record can exist without a login.
-- A student's school email is their ID + @htu.edu.gh (derived, not stored).
CREATE TABLE IF NOT EXISTS users (
  -- student: digits only (the Student ID). admin: an @htu.edu.gh school email, stored in lower case.
  id            TEXT PRIMARY KEY CHECK (
                  (role = 'student' AND length(id) BETWEEN 3 AND 20 AND id NOT GLOB '*[^0-9]*')
                  OR (role = 'admin' AND length(id) <= 80 AND id LIKE '_%@htu.edu.gh' AND id = lower(id))),
  role          TEXT NOT NULL CHECK (role IN ('admin', 'student')),
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  initial       INTEGER NOT NULL DEFAULT 0 CHECK (initial IN (0, 1)),  -- 1 = must choose own password
  question      TEXT,                                                  -- recovery question
  answer_hash   TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- A student login must belong to an existing student record.
CREATE TRIGGER IF NOT EXISTS trg_users_student_exists
BEFORE INSERT ON users WHEN NEW.role = 'student'
  AND NOT EXISTS (SELECT 1 FROM students WHERE id = NEW.id)
BEGIN SELECT RAISE(ABORT, 'No such student'); END;

-- Deleting a student removes their login; renaming a student renames their login.
CREATE TRIGGER IF NOT EXISTS trg_students_delete
AFTER DELETE ON students
BEGIN DELETE FROM users WHERE id = OLD.id AND role = 'student'; END;

CREATE TRIGGER IF NOT EXISTS trg_students_rename
AFTER UPDATE OF name ON students
BEGIN UPDATE users SET name = NEW.name WHERE id = NEW.id AND role = 'student'; END;

CREATE TABLE IF NOT EXISTS courses (
  code    TEXT PRIMARY KEY COLLATE NOCASE CHECK (length(code) BETWEEN 3 AND 12),
  title   TEXT NOT NULL CHECK (length(trim(title)) > 0),
  credits INTEGER NOT NULL CHECK (credits BETWEEN 1 AND 6)
);

CREATE TABLE IF NOT EXISTS results (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id  TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE ON UPDATE CASCADE,
  course_code TEXT NOT NULL COLLATE NOCASE REFERENCES courses(code) ON DELETE CASCADE ON UPDATE CASCADE,
  level       INTEGER NOT NULL CHECK (level IN (100, 200, 300, 400)),
  semester    INTEGER NOT NULL CHECK (semester IN (1, 2)),
  score       INTEGER NOT NULL CHECK (score BETWEEN 0 AND 100),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (student_id, course_code)          -- one result per student per course
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_results_student ON results(student_id);
CREATE INDEX IF NOT EXISTS idx_results_course  ON results(course_code);
CREATE INDEX IF NOT EXISTS idx_students_name   ON students(name);
CREATE INDEX IF NOT EXISTS idx_users_role      ON users(role);

-- Convenience view for reporting in any SQLite browser.
CREATE VIEW IF NOT EXISTS v_transcript AS
SELECT s.id AS student_id, s.name, s.programme,
       r.level, r.semester, c.code, c.title, c.credits, r.score
FROM results r
JOIN students s ON s.id = r.student_id
JOIN courses  c ON c.code = r.course_code;
