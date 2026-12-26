// Ein zweiter Firefox neben dem von Playwright. Ein PDF der Druckansicht erzeugt Playwright nur in
// Chromium (page.pdf). Firefox druckt über sein eigenes Fernsteuer-Protokoll (Marionette,
// „WebDriver:Print“) – mit denselben Einstellungen wie „Als PDF speichern“ im Druckdialog: Nennt die
// Seite ein Format (@page size), ist es das Blatt. Gebraucht wird nur das Programm selbst
// (playwright.firefox.executablePath()), kein geckodriver.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const PATIENCE = 30_000; // so lange darf ein einzelner Befehl dauern

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function connect(port, deadline) {
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = net.connect(port, '127.0.0.1');
      socket.once('connect', () => resolve(socket));
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() > deadline) reject(new Error('Firefox nimmt keine Verbindung an (Marionette)'));
        else setTimeout(attempt, 200);
      });
    };
    attempt();
  });
}

// Marionette spricht „Länge:JSON“; Antworten tragen die Nummer der Frage.
function talk(socket) {
  let buffer = Buffer.alloc(0);
  let greeted;
  const hello = new Promise((resolve) => { greeted = resolve; });
  const waiting = new Map();
  let last = 0;
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const colon = buffer.indexOf(':');
      if (colon < 0) return;
      const length = Number(buffer.subarray(0, colon).toString());
      if (buffer.length < colon + 1 + length) return;
      const message = JSON.parse(buffer.subarray(colon + 1, colon + 1 + length).toString());
      buffer = buffer.subarray(colon + 1 + length);
      if (!Array.isArray(message)) { greeted(message); continue; }
      const [, id, error, result] = message;
      const asked = waiting.get(id);
      if (!asked) continue;
      waiting.delete(id);
      clearTimeout(asked.timer);
      if (error) asked.reject(new Error(`${asked.name}: ${error.message ?? JSON.stringify(error)}`));
      else asked.resolve(result);
    }
  });
  const send = (name, params = {}) => new Promise((resolve, reject) => {
    last += 1;
    const id = last;
    const timer = setTimeout(() => {
      waiting.delete(id);
      reject(new Error(`${name}: keine Antwort nach ${PATIENCE / 1000} s`));
    }, PATIENCE);
    waiting.set(id, { name, resolve, reject, timer });
    const text = JSON.stringify([0, id, name, params]);
    socket.write(`${Buffer.byteLength(text)}:${text}`);
  });
  return { hello, send };
}

// Startet Firefox ohne Fenster. → { goto, run, until, print, close }
export async function startFirefox(executable) {
  const port = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'attowbs-firefox-'));
  fs.writeFileSync(path.join(profile, 'user.js'), `user_pref("marionette.port", ${port});\n`);
  const child = spawn(executable, ['--headless', '--marionette', '--no-remote', '--profile', profile], { stdio: 'ignore' });
  const close = async () => {
    child.kill('SIGKILL');
    await new Promise((resolve) => { if (child.exitCode !== null || child.signalCode) resolve(); else child.once('exit', resolve); });
    fs.rmSync(profile, { recursive: true, force: true });
  };
  try {
    const socket = await connect(port, Date.now() + PATIENCE);
    socket.on('error', () => {}); // beim Beenden reißt die Verbindung ab
    const { hello, send } = talk(socket);
    await hello;
    await send('WebDriver:NewSession', { capabilities: { alwaysMatch: {} } });
    // Ohne „sandbox“ läuft das Skript in der Seite selbst: Was es an window setzt, sieht auch die Seite.
    const run = async (script, ...args) => (await send('WebDriver:ExecuteScript', { script, args })).value;
    return {
      goto: (url) => send('WebDriver:Navigate', { url }),
      run,
      // Wartet, bis das Skript etwas Wahres liefert.
      async until(script, ...args) {
        const deadline = Date.now() + PATIENCE;
        for (;;) {
          const value = await run(script, ...args).catch(() => null); // während eines Seitenwechsels gibt es kein Dokument
          if (value) return value;
          if (Date.now() > deadline) throw new Error(`Darauf hat Firefox vergeblich gewartet: ${script}`);
          await new Promise((resolve) => { setTimeout(resolve, 100); });
        }
      },
      // Die Seite als PDF, wie der Druckweg des Browsers sie erzeugt. options: page { width, height } in cm,
      // shrinkToFit … (WebDriver „Print“). → Buffer
      print: async (options = {}) => Buffer.from((await send('WebDriver:Print', options)).value, 'base64'),
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
