# HTU Student Transcript System (Node server + SQLite) - combined version

Start: `node server.js` (Node 22.13 or newer, no packages to install), then open http://localhost:3000

The database `data/transcript.db` already contains the test data: 200 students, 53 courses, 2,225 results and 200 student logins.

## First sign-in (administrator)
No administrator is shipped. On the sign-in page choose Administrator, enter the demo password `admin123`, press Continue, then enter your `@htu.edu.gh` school email and a password of at least 8 characters.
(Change the demo password with the `ADMIN_PASSWORD` environment variable.)

## Students
- Sign in with the Student ID. Every test student's password is `student123`. A student you add yourself gets the Student ID as the first password.
- At first sign-in the student must choose a new password (8+ characters, not the ID). The server blocks everything else until they do.
- Student email = Student ID + `@htu.edu.gh` (derived, shown in the Students table, search and transcript).
- Forgotten password: "Forgot password?" on the sign-in page (needs a recovery question saved under Settings), or the administrator resets it in Settings.

## Commands
- `npm run seed` replaces all students/courses/results/student logins with the 200-student test data.
- `node reset-admin.js name@htu.edu.gh NewPassword` resets an administrator password.
- `NO_SEED=1 node server.js` on a brand-new database starts empty. `PORT=8080`, `DB_PATH=...` also supported.
- An older database (earlier versions of this project) is never deleted: it is renamed to `transcript.db.<date>.bak` and a new one is created.

Sign-in is limited to 5 wrong tries per 10 minutes. Passwords are stored with scrypt.
