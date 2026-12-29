// Shared setup for the emulator test suites.
//
// Run them with `npm run test:rules` / `npm run test:triggers`, which wrap the
// files in `firebase emulators:exec` so the emulator is started and torn down
// around each run. Nothing here talks to the real project.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

// The port comes from firebase.json so the tests and the emulator cannot drift
// apart. FIRESTORE_EMULATOR_PORT overrides it, for a machine where 8080 is
// already taken by something else.
function emulatorPort() {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'firebase.json'), 'utf8'));
  return Number(process.env.FIRESTORE_EMULATOR_PORT ?? cfg.emulators?.firestore?.port ?? 8080);
}

// Same reasoning as emulatorPort, for the suites that call a function over HTTP
// instead of writing a document and waiting for a trigger.
function functionsPort() {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'firebase.json'), 'utf8'));
  return Number(process.env.FUNCTIONS_EMULATOR_PORT ?? cfg.emulators?.functions?.port ?? 5001);
}

function rules() {
  return fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');
}

function firestoreConfig() {
  return { rules: rules(), host: '127.0.0.1', port: emulatorPort() };
}

// A tiny assertion counter, so a suite can report "N passed, M failed" and exit
// non-zero. Not worth a framework for three files.
function reporter() {
  const state = { pass: 0, fail: 0 };

  function ok(name) { console.log(`  ok    ${name}`); state.pass++; }
  function bad(name, detail) {
    console.log(`  FAIL  ${name}${detail ? '  ->  ' + detail : ''}`);
    state.fail++;
  }

  return {
    // Expects a rules decision: 'allow' or 'deny'.
    async check(name, expect, fn, { assertSucceeds, assertFails }) {
      try {
        await (expect === 'allow' ? assertSucceeds(fn()) : assertFails(fn()));
        ok(`[${expect}] ${name}`);
      } catch (e) {
        bad(`[${expect}] ${name}`, String(e).split('\n')[0].slice(0, 150));
      }
    },
    expect(name, cond, detail = '') { cond ? ok(name) : bad(name, detail); },
    section(title) { console.log(`\n=== ${title} ===`); },
    finish() {
      console.log(`\n${state.pass} passed, ${state.fail} failed`);
      process.exit(state.fail ? 1 : 0);
    },
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Polls until `predicate` is true. Triggers are asynchronous and the emulator
// is slower than production, so everything that waits on one waits here.
async function waitFor(label, predicate, timeoutMs = 25000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return true;
    await sleep(400);
  }
  console.log(`  TIMEOUT waiting for: ${label}`);
  return false;
}

module.exports = {
  ROOT, emulatorPort, functionsPort, rules, firestoreConfig, reporter, sleep, waitFor,
};
