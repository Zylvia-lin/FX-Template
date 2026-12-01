import type { FileKind, ImportRow, Plan, Sequence, SourceFile } from './contracts';
import { validUploadPath, type UploadSelection } from './upload';

const paths = {
  basename(file:string,suffix='') {
    const name = file.slice(file.lastIndexOf('/')+1);
    return suffix && name.endsWith(suffix) ? name.slice(0,-suffix.length) : name;
  },
  dirname(file:string) {
    const index = file.lastIndexOf('/');
    return index<0 ? '.' : file.slice(0,index);
  },
  extname(file:string) {
    const name = this.basename(file);
    const index = name.lastIndexOf('.');
    return index>0 && name!=='..' ? name.slice(index) : '';
  },
};

export type ScannedFile = Omit<SourceFile,'archivePath'|'customDirectory'>&{rulePath:string;prefix:string};
export type ScanSource = {file:string;directory:boolean};

export function classify(relative: string): Pick<SourceFile, 'kind' | 'keep' | 'reason'> {
  const lower = relative.toLowerCase();
  const ext = paths.extname(lower);
  const parts = lower.split('/');
  if (/\.(hip|hiplc|hipnc)$/.test(lower)) return {kind: 'houdini', keep: true, reason: 'Houdini 工程'};
  if (ext === '.nk') return {kind: 'nuke', keep: true, reason: 'Nuke 工程'};
  if (/\.(abc|fbx|geo|bgeo|sc|vdb|usd|usda|usdc)$/.test(lower)) {
    if (geoDirectory(relative)||ext==='.geo'||ext==='.bgeo') return {kind:'cache',keep:false,reason:'geo 缓存 · 默认排除'};
    if (ext==='.sc') return {kind:'cache',keep:false,reason:'Houdini .sc 缓存 · 默认排除'};
    return {kind:'cache',keep:true,reason:'几何或缓存'};
  }
  if (/\.(hda|hdalc|hdanc|otl)$/.test(lower)) return {kind: 'hda', keep: true, reason: 'Houdini 资产库'};
  if (ext === '.mov') return {kind: 'movie', keep: true, reason: 'MOV 预览候选'};
  if (/\.(hdr|rat|tx|tex)$/.test(lower)) return {kind: 'texture', keep: true, reason: '贴图或 HDRI 候选'};
  const image = /\.(exr|png|jpg|jpeg|tiff?|tga|dpx|webp)$/.test(lower);
  if (image || /\.(dds|psd|bmp|gif)$/.test(lower)) {
    const imageFolder = parts.slice(0,-1).reverse().map(part=>destinations.get(part))
      .find(folder=>folder==='render'||folder==='tex'||folder==='hdr');
    if (imageFolder==='tex'||imageFolder==='hdr') return {kind: 'texture', keep: true, reason: '贴图或 HDRI 候选'};
    if (image) return {kind: 'image', keep: true, reason: '图像或渲染帧'};
  }
  if (lower.endsWith('~') || ['thumbs.db', 'desktop.ini', '.ds_store'].includes(parts.at(-1)!) ||
      ['.log', '.tmp', '.bak'].includes(ext)) return {kind: 'other', keep: false, reason: '临时文件或编辑器备份'};
  return {kind: 'other', keep: false, reason: '用途待确认'};
}

export const ignored = new Set(['.git', '.svn', 'node_modules']);
const backup = new Set(['backup', 'backups', 'autosave', 'autosaves']);
const isEntry = (kind: FileKind) => kind === 'houdini' || kind === 'nuke';

const destinations = new Map([
  ['abc','abc'], ['geo','abc'], ['cache','abc'], ['caches','abc'],
  ['tex','tex'], ['texture','tex'], ['textures','tex'], ['hdr','hdr'], ['hdri','hdr'],
  ['hda','hda'], ['otl','hda'], ['otls','hda'],
  ['render','render'], ['renders','render'], ['sequence','render'], ['sequences','render'], ['exr','render'],
]);
const wrappers = new Set(['houdini','nuke']);

