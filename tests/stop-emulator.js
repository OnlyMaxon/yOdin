// Frees the Firestore emulator port before a suite starts.
//
// Why this exists: on Windows, `firebase emulators:exec` does not take the
// Firestore emulator down with it. The CLI reports "Stopping Firestore
// Emulator" and exits, but the Java child it spawned keeps listening on 8080
// indefinitely -- measured, not assumed: still held a full minute after exit.
// The next run then dies on "Could not start Firestore Emulator, port taken",
// so `npm test` could never get past its first suite on such a machine.
//
// Rather than hunt the process down -- which needs a different command on every
// OS and can pick the wrong pid -- this asks the emulator to stop. It serves
// POST /shutdown for exactly that, and the Java process then exits on its own.
//
// Wired into `pretest:*` so a leftover from any earlier run is cleared, and
// `posttest:*` so a green run leaves nothing behind. Doing nothing, because the
// port is already free, is the normal case and prints nothing.
const net = require('net');
const { emulatorPort } = require('./helpers');

const PORT = emulatorPort();
const HOST = '127.0.0.1';

// A plain TCP connect rather than an HTTP request: something listening on the
// port but not speaking HTTP would leave fetch waiting for its own timeout.
function listening() {
  return new Promise((resolve) => {
    const sock = net
      .connect({ host: HOST, port: PORT })
      .setTimeout(1500)
      .once('connect', () => { sock.destroy(); resolve(true); })
      .once('timeout', () => { sock.destroy(); resolve(false); })
      .once('error', () => resolve(false));
  });
}

// The emulator answers GET / with exactly "Ok". Confirmed before stopping
// anything, because the port is only the emulator's by convention -- if there
// is something else of the user's on 8080, that is theirs, and a test script
// has no business shutting it down.
async function isEmulator() {
  try {
    const res = await fetch('http://' + HOST + ':' + PORT + '/', {
      signal: AbortSignal.timeout(2000),
    });
    return res.status === 200 && (await res.text()).trim() === 'Ok';
  } catch {
    return false;
  }
}

(async () => {
  if (!(await listening())) return;

  if (!(await isEmulator())) {
    console.error(
      'Port ' + PORT + ' is in use by something that is not the Firestore ' +
        'emulator.\nStop it yourself, or move the suite with ' +
        'FIRESTORE_EMULATOR_PORT=<port>.',
    );
    process.exit(1);
  }

  await fetch('http://' + HOST + ':' + PORT + '/shutdown', {
    method: 'POST',
    signal: AbortSignal.timeout(5000),
  }).catch(() => {});

  // Shutdown is not instant, and starting the next emulator a moment too early
  // is the exact failure this file exists to prevent.
  for (let waited = 0; waited < 20000; waited += 250) {
    if (!(await listening())) {
      console.log('stopped a leftover Firestore emulator on port ' + PORT);
      return;
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  console.error('Firestore emulator on port ' + PORT + ' did not stop after /shutdown.');
  process.exit(1);
})();
