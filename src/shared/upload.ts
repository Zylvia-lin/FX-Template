import { managedImportFile, type Plan, type PublishInput, type SourceFile } from './contracts';

export interface UploadFile<T> {
  path:string;
  size:number;
  modified?:number;
  content:T;
}

export interface UploadSelection<T> {
  sources:string[];
  files:UploadFile<T>[];
  previousPlanId?:string;
}

export type UploadEntry = Pick<SourceFile,'path'|'sourcePath'|'archivePath'|'archiveZip'|'bytes'|'modified'|'kind'>;
export interface UploadManifest { input:PublishInput; files:UploadEntry[]; }
export interface PendingUpload {
  id:string; title:string; total:number; received:number; touched:number;
}
export interface UploadStatus {
  manifest:UploadManifest;
  files:Record<string,{received:number;complete:boolean}>;
}

export function uploadManifest(plan:Plan,input:PublishInput):UploadManifest {
  const selected = new Set(input.paths);
  const files = plan.files.filter(file=>(input.selection&&managedImportFile(file,input.selection))??selected.has(file.path))
    .map(({path,sourcePath,archivePath,bytes,modified,kind})=>({path,sourcePath,archivePath,bytes,modified,kind}));
  if (!files.some(file=>file.kind==='houdini'||file.kind==='nuke')) throw new Error('请选择至少一个 Houdini 或 Nuke 工程');
  if (!files.some(file=>file.path===input.preview&&file.kind==='movie')) throw new Error('请选择要归档的主预览 MOV');
  return {input:{...input,archives:[],paths:files.map(file=>file.path)},files};
}

export function validUploadPath(value:unknown):value is string {
  return typeof value==='string' && value.length<=800 && value.split('/').every(part=>
    part.length>0 && part.length<=255 && !/[<>:"\\|?*\x00-\x1f]/.test(part) &&
    !/[ .]$/.test(part) && !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part));
}