function geoDirectory(relative: string) {
  const parts = relative.split('/');
  const index = parts.slice(0,-1).findIndex(part=>part.toLowerCase()==='geo');
  return index>=0 ? parts.slice(0,index+1).join('/') : undefined;
}

function archiveLocation(relative: string, kind: FileKind, inSequence: boolean) {
  const parts = relative.split('/');
  const directories = parts.slice(0,-1).map(part=>part.toLowerCase());
  let index = 0;
  while (wrappers.has(directories[index])) index++;
  const name = parts.at(-1)!;
  if (kind==='cache' && /\.sc$/i.test(name)) {
    const cacheRoot = directories.findIndex(part=>destinations.get(part)==='abc');
    return {archivePath:['geo',...parts.slice(cacheRoot>=0?cacheRoot+1:index)].join('/')};
  }
  const optional = directories.findIndex(part=>part==='add_file'||backup.has(part));
  if (optional>=0) return {archivePath:relative,customDirectory:parts.slice(0,optional+1).join('/')};
  if (isEntry(kind)||kind==='movie') return {archivePath:name};

  const category = kind==='cache' ? 'abc' : kind==='hda' ? 'hda'
    : kind==='texture' ? (/\.hdr$/i.test(name)||directories.some(part=>destinations.get(part)==='hdr') ? 'hdr' : 'tex')
    : kind==='image' && (inSequence||/\.exr$/i.test(name)||directories.some(part=>destinations.get(part)==='render')) ? 'render'
    : undefined;
  const anchor = category ? directories.findIndex(part=>destinations.get(part)===category) : -1;
  if (category) return {archivePath:[category,...parts.slice(anchor>=0?anchor+1:index)].join('/')};
  return {archivePath:relative,customDirectory:directories.length>index?parts.slice(0,index+1).join('/'):undefined};
}

function framePattern(filename: string) {
  const name = paths.basename(filename);
  const match = /^(.*?)(\d+)(\.(?:(?:geo|bgeo|vdb)\.sc|[^./]+))$/iu.exec(name);
  if (!match) return undefined;
  const [, prefix, digits, suffix] = match;
  if (digits.length>9 || /(?:^|[._-])(?:v|ver|version)$/i.test(prefix)) return undefined;
  return {pattern:filename.slice(0,-name.length)+`${prefix}%0${digits.length}d${suffix}`,frame:Number(digits)};
}

function sequenceGroups<T extends {path:string;kind:FileKind}>(files: T[], kind:FileKind='image') {
  const groups = new Map<string, {files:T[];frames:Set<number>}>();
  for (const file of files) {
    if (file.kind !== kind) continue;
    const frame = framePattern(file.path);
    if (!frame) continue;
    let group = groups.get(frame.pattern);
    if (!group) {
      group = {files:[],frames:new Set()};
      groups.set(frame.pattern,group);
    }
    group.files.push(file);
    group.frames.add(frame.frame);
  }
  return [...groups].flatMap(([path, {files,frames}]) => {
    if (frames.size < 2) return [];
    let first = Infinity;
    let last = -Infinity;
    for (const frame of frames) {
      first = Math.min(first, frame);
      last = Math.max(last, frame);
    }
    return [{files,frames,summary:{path,first,last,count:frames.size,missing:last-first+1-frames.size}}];
  });
}

function textureSequenceGroups<T extends {path:string;kind:FileKind}>(files:T[]) {
  const textures = new Map<string,number>();
  for (const file of files) {
    if (file.kind!=='texture') continue;
    const directory = paths.dirname(file.path);
    textures.set(directory,(textures.get(directory)??0)+1);
  }
  return sequenceGroups(files,'texture').filter(({summary,files:members,frames})=>{
    const directory = paths.dirname(summary.path);
    if (members.length!==textures.get(directory) || summary.count<5 || /(?:^|[._-])udim(?:[._-]|$)/iu.test(paths.basename(summary.path))) return false;
    // Four-digit texture numbers in the UDIM range are ambiguous without DCC metadata.
    if (summary.path.includes('%04d') && summary.first>=1001 && summary.last<=1999) return false;
    const numbers = [...frames].sort((a,b)=>a-b);
    let consecutive = 1;
    return numbers.some((frame,index)=>{
      consecutive = index>0 && frame===numbers[index-1]+1 ? consecutive+1 : 1;
      return consecutive>=5;
    });
  });
}

