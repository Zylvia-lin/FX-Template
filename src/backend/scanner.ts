import { randomUUID } from 'node:crypto';
import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { Plan } from '../shared/contracts';
import { finishScan, ignored, scanRecord, type ScannedFile } from '../shared/import-plan';
export { classify, renderSequencePaths, sequencesFor } from '../shared/import-plan';

export const nativePath = (root: string, relative: string) => {
  if (!relative || relative.split('/').some(part =>
    !part || part === '.' || part === '..' || /[\\:\x00-\x1f<>?"|*]|[. ]$/.test(part) ||
    /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))) {
    throw new Error('发现不兼容的项目相对路径');
  }
  return path.join(root, ...relative.split('/'));
};

export async function scanSources(inputs: string[], restrictedRoot: string, previousRoots: string[] = [], allowedRoot?:string): Promise<Plan> {
  if (!inputs.length || inputs.length>100 || inputs.some(input=>!path.isAbsolute(input))) throw new Error('请选择要导入的目录或文件，最多 100 个来源');
  const sources = await Promise.all(inputs.map(async input => {
    const stat = await lstat(input);
    if (!stat.isDirectory()&&!stat.isFile()) throw new Error('请直接选择原目录或原文件');
    return {file: await realpath(input), directory: stat.isDirectory()};
  }));
  const within = (p: string) => !p || (!path.isAbsolute(p) && p !== '..' && !p.startsWith(`..${path.sep}`));
  const parents = new Set(sources.map(source=>source.directory?source.file:path.dirname(source.file)));
  const singleRoot = parents.size===1 ? [...parents][0] : undefined;
  const recursive = [...new Set([...previousRoots,...(singleRoot ? [singleRoot] : sources.filter(source=>source.directory).map(source=>source.file))])];
  const roots = recursive.filter(directory=>!recursive.some(other=>directory!==other&&within(path.relative(other,directory))));
  if (allowedRoot) {
    const canonicalRoots = await Promise.all(roots.map(directory=>realpath(directory)));
    if ([...sources.map(source=>source.file),...canonicalRoots].some(directory=>!within(path.relative(allowedRoot,directory)))) {
      throw new Error('素材路径不在已上传的暂存区');
    }
  }
  if (sources.some(source=>within(path.relative(restrictedRoot,source.file))) ||
      roots.some(root=>root===path.parse(root).root||within(path.relative(root,restrictedRoot)))) {
    throw new Error('请选择独立的项目目录，扫描范围不能包含归档库');
  }

  const scanned:ScannedFile[] = [];
  const seen = new Set<string>();
  const usedLabels = new Set<string>();
  const labels = new Map<string,string>();
  function rootLabel(root:string) {
    const existing = labels.get(root);
    if (existing) return existing;
    const base = path.basename(root)||'根目录';
    let label = base;
    for (let suffix=2;usedLabels.has(label.toLowerCase());suffix++) label = `${base}-${suffix}`;
    labels.set(root,label);
    usedLabels.add(label.toLowerCase());
    return label;
  }
  async function scanFile(root:string,relative:string) {
    const sourcePath = nativePath(root,relative);
    if (seen.has(sourcePath)) return;
    const stat = await lstat(sourcePath);
    if (!stat.isFile()) return;
    seen.add(sourcePath);
    const prefix = singleRoot?'':rootLabel(root)+'/';
    scanned.push(scanRecord(root,relative,sourcePath,prefix,stat.size,stat.mtimeMs));
  }
  async function visit(root:string,directory:string,prefix:string):Promise<void> {
    for (const entry of await readdir(directory, {withFileTypes: true})) {
      if (entry.isSymbolicLink()) continue;
      const relative = prefix + entry.name;
      if (entry.isDirectory()) {
        if (!ignored.has(entry.name.toLowerCase())) await visit(root,nativePath(root,relative),relative+'/');
      } else if (entry.isFile()) await scanFile(root,relative);
    }
  }
  for (const root of roots) await visit(root,root,'');
  for (const source of sources) {
    if (!source.directory&&!seen.has(source.file)) await scanFile(path.dirname(source.file),path.basename(source.file));
  }
  return finishScan(randomUUID(),scanned,sources,roots,singleRoot);
}
