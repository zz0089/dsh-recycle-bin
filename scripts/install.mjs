#!/usr/bin/env node
/**
 * Install this folder into the desktop and/or community (DSH NEXT) profile.
 *
 *   node scripts/install.mjs                 # both editions that are installed
 *   node scripts/install.mjs --only desktop  # official desktop only
 *   node scripts/install.mjs --only next     # DSH NEXT community only
 *   node scripts/install.mjs --dry-run       # show the plan, change nothing
 *
 * The installer keeps a package.json backup and never edits cordis.patch.yml
 * or any user configuration inside the profile.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const name = 'dsh-recycle-bin';
const argv = process.argv.slice(2);
const dryRun = argv.includes('--dry-run');
const onlyAt = argv.indexOf('--only');
const only = onlyAt >= 0 ? String(argv[onlyAt + 1] ?? '').toLowerCase() : '';
if (onlyAt >= 0 && !['desktop', 'official', 'next', 'community'].includes(only)) {
  console.error('用法：node scripts/install.mjs [--only desktop|next] [--dry-run]');
  process.exit(2);
}

const targets = [
  { key: 'desktop', label: '桌面版', home: path.join(os.homedir(), '.dsh') },
  { key: 'next', label: '社区版 DSH NEXT', home: path.join(os.homedir(), '.dsh-next') },
];
const wantDesktop = !only || only === 'desktop' || only === 'official';
const wantNext = !only || only === 'next' || only === 'community';

async function exists(target) {
  try { await fs.access(target); return true; } catch { return false; }
}

async function copyPlugin(destination) {
  const staging = `${destination}.installing-${process.pid}`;
  await fs.rm(staging, { recursive: true, force: true });
  await fs.mkdir(staging, { recursive: true });
  for (const item of ['lib', 'scripts', 'package.json', 'cordis.patch.yml', 'README.md', 'CHANGELOG.md', 'LICENSE']) {
    const source = path.join(pluginDir, item);
    if (await exists(source)) await fs.cp(source, path.join(staging, item), { recursive: true });
  }
  let hadBackup = false;
  if (await exists(destination)) {
    const backup = `${destination}.backup`;
    await fs.rm(backup, { recursive: true, force: true });
    await fs.rename(destination, backup);
    hadBackup = true;
  }
  await fs.rename(staging, destination);
  return hadBackup;
}

async function installTarget(target) {
  const profileDir = path.join(target.home, 'profiles', 'desktop');
  const manifestPath = path.join(profileDir, 'package.json');
  if (!await exists(manifestPath)) {
    console.log(`- ${target.label}: 未安装（找不到 ${manifestPath}），跳过`);
    return false;
  }
  const originalText = await fs.readFile(manifestPath, 'utf8');
  let manifest;
  try { manifest = JSON.parse(originalText); }
  catch (error) {
    throw new Error(`${manifestPath} 不是有效 JSON：${error.message}`);
  }
  if (manifest.name !== 'dsh-profile-desktop' || !manifest.dsh?.profile) {
    throw new Error(`${manifestPath} 不是预期的 DSH desktop profile 清单，未做修改`);
  }
  manifest.dependencies = manifest.dependencies ?? {};
  manifest.dsh.profile.bundles = Array.isArray(manifest.dsh.profile.bundles) ? manifest.dsh.profile.bundles : [];
  const sourceRef = `file:${pluginDir.replace(/\\/g, '/')}`;
  const changed = manifest.dependencies[name] !== sourceRef || !manifest.dsh.profile.bundles.includes(name);
  const backupPath = path.join(profileDir, 'package.json.dsh-recycle-bin.bak');
  const nodeModules = path.join(profileDir, 'node_modules');
  const destination = path.join(nodeModules, name);

  console.log(`\n[${target.label}] ${target.home}`);
  console.log(`  profile: ${profileDir}`);
  console.log(`  plugin : ${destination}`);
  if (dryRun) {
    console.log(`  将复制插件、把依赖写为 ${sourceRef}，并${manifest.dsh.profile.bundles.includes(name) ? '保持' : '追加'} bundles 条目 "${name}"。`);
    return true;
  }

  await fs.mkdir(nodeModules, { recursive: true });
  manifest.dependencies[name] = sourceRef;
  if (!manifest.dsh.profile.bundles.includes(name)) manifest.dsh.profile.bundles.push(name);
  if (changed && await exists(manifestPath)) await fs.writeFile(backupPath, originalText, 'utf8');
  const replaced = await copyPlugin(destination);
  if (changed) await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log(`  已安装 ${name}@${JSON.parse(await fs.readFile(path.join(pluginDir, 'package.json'), 'utf8')).version}` +
    `${changed ? '；原 package.json 已备份为 package.json.dsh-recycle-bin.bak' : ''}` +
    `${replaced ? '；旧插件目录已备份为 dsh-recycle-bin.backup' : ''}`);
  return true;
}

let installed = 0;
for (const target of targets) {
  if ((target.key === 'desktop' && !wantDesktop) || (target.key === 'next' && !wantNext)) continue;
  try {
    if (await installTarget(target)) installed += 1;
  } catch (error) {
    console.error(`安装到 ${target.label} 失败：${error.message}`);
    process.exitCode = 1;
  }
}
if (!installed && !dryRun) console.log('\n没有找到可安装的 DSH profile。');
else if (!dryRun) console.log('\n安装完成。请完全退出并重新打开对应的 DSH，然后到「设置 → 回收站」查看。');