export function sequencesFor(files: Array<{path: string; kind: FileKind}>): Sequence[] {
  return [...sequenceGroups(files),...textureSequenceGroups(files)].map(group=>group.summary);
}

export function renderSequencePaths(files: Array<{path: string; kind: FileKind}>) {
  return new Set(sequenceGroups(files.filter(file=>file.path.startsWith('render/')))
    .flatMap(group=>group.files.map(file=>file.path)));
}

function importRows(files: SourceFile[]) {
  const rows = new Map<string,ImportRow>();
  for (const file of files) {
    const geo = file.kind==='cache' ? geoDirectory(file.path) : undefined;
    const numbered = (file.kind==='image'||file.kind==='cache') && framePattern(file.path);
    const sequenceTexture = file.kind==='texture' && framePattern(file.path);
    const directory = file.customDirectory ?? geo ?? (numbered || sequenceTexture ? paths.dirname(file.path) : undefined);
    if (directory) {
      const key = (file.customDirectory?'custom:':'directory:')+directory;
      const label = directory==='.' && sequenceTexture ? paths.basename(paths.dirname(file.sourcePath.replaceAll('\\','/')))+'/' : directory+'/';
      const nested = geo && !file.customDirectory
        ? file.path.split('/').length - geo.split('/').length
        : 1;
      const archiveLabel = file.customDirectory ? label : (file.archivePath.split('/').slice(0,-nested).join('/')||'.')+'/';
      const reason = file.customDirectory ? '自定义目录 · 原样归档'
        : geo ? 'geo 缓存 · 默认排除' : sequenceTexture ? '序列贴图' : '序列目录';
      let row = rows.get(key);
      if (!row) {
        row = {label,archiveLabel,bytes:0,paths:[],reason};
        rows.set(key,row);
      }
      if (row.archiveLabel!==archiveLabel) row.archiveLabel = label;
      row.paths.push(file.path);
      row.bytes += file.bytes;
    } else rows.set('file:'+file.path,{label:file.path,archiveLabel:file.archivePath,paths:[file.path],bytes:file.bytes,reason:file.reason});
  }
  return {rows:[...rows.values()].sort((a,b)=>a.label.localeCompare(b.label,'zh-CN',{numeric:true})),
    sequences:sequencesFor(files.filter(file=>!file.customDirectory))};
}

export function scanRecord(root:string,relative:string,sourcePath:string,prefix:string,bytes:number,modified:number):ScannedFile {
  const location = paths.basename(root.replaceAll('\\','/'));
  const categoryRoot = destinations.has(location.toLowerCase())||backup.has(location.toLowerCase())||location.toLowerCase()==='add_file';
  const rootParts = root.replaceAll('\\','/').split('/');
  const textureRoot = rootParts.findLastIndex(part=>destinations.get(part.toLowerCase())==='tex');
  const rulePath = (categoryRoot ? location+'/' : textureRoot>=0 ? rootParts.slice(textureRoot).join('/')+'/' : prefix)+relative;
  return {path:prefix+relative,sourcePath,prefix,rulePath,bytes,modified,...classify(rulePath)};
}

