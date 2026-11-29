/** Verify final filesystem resources, native shell provenance, and an isolated Host. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import * as asar from '@electron/asar';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readCordisConfiguration } from '../dist/native/intranet.js';
import { archivePath } from '../dist/native/archive.js';
import { intranetExecutable, nativeCliExecutable } from '../dist/native/cli.js';
import { app, artifacts, pin, release, repository, target, verifyUpstream } from './native-common.mjs';
import { smokeNativeWindow } from './native-gui-smoke.mjs';
import { assertMinimumNodeVersion, officeValidationEnabled } from '../dist/native/validation.js';

verifyUpstream();
const unpacked = join(release, 'win-unpacked');
const application = join(unpacked, 'resources/app.asar');
assert.ok(existsSync(application), 'Use upstream ASAR layout and complete native unpacking');
const read = file => asar.extractFile(application, archivePath(file));
const metadata = JSON.parse(read('package.json'));
assert.equal(metadata.version, pin.version);
assert.equal(metadata.dshIntranetBuild.upstream, pin.commit);
assert.equal(metadata.dshIntranetBuild.productAnalytics, false);
assert.equal(metadata.dshMandatoryUpdatePolicy, undefined);
assert.equal(metadata.main, 'lib/main.js');
assert.deepEqual(readFileSync(join(unpacked, 'resources/tray.ico')), readFileSync(join(app, 'resources/tray-windows.ico')));
assert.ok(!existsSync(join(unpacked, 'resources/app-update.yml')));
assert.deepEqual(read('lib/main.js'), readFileSync(join(app, 'lib/main.js')));
for (const file of ['shared-texture-hop.node', 'shared-texture-ingress.node', 'frame-forwarding.node', 'frame-forwarding.json']) {
  const relative = `lib/native/win32-x64/${file}`;
  const built = readFileSync(join(app, relative));
  assert.deepEqual(read(relative), built, relative);
  assert.deepEqual(readFileSync(join(unpacked, 'resources/app.asar.unpacked', relative)), built, relative);
}
assert.deepEqual(readFileSync(join(unpacked, nativeCliExecutable)), readFileSync(join(unpacked, intranetExecutable)));
assert.deepEqual(readFileSync(join(unpacked, 'resources/runtime/cli/bin/dsh.cmd')), readFileSync(join(app, 'cli/dsh.cmd')));
const nodeVersion = execFileSync(join(unpacked, intranetExecutable), ['-p', 'process.versions.node'], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '' },
  encoding: 'utf8', timeout: 15000,
}).trim();
assertMinimumNodeVersion(nodeVersion, pin.nodeMinimum);
const inventory = JSON.parse(read('dsh/desktop-runtime.json'));
assert.equal(inventory.release.version, pin.version);
assert.equal(inventory.release.nodeVersion, nodeVersion);
assert.equal(inventory.platform, 'win32');
assert.equal(inventory.arch, 'x64');
for (const file of inventory.files) {
  const body = read(`dsh/${file.path}`);
  assert.equal(body.length, file.bytes, file.path);
  assert.equal(createHash('sha256').update(body).digest('hex'), file.sha256, file.path);
}
// Verify the exact engine selected in the newly resolved production graph.
const office = pin.officeKit;
assert.equal(JSON.parse(read('dsh/node_modules/@deepseek-ai/libreoffice-kit/package.json')).version, office.version);
assert.equal(createHash('sha256').update(read('dsh/node_modules/@deepseek-ai/libreoffice-kit/lib/index.js')).digest('hex'), office.entrySha256);
assert.equal(JSON.parse(read(`dsh/node_modules/${office.windowsEngine.name}/package.json`)).version, office.windowsEngine.version);
const engineRoot = `dsh/node_modules/${office.windowsEngine.name}`;
const prebuilds = JSON.parse(read(`${engineRoot}/prebuilds.json`));
assert.equal(prebuilds.engine.executable, office.windowsEngine.executable);
assert.equal(createHash('sha256').update(read(`${engineRoot}/${office.windowsEngine.executable}`)).digest('hex'), office.windowsEngine.executableSha256);
const overlay = JSON.parse(readFileSync(join(target, 'intranet-overlay.json')));
const embedded = pin.embeddedPlugins[0];
assert.equal(overlay.embeddedPlugin.integrity, embedded.integrity);
assert.equal('sha512-' + createHash('sha512').update(read(`dsh/bootstrap-plugins/${embedded.archive}`)).digest('base64'), embedded.integrity);
assert.equal(JSON.parse(read(`dsh/node_modules/${embedded.name}/package.json`)).version, embedded.version);
for (const { file, sha256 } of overlay.embeddedPlugin.files) {
  assert.equal(createHash('sha256').update(read(`dsh/${file}`)).digest('hex'), sha256, file);
}
for (const { file, sha256 } of overlay.files) {
  assert.equal(createHash('sha256').update(read(`dsh/${file}`)).digest('hex'), sha256);
  const rows = readCordisConfiguration(read(`dsh/${file}`).toString());
  const flat = rows.flatMap(row => row.insert ?? [row]).flatMap(row => row.name === '@deepseek-ai/dsh-agent-preset' ? row.config.plugins : [row]);
  assert.equal(flat.find(row => row.id === 'tool-web').config.search, false);
  if (file.includes('/dsh-base/')) {
    for (const id of ['web-search-deepseek', 'web-deepseek-api']) {
      assert.equal(flat.find(row => row.id === id).disabled, true, `${id} must stay disabled`);
    }
    assert.notEqual(flat.find(row => row.id === 'web-fetch-http').disabled, true, 'HTTP fetch must stay enabled');
  }
}
const installer = readdirSync(release).filter(name => name.endsWith('.exe'));
assert.equal(installer.length, 1, 'Exactly one installer is required');
const scratch = mkdtempSync(join(artifacts, 'smoke-'));
let smoke;
try {
  const descriptor = join(scratch, 'desktop-runtime.json');
  writeFileSync(descriptor, JSON.stringify(inventory));
  const tsx = createRequire(join(app, 'package.json')).resolve('tsx/cli');
  execFileSync(process.execPath, [tsx, join(repository, 'scripts/native-upstream-smoke.mjs'), app,
    join(application, 'dsh'), join(unpacked, 'Harness Desktop Intranet.exe'), join(unpacked, 'resources/runtime'), descriptor],
  { timeout: 360_000, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const output = execFileSync(join(unpacked, 'Harness Desktop Intranet.exe'), [
    '--expose-internals', join(repository, 'scripts/native-runtime-smoke.mjs'), join(application, 'dsh'), join(unpacked, 'resources/runtime'),
  ], {
    timeout: 300_000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8',
    env: { ...process.env, DSH_HOME: scratch, DSH_TELEMETRY_DISABLED: '1', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '' },
  });
  const line = output.split(/\r?\n/u).find(value => value.startsWith('INTRANET_SMOKE '));
  assert.ok(line, 'The final packaged runtime must pass the profile/tool registry smoke');
  smoke = JSON.parse(line.slice('INTRANET_SMOKE '.length));
} catch (error) {
  // Never publish raw ready URLs, which can carry authentication credentials.
  const detail = String(error.stderr ?? error.message).replace(/https?:\/\/[^\s]+/gu, '[redacted URL]');
  throw new Error(`Packaged Host smoke failed: ${detail}`);
} finally { rmSync(scratch, { recursive: true, force: true }); }
copyFileSync(join(target, 'intranet-overlay.json'), join(release, 'intranet-overlay.json'));
const windowLifecycle = await smokeNativeWindow(join(unpacked, 'Harness Desktop Intranet.exe'), artifacts);
writeFileSync(join(release, 'build-evidence.json'), JSON.stringify({
  upstream: pin, shell: 'byte-identical native main.js', signing: 'unsigned',
  nodeVersion,
  verifiedRuntimeFiles: inventory.files.length,
  automaticUpdates: false, mandatoryUpdatePolicy: false, productAnalytics: false, smoke,
  runtimeLayout: 'upstream ASAR with complete native/Office unpacking', nativeTray: 'upstream native tray and quit lifecycle',
  officeKit: office,
  runtimePayload: 'upstream pnpm, native modules, PTY, HTML and search checks passed',
  nativeCli: {
    launcherUnmodified: true, executableAliasIdentical: true,
    launcherSha256: createHash('sha256').update(readFileSync(join(unpacked, 'resources/runtime/cli/bin/dsh.cmd'))).digest('hex'),
    executableSha256: createHash('sha256').update(readFileSync(join(unpacked, nativeCliExecutable))).digest('hex'),
  },
  officeFinalLayout: officeValidationEnabled(process.env) ? 'upstream DOCX/XLSX/PPTX and standalone Office CLI acceptance passed' : 'skipped by requested default; resource integrity verified',
  windowLifecycle,
  manualWindowsAcceptance: 'pending user testing',
}, null, 2) + '\n');
const files = readdirSync(release).filter(name => /\.(exe|blockmap|json|zip)$/u.test(name)).sort();
writeFileSync(join(release, 'SHA256SUMS.txt'), files.map(name =>
  `${createHash('sha256').update(readFileSync(join(release, name))).digest('hex')}  ${name}\n`).join(''));
mkdirSync(join(artifacts, 'evidence'), { recursive: true });
verifyUpstream();
console.log(JSON.stringify({ installer, smoke, verified: true }));
