import type { TemplateDetail } from './contracts';

export const DEFAULT_LIBRARY_SHARE_ROOT = '\\\\zx-nas\\FX_DATA\\Library';

const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const houdiniExtension = /\.(hip|hiplc|hipnc)$/i;

export function isHoudiniProjectFile(relativePath: string) {
  return houdiniExtension.test(relativePath);
}

export function templateHoudiniFiles(manifest: TemplateDetail['manifest']) {
  return manifest
    .filter(file => !file.entries?.length && (file.kind === 'houdini' || isHoudiniProjectFile(file.path)))
    .map(file => file.path);
}

export function normalizeShareRoot(shareRoot = DEFAULT_LIBRARY_SHARE_ROOT) {
  const trimmed = shareRoot.trim().replace(/\//g, '\\').replace(/\\+$/, '');
  if (!trimmed) throw new Error('共享目录配置无效');
  return trimmed;
}

export function templateShareDirectory(id: string, version: string, shareRoot = DEFAULT_LIBRARY_SHARE_ROOT) {
  if (!uuidPattern.test(id) || !uuidPattern.test(version)) {
    throw new Error('模板编号或版本无效');
  }
  return `${normalizeShareRoot(shareRoot)}\\templates\\${id}\\${version}\\project`;
}

export function templateShareFilePath(id: string, version: string, relativePath: string, shareRoot = DEFAULT_LIBRARY_SHARE_ROOT) {
  const parts = relativePath.split('/');
  if (!relativePath || parts.some(part =>
    !part || part === '.' || part === '..' || /[\\:\x00-\x1f<>?"|*]|[. ]$/.test(part) ||
    /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))) {
    throw new Error('无效的模板工程相对路径');
  }
  return `${templateShareDirectory(id, version, shareRoot)}\\${parts.join('\\')}`;
}

export function compareHoudiniVersions(a: string, b: string) {
  const partsA = a.split('.').map(part => Number.parseInt(part, 10));
  const partsB = b.split('.').map(part => Number.parseInt(part, 10));
  const length = Math.max(partsA.length, partsB.length);
  for (let index = 0; index < length; index++) {
    const left = Number.isFinite(partsA[index]) ? partsA[index] : -1;
    const right = Number.isFinite(partsB[index]) ? partsB[index] : -1;
    if (left !== right) return right - left;
  }
  return b.localeCompare(a);
}