export function finishScan(id:string,scanned:ScannedFile[],sources:ScanSource[],roots:string[],singleRoot?:string):Plan {
  const selectedFiles = new Set(sources.filter(source=>!source.directory).map(source=>source.file));
  const frames = new Map(sequenceGroups(scanned).flatMap(({files,frames,summary:{first,last}})=>{
    const midpoint = (first+last)/2;
    let middle = first;
    for (const frame of frames) {
      if (frame===first || frame===last) continue;
      const distance = Math.abs(frame-midpoint);
      if (middle===first || distance<Math.abs(middle-midpoint) ||
        distance===Math.abs(middle-midpoint) && frame<middle) middle = frame;
    }
    return files.map(file=>{
      const frame = framePattern(file.path)!.frame;
      return [file.path,frame===first || frame===middle || frame===last ? 'sample' : 'other'] as const;
    });
  }));
  const files: SourceFile[] = scanned.map(({rulePath,prefix,...file})=>{
    const renderFrame = frames.get(file.path);
    const {archivePath,customDirectory} = archiveLocation(rulePath,file.kind,Boolean(renderFrame));
    const explicitlyChosen = selectedFiles.has(file.sourcePath)&&(file.keep||file.reason==='用途待确认');
    if (!customDirectory) return {...file,archivePath,renderFrame,keep:file.keep||explicitlyChosen};
    const displayDirectory = prefix+customDirectory.split('/').slice(prefix?1:0).join('/');
    return {...file,archivePath,renderFrame,customDirectory:displayDirectory.replace(/\/$/,''),keep:explicitlyChosen,reason:'自定义目录，可勾选原样归档'};
  });
  files.sort((a, b) => a.path.localeCompare(b.path, 'zh-CN', {numeric: true}));
  const movies = files.filter(file => file.kind === 'movie' && (file.keep || selectedFiles.has(file.sourcePath)));
  const stem = (file: string) => paths.basename(file, paths.extname(file)).replace(/(?:[_-](?:ck|v\d+))+$/i, '').toLowerCase();
  const entries = files.filter(file=>isEntry(file.kind)&&(file.keep||selectedFiles.has(file.sourcePath)));
  const draggedMovie = movies.find(file=>selectedFiles.has(file.sourcePath));
  const movieNames = new Set(movies.map(file=>stem(file.path)));
  const entry = entries.find(file=>selectedFiles.has(file.sourcePath)) ??
    (draggedMovie && entries.find(file=>stem(file.path)===stem(draggedMovie.path))) ??
    entries.find(file=>movieNames.has(stem(file.path))) ?? entries[0];
  const preview = draggedMovie ??
    movies.find(file => entry && stem(file.path) === stem(entry.path)) ?? movies[0];
  if (preview) preview.keep = true;
  for (const file of movies) {
    if (file === preview || selectedFiles.has(file.sourcePath)) continue;
    file.keep = false;
    file.reason = '其他 MOV，可作为参考一并归档';
  }
  const selectedSources = [...new Set(sources.map(source=>source.file))];
  const root = singleRoot??`${selectedSources.length} 个导入来源`;
  return {id,root,sources:selectedSources,scanRoots:roots,
    title:entry?paths.basename(entry.path,paths.extname(entry.path)):paths.basename((singleRoot||selectedSources[0]).replaceAll('\\','/')),
    preview:preview?.path,files,...importRows(files)};
}

export function planLocalFiles<T>(id:string,selection:UploadSelection<T>):Plan {
  if (!selection.files.length || !selection.sources.length) throw new Error('所选素材没有可录入的文件');
  if (selection.sources.length>100 || selection.files.length>200000) throw new Error('所选目录或文件数量超过单次录入上限');
  const folders = new Set(selection.files.filter(file=>file.path.includes('/')).map(file=>file.path.split('/')[0]));
  const sources = selection.sources.map(file=>({file,directory:folders.has(file)}));
  const parents = new Set(sources.map(source=>source.directory?source.file:'.'));
  const singleRoot = parents.size===1 ? [...parents][0] : undefined;
  const seen = new Set<string>();
  const scanned = selection.files.map(file=>{
    const key = file.path.toLowerCase();
    if (!validUploadPath(file.path)) throw new Error('文件路径无法在服务端保存：'+file.path);
    if (seen.has(key)) throw new Error('所选素材包含同名文件：'+file.path);
    seen.add(key);
    const slash = file.path.indexOf('/');
    const root = slash<0 ? '.' : file.path.slice(0,slash);
    const relative = slash<0 ? file.path : file.path.slice(slash+1);
    const prefix = singleRoot!==undefined || root==='.' ? '' : root+'/';
    return scanRecord(root,relative,file.path,prefix,file.size,file.modified??0);
  });
  const plan = finishScan(id,scanned,sources,[...folders],singleRoot==='.' ? '' : singleRoot);
  if (!plan.root) plan.root = sources.length===1 ? sources[0].file : sources.length+' 个导入来源';
  return plan;
}
