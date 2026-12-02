import { execFile, spawn } from 'node:child_process';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { HoudiniInstallation } from '../../shared/contracts';
import {
  compareHoudiniVersions,
  DEFAULT_LIBRARY_SHARE_ROOT,
  isHoudiniProjectFile,
  templateShareDirectory,
  templateShareFilePath,
} from '../../shared/template-open';

const execFileAsync = promisify(execFile);
const executableCandidates = ['houdini.exe', 'houdinifx.exe', 'houdinicore.exe'] as const;

async function isFile(filePath: string) {
  return stat(filePath).then(info => info.isFile(), () => false);
}

async function resolveHoudiniInstallation(installDir: string): Promise<HoudiniInstallation | undefined> {
  const normalized = path.normalize(installDir);
  for (const name of executableCandidates) {
    const executable = path.join(normalized, 'bin', name);
    if (await isFile(executable)) {
      const folderName = path.basename(normalized);
      const match = /^houdini\s+([0-9]+(?:\.[0-9]+)+.*)$/i.exec(folderName);
      const version = match ? match[1].trim() : folderName;
      const label = match ? `Houdini ${version}` : folderName;
      return { version, label, executable };
    }
  }
  return undefined;
}

export async function scanHoudiniDirectories(parentDirs: string[], extraInstallDirs: string[] = []): Promise<HoudiniInstallation[]> {
  const candidates = new Set<string>();
  const addCandidate = (dir: string) => {
    const trimmed = dir.trim();
    if (!trimmed) return;
    candidates.add(path.normalize(trimmed));
  };

  for (const dir of extraInstallDirs) addCandidate(dir);

  await Promise.all(parentDirs.map(async parent => {
    const entries = await readdir(parent, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (/^houdini\s+\d/i.test(entry.name)) {
        addCandidate(path.join(parent, entry.name));
      }
    }
  }));

  const seen = new Set<string>();
  const found: HoudiniInstallation[] = [];
  for (const dir of candidates) {
    const key = dir.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const installation = await resolveHoudiniInstallation(dir);
    if (installation) found.push(installation);
  }

  found.sort((a, b) => compareHoudiniVersions(a.version, b.version));
  return found;
}

async function queryRegistryInstallPaths(): Promise<string[]> {
  if (process.platform !== 'win32') return [];
  const roots = [
    'HKLM\\SOFTWARE\\Side Effects Software',
    'HKCU\\SOFTWARE\\Side Effects Software',
  ];
  const paths: string[] = [];
  await Promise.all(roots.map(async key => {
    const stdout = await execFileAsync('reg', ['query', key, '/s', '/v', 'InstallPath'], {
      windowsHide: true,
      timeout: 3000,
    }).then(result => result.stdout, () => '');
    for (const line of stdout.split(/\r?\n/)) {
      const match = /^\s*InstallPath\s+REG_(?:SZ|EXPAND_SZ)\s+(.+)$/i.exec(line);
      if (match?.[1]) paths.push(match[1].trim());
    }
  }));
  return paths;
}

function defaultParentDirectories() {
  const dirs = new Set<string>();
  for (const root of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) {
    if (root) dirs.add(path.join(root, 'Side Effects Software'));
  }
  for (const drive of ['C:', 'D:', 'E:']) {
    dirs.add(path.join(`${drive}\\`, 'Program Files', 'Side Effects Software'));
    dirs.add(path.join(`${drive}\\`, 'Side Effects Software'));
  }
  return [...dirs];
}

export async function detectHoudiniInstallations(): Promise<HoudiniInstallation[]> {
  const registryPaths = await queryRegistryInstallPaths();
  const extra = [...registryPaths, ...(process.env.HFS ? [process.env.HFS] : [])];
  return scanHoudiniDirectories(defaultParentDirectories(), extra);
}

export async function openTemplateInHoudini(options: {
  id: string;
  version: string;
  relativePath: string;
  executable: string;
  shareRoot?: string;
}): Promise<string> {
  if (!isHoudiniProjectFile(options.relativePath)) {
    throw new Error('仅支持使用 Houdini 打开 .hip / .hiplc / .hipnc 工程文件');
  }
  const shareRoot = options.shareRoot || DEFAULT_LIBRARY_SHARE_ROOT;
  const projectDir = templateShareDirectory(options.id, options.version, shareRoot);
  const filePath = templateShareFilePath(options.id, options.version, options.relativePath, shareRoot);

  const installations = await detectHoudiniInstallations();
  const requested = path.normalize(options.executable).toLowerCase();
  const matched = installations.find(item => path.normalize(item.executable).toLowerCase() === requested);
  if (!matched) {
    throw new Error('所选 Houdini 版本不可用，请刷新本机版本列表后重试');
  }

  const info = await stat(filePath).catch(() => undefined);
  if (!info?.isFile()) {
    throw new Error(`无法访问共享工程文件，请检查网络或只读共享路径：${filePath}`);
  }

  const child = spawn(matched.executable, [filePath], {
    cwd: projectDir,
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
  return filePath;
}

export async function verifyTemplateShareDirectory(options: {
  id: string;
  version: string;
  shareRoot?: string;
}): Promise<string> {
  const shareRoot = options.shareRoot || DEFAULT_LIBRARY_SHARE_ROOT;
  const projectDir = templateShareDirectory(options.id, options.version, shareRoot);
  const info = await stat(projectDir).catch(() => undefined);
  if (!info?.isDirectory()) {
    throw new Error(`无法访问共享目录，请检查网络或只读共享路径：${projectDir}`);
  }
  return projectDir;
}
