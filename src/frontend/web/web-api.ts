import type { CatalogFilters, FrontendApi, Plan, PublishInput, Template } from '../../shared/contracts';
import { uploadManifest, type PendingUpload, type UploadStatus } from '../../shared/upload';
import { ignored, planLocalFiles } from '../../shared/import-plan';
import type { BrowserFile } from './upload';

export const desktop = window.vfx;
export const web = !desktop;
export const sessionExpired = 'vfx-session-expired';

async function request<T>(route:string, method='GET', body?:unknown):Promise<T> {
  let result:{ok:boolean;status:number;body:unknown};
  if (desktop) result = await desktop.request(route,method,body) as typeof result;
  else {
    const response = await fetch('/api'+route,{
      method,
      ...(body===undefined ? {} : {headers:{'content-type':'application/json'},body:JSON.stringify(body)}),
    });
    result = {ok:response.ok,status:response.status,body:await response.json()};
  }
  if (!result.ok) {
    if (result.status===401 && route!=='/session') window.dispatchEvent(new Event(sessionExpired));
    const error = result.body as {message?:string} | undefined;
    throw new Error(error?.message??'请求失败（'+result.status+'）');
  }
  return result.body as T;
}

const template = (id:string) => '/templates/'+encodeURIComponent(id);
let filters:CatalogFilters = {mode:'any',tags:[]};

export interface BrowserDraft {plan:Plan; files:Map<string,File>;}
export interface TransferProgress {received:number;total:number;}

export function inspectBrowserFiles(selection:BrowserFile[],previous?:BrowserDraft):BrowserDraft {
  const files=new Map(previous?.files);
  for (const {path,file} of selection) {
    if (path.split('/').slice(0,-1).some(part=>ignored.has(part.toLowerCase()))) continue;
    const old=files.get(path);
    if (old&&(old.size!==file.size||old.lastModified!==file.lastModified)) throw new Error('所选素材包含同名文件：'+path);
    files.set(path,file);
  }
  const id=Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,'0')).join('')
    .replace(/^(........)(....)(....)(....)(............)$/,'$1-$2-$3-$4-$5');
  const plan=planLocalFiles(id,{
    sources:[...new Set([...files.keys()].map(path=>path.split('/')[0]))],
    files:[...files].map(([path,file])=>({path,size:file.size,modified:file.lastModified,content:file})),
  });
  return {plan,files};
}

export const pendingBrowserUploads=()=>request<PendingUpload[]>('/uploads');

async function transfer(id:string,status:UploadStatus,files:Map<string,File>,progress:(data:TransferProgress)=>void) {
  const total=status.manifest.files.reduce((sum,file)=>sum+file.bytes,0);
  let received=Object.values(status.files).reduce((sum,file)=>sum+file.received,0);
  progress({received,total});
  let missing=0;
  const chunkSize=16*1024*1024;
  for (const entry of status.manifest.files) {
    const current=status.files[entry.sourcePath];
    if (current.complete) continue;
    const file=files.get(entry.sourcePath);
    if (!file||file.size!==entry.bytes||file.lastModified!==entry.modified) {missing++;continue;}
    let offset=current.received;
    do {
      const part=file.slice(offset,offset+chunkSize);
      const query=new URLSearchParams({path:entry.sourcePath,bytes:String(part.size),offset:String(offset)});
      const response=await fetch('/api/uploads/'+id+'/file?'+query,{
        method:'PUT',headers:{'content-type':'application/octet-stream'},body:part,
      });
      if (response.status===401) window.dispatchEvent(new Event(sessionExpired));
      if (!response.ok) throw new Error((await response.json().catch(()=>undefined))?.message??'素材上传失败，可重新选择原素材继续上传');
      offset+=part.size;
      received+=part.size;
      progress({received,total});
    } while (offset<file.size);
  }
  if (missing) throw new Error('还有 '+missing+' 个未完成的文件，请重新选择对应的原目录或文件');
  return request<Template>('/publish','POST',{id});
}

export async function publishBrowserDraft(draft:BrowserDraft,input:PublishInput,progress:(data:TransferProgress)=>void) {
  const manifest=uploadManifest(draft.plan,input);
  await request('/uploads','POST',manifest);
  return transfer(input.id,await request<UploadStatus>('/uploads/'+input.id),draft.files,progress);
}

export async function resumeBrowserUpload(id:string,selection:BrowserFile[],progress:(data:TransferProgress)=>void) {
  const status=await request<UploadStatus>('/uploads/'+id);
  const files=new Map(selection.map(({path,file})=>[path,file]));
  const missing=status.manifest.files.filter(entry=>!status.files[entry.sourcePath].complete);
  const byName=new Map<string,typeof missing>();
  for (const entry of missing) {
    const name=entry.sourcePath.split('/').at(-1)!;
    const candidates=byName.get(name)??[];
    candidates.push(entry);
    byName.set(name,candidates);
  }
  for (const {path,file} of selection) {
    if (path.includes('/')) continue;
    const matches=(byName.get(file.name)??[]).filter(entry=>entry.bytes===file.size&&entry.modified===file.lastModified);
    if (matches.length===1) files.set(matches[0].sourcePath,file);
  }
  return transfer(id,status,files,progress);
}

export const api:FrontendApi = {
  status:()=>request('/status'),
  session:()=>request('/session'),
  login:(username,password)=>request('/session','POST',{username,password}),
  changePassword:(password,currentPassword)=>request('/session/password','PUT',{password,currentPassword}),
  logout:()=>request('/session','DELETE'),
  users:()=>request('/users'),
  writeUser:(user,create)=>request('/users',create?'POST':'PUT',user),
  deleteUser:username=>request('/users/'+encodeURIComponent(username),'DELETE'),
  async loadCatalogFilters() { return desktop ? desktop.loadCatalogFilters() : filters; },
  async saveCatalogFilters(next) { if (desktop) await desktop.saveCatalogFilters(next); else filters = next; },
  list:input=>request('/library','POST',input),
  detail:id=>request(template(id)),
  updateTitle:(id,title)=>request(template(id)+'/title','PUT',{title}),
  updateTags:(id,tags)=>request(template(id)+'/tags','PUT',{tags}),
  updateDescription:(id,description)=>request(template(id)+'/description','PUT',{description}),
  trash:id=>request(template(id),'DELETE'),
  restore:id=>request(template(id)+'/restore','POST'),
  discardPlan:id=>request('/uploads/'+encodeURIComponent(id),'DELETE'),
  backup:()=>request('/backup','POST'),
  progress:id=>request('/progress/'+encodeURIComponent(id)),
  async export(id,mode,title) {
    if (desktop) return desktop.export(id,mode,title);
    const link = document.createElement('a');
    link.href = '/api'+template(id)+'/package?mode='+mode;
    link.download = '';
    link.click();
  },
};
