const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const sharp = require('sharp');
const { UUID } = require('builder-util-runtime');
const { AppInfo } = require('app-builder-lib/out/appInfo');
const { getWindowsInstallationDirName } = require('app-builder-lib/out/targets/targetUtil');
const { validateConfiguration } = require('app-builder-lib/out/util/config/config');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const cfg = yaml.load(read('electron-builder.yml'));
const metadata = JSON.parse(read('package.json'));
const legacy = 'Codex Feishu Bridge';

test('H73-01 FeiBridge branding keeps the installed Windows identity and NSIS upgrade path', async () => {
  await validateConfiguration(cfg, { isEnabled: false });
  const info = new AppInfo({ config: cfg, metadata }, null, cfg.win);
  assert.equal(info.productName, '飞桥 FeiBridge');
  assert.equal(info.id, 'io.github.codex-feishu-bridge.desktop');
  assert.equal(metadata.name, 'codex-feishu-bridge-desktop');
  assert.equal(info.productFilename, legacy);
  assert.equal(getWindowsInstallationDirName(info, true), legacy);
  assert.equal(cfg.nsis.shortcutName, '飞桥');
  assert.equal(cfg.nsis.deleteAppDataOnUninstall, false);
  const guid = cfg.nsis.guid || UUID.v5(info.id, UUID.parse('50e065bc-3134-11e6-9bab-38c9862bdaf3'));
  assert.equal(guid, 'b45c75ab-9460-5829-bd9d-6c299cca9287');
  const verifier = read('scripts/verify-installed-upgrade.ps1');
  assert.ok(verifier.includes('Uninstall\\' + guid));
  assert.match(verifier, /DisplayIcon.+installedFullPath/);
  const launcher = read('scripts/launch-installed-client.ps1');
  assert.match(launcher, /0x98DE.+0x6865/);
  assert.match(launcher, /Codex Feishu Bridge\.lnk/);
  assert.equal(cfg.win.artifactName, 'Codex-Feishu-Bridge-Setup-$' + '{version}.$' + '{ext}');
  assert.match(read('src/main/index.cjs'), /CodexFeishuBridgeDesktop"/);
});

test('H73-01 FeiBridge is recognizable in the window, tray, sidebar and launchers across platforms', () => {
  const renderer = read('src/renderer/index.html');
  assert.match(renderer, /<title>飞桥 FeiBridge · 本地智能体控制台<\/title>/);
  assert.match(renderer, /<img class="brand-mark" src="\.\/icon\.png"/);
  assert.match(renderer, /class="brand-title">飞桥 FeiBridge</);
  const main = read('src/main/index.cjs');
  assert.match(main, /desktopName = "飞桥 FeiBridge"/);
  assert.match(main, /tray\.setToolTip\(desktopName\)/);
  assert.match(main, /打开飞桥/);
  assert.match(main, /icon: desktopIcon/);
  assert.equal(cfg.mac.executableName, legacy);
  assert.equal(cfg.linux.desktop.entry.Name, cfg.productName);
  assert.equal(cfg.linux.executableName, 'codex-feishu-bridge');
  assert.equal(metadata.desktopName, 'codex-feishu-bridge.desktop');
  assert.ok(metadata.scripts['dist:linux'].includes('-c.productName="Codex Feishu Bridge"'));
});

test('H73-01 launcher, tray and window marks match the single-wing source and all seven ICO sizes ship', async () => {
  const svg = path.join(root, 'resources/icon.svg');
  assert.match(read('resources/icon.svg'), /<title>飞桥 FeiBridge<\/title>/);
  for (const [file, size] of [['resources/icon.png',512],['src/renderer/icon.png',64]]) {
    const decoded = await sharp(path.join(root, file)).ensureAlpha().raw().toBuffer({resolveWithObject:true});
    assert.equal(decoded.info.width, size);
    assert.equal(decoded.info.height, size);
    assert.equal(decoded.data[3], 0);
    const expected = await sharp(svg).resize(size,size).ensureAlpha().raw().toBuffer();
    assert.deepEqual(decoded.data, expected);
  }
  const ico = fs.readFileSync(path.join(root, 'resources/icon.ico'));
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), 7);
  for (const [i, side] of [16,24,32,48,64,128,256].entries()) {
    const offset = 6 + i*16;
    assert.equal(ico[offset] || 256, side);
    assert.equal(ico[offset+1] || 256, side);
    const bytes = ico.readUInt32LE(offset+8);
    assert.ok(bytes > 0 && ico.readUInt32LE(offset+12) + bytes <= ico.length);
  }
});
