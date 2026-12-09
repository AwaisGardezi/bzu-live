/**
 * BZU Live — one-window launcher
 *
 * Starts the newsroom server, opens the admin panel, and shuts it down
 * cleanly when this window closes.
 *
 * Run with START.bat (recommended) or:
 *   node start-all.js
 */

'use strict';

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');
const poster = require('./poster');

const ROOT = __dirname;
const SERVER_PORT = Number(process.env.PORT || 5173);

const children = [];
let shuttingDown = false;

function line(prefix, text) {
  const stamp = new Date().toLocaleTimeString('en-GB', { hour12: false });
  String(text)
    .replace(/\r/g, '')
    .split('\n')
    .filter((l) => l.trim())
    .forEach((l) => console.log('[' + stamp + '] ' + prefix + ' ' + l));
}

function missingPackages(dir) {
  const pkgFile = path.join(dir, 'package.json');
  if (!fs.existsSync(pkgFile)) return [];
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
  } catch {
    return [];
  }
  return Object.keys(pkg.dependencies || {}).filter((name) => {
    const parts = name.split('/');
    return !fs.existsSync(path.join(dir, 'node_modules', ...parts));
  });
}

function ensureDeps(dir, label) {
  const missing = missingPackages(dir);
  if (!missing.length) return true;
  console.log('[launcher] First run: installing ' + label + ' packages (one time)...');
  console.log('[launcher] Missing: ' + missing.join(', '));
  const result = spawnSync('npm', ['install', '--no-audit', '--no-fund'], {
    cwd: dir,
    stdio: 'inherit',
    shell: true
  });
  if (result.error || result.status !== 0) {
    console.error('[launcher] npm install failed in ' + dir + '. Run it manually once, then retry.');
    return false;
  }
  return missingPackages(dir).length === 0;
}

function start(name, script, cwd) {
  const child = spawn(process.execPath, [script], {
    cwd,
    env: Object.assign({}, process.env, { FORCE_COLOR: '1' }),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });

  child.stdout.on('data', (d) => line('[' + name + ']', d.toString()));
  child.stderr.on('data', (d) => line('[' + name + ']', d.toString()));
  child.on('exit', (code) => {
    if (shuttingDown) return;
    console.error('[launcher] ' + name + ' stopped unexpectedly (code ' + code + ').');
    if (name === 'server') shutdown(1);
  });

  children.push({ name, child });
  return child;
}

function ping(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 1500 }, (res) => {
      res.resume();
      resolve(res.statusCode >= 200 && res.statusCode < 500);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitFor(url, tries) {
  for (let i = 0; i < tries; i++) {
    if (await ping(url)) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    /* the URL is printed anyway */
  }
}

function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('\n[launcher] Shutting down BZU Live…');
  for (const { child } of children) {
    try {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      } else {
        child.kill('SIGTERM');
      }
    } catch {
      /* already gone */
    }
  }
  setTimeout(() => process.exit(code || 0), 300);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.on('SIGHUP', () => shutdown(0));
process.on('exit', () => {
  for (const { child } of children) {
    try {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      } else {
        child.kill('SIGKILL');
      }
    } catch {
      /* ignore */
    }
  }
});

(async function main() {
  console.log('');
  console.log('  ============================================');
  console.log('     BZU LIVE — University Newsroom');
  console.log('  ============================================');
  console.log('');

  const major = Number(process.versions.node.split('.')[0]);
  if (!Number.isFinite(major) || major < 18) {
    console.error('[launcher] Node.js 18 or newer is required. This is Node ' + process.versions.node + '.');
    process.exit(1);
  }

  for (const dir of ['data', 'data/posters', 'data/uploads']) {
    fs.mkdirSync(path.join(ROOT, dir), { recursive: true });
  }

  const rootDepsOk = ensureDeps(ROOT, 'BZU Live');
  if (!rootDepsOk) {
    console.log('[launcher] Continuing without optional BZU Live packages. The poster tool may still work.');
  }

  const browser = poster.findBrowser();
  if (browser) console.log('[launcher] Poster renderer: ' + browser);
  else {
    console.log('[launcher] No Edge or Chrome found. Posters will use the SVG fallback.');
    console.log('[launcher] Install Microsoft Edge or Google Chrome for PNG posters.');
  }

  start('server', path.join(ROOT, 'server.js'), ROOT);
  const serverUp = await waitFor('http://127.0.0.1:' + SERVER_PORT + '/api/health', 40);

  console.log('');
  console.log('  Poster tool : http://localhost:' + SERVER_PORT + '/');
  console.log('  Login       : bzulive2026 (change it in Settings)');
  console.log('');
  console.log('  Keep this window open while you use the poster tool.');
  console.log('');

  if (!serverUp) console.error('[launcher] The server did not respond. Check the log above.');
  else if (process.env.NO_BROWSER !== '1') openBrowser('http://localhost:' + SERVER_PORT + '/');
})();
