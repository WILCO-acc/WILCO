# Finance Tracker

A one-page SGD money diary with shared bills and UOB UNI$ cap tracking, built from the handover spec.
It is a PWA: open it on GitHub Pages and use "Add to Home Screen". Data stays in the browser on each device.

- `index.html`: the page
- `js/config.js`: all fixed values (categories, cards, caps)
- `js/store.js`: storage and the four actions (list, add, update, delete) with validation
- `js/totals.js`, `js/uni.js`: monthly balance and UNI$ maths
- `js/app.js`: the screen
- `data/seed-entries.json`: existing entries, loaded once on a device's first open
- `sw.js`, `manifest.webmanifest`: offline/install support (bump `VERSION` in sw.js after changes)

Tests: `node --test tests/store.test.mjs` and `node tests/acceptance.test.mjs`.
