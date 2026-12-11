# Finance Tracker

A one-page SGD money diary with shared bills and UOB UNI$ cap tracking, built from the handover spec.
It is a PWA: open it on GitHub Pages and use "Add to Home Screen". Data stays in the browser on each device, with optional automatic backup to the owner's private GitHub repository (Backup button, top right).

- `index.html`: the page
- `js/config.js`: all fixed values (categories, cards, caps)
- `js/store.js`: storage and the four actions (list, add, update, delete) with validation
- `js/totals.js`, `js/uni.js`: monthly balance and UNI$ maths
- `js/app.js`: the screen
- `js/backup.js`: backup to a private GitHub repo (fine-grained token stored on the device only) and backup files
- `sw.js`, `manifest.webmanifest`: offline/install support (bump `VERSION` in sw.js after changes)

Tests: `node --test tests/store.test.mjs tests/backup.test.mjs` and `node tests/acceptance.test.mjs`.
