import { createWriteStream } from 'node:fs';
import { lstat, mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Plan } from '../shared/contracts';
import { validUploadPath, type UploadEntry, type UploadManifest, type UploadStatus } from '../shared/upload';

const lifetime = 6*60*60*1000;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const uploadFolder = /^upload-[a-f0-9-]{36}$/;
const kinds = new Set(['houdini','nuke','cache','image','texture','hda','movie','other']);

export class UploadError extends Error {
  constructor(message:string,readonly statusCode=400) { super(message); }
}

interface ReceivedFile {
  entry:UploadEntry;
  received:number;
  complete:boolean;
  writing:boolean;
}

interface Batch {
  owner:string;
  directory:string;
  manifest:UploadManifest;
  touched:number;
  active:number;
  publishing:boolean;
  files:Map<string,ReceivedFile>;
}

export class Uploads {
  private batches = new Map<string,Batch>();
  constructor(private root:string) {}

  async begin(owner:string,manifest:UploadManifest) {
    const {input,files} = manifest??{};
    if (!input || typeof input.id!=='string' || !uuid.test(input.id)
      || typeof input.title!=='string' || !input.title.trim() || input.title.length>100
      || !Array.isArray(input.tags) || input.tags.length>100 || !input.tags.every(tag=>typeof tag==='string' && tag.length>0 && tag.length<=100)
      || !input.selection || !['sample','all'].includes(input.selection.sequence) || typeof input.selection.abc!=='boolean'
      || !Array.isArray(files) || !files.length || files.length>200000
      || !Array.isArray(input.paths) || input.paths.length!==files.length) {
      throw new UploadError('录入清单无效');
    }
    const paths = new Set(input.paths);
    const destinations = new Set<string>();
    const sources = new Set<string>();
    for (const file of files) {
      if (!file || !validUploadPath(file.path)||!validUploadPath(file.sourcePath)||!validUploadPath(file.archivePath)
        || !paths.delete(file.path) || !kinds.has(file.kind) || !Number.isSafeInteger(file.bytes) || file.bytes<0
        || !Number.isFinite(file.modified) || file.modified<0
        || !input.selection.abc && /\.abc$/i.test(file.path)
) {
        throw new UploadError('录入清单包含无效文件');
      }
      const key = file.sourcePath.toLowerCase();
      const destination = file.archivePath.toLowerCase();
      if (sources.has(key)||destinations.has(destination)) throw new UploadError('录入清单存在重复的文件路径');
      sources.add(key);
      destinations.add(destination);
    }
    if ((input.archives!==undefined && !Array.isArray(input.archives))
      || !files.some(file=>file.kind==='houdini'||file.kind==='nuke')
      || !files.some(file=>file.path===input.preview&&file.kind==='movie')) throw new UploadError('请选择工程和主预览 MOV');
    input.archives=[];
    for(const entry of files) delete entry.archiveZip;
    const id=input.id;
    if (this.batches.has(id)) throw new UploadError('此录入已建立上传任务，请继续上传',409);
    if ([...this.batches.values()].filter(batch=>batch.owner===owner).length>=8) throw new UploadError('暂存项目过多，请先完成或取消现有上传',409);
    const directory=path.join(this.root,'upload-'+id);
    const batch:Batch={owner,directory,manifest,touched:Date.now(),active:1,publishing:false,
      files:new Map(files.map(entry=>[entry.sourcePath,{entry,received:0,complete:false,writing:false}]))};
    this.batches.set(id,batch);
    try { await mkdir(directory,{recursive:true}); }
    catch (error) { this.batches.delete(id); throw error; }
    finally { batch.active--; }
    return {id};
  }

  private get(owner:string,id:string) {
    const batch = this.batches.get(id);
    if (!batch || batch.owner!==owner) throw new UploadError('上传暂存已失效，请重新选择素材',404);
    batch.touched=Date.now();
    return batch;
  }

  pending(owner:string) {
    return [...this.batches.values()].filter(batch=>batch.owner===owner&&!batch.publishing).map(batch=>({
      id:batch.manifest.input.id,title:batch.manifest.input.title,touched:batch.touched,
      total:batch.manifest.files.reduce((sum,file)=>sum+file.bytes,0),
      received:[...batch.files.values()].reduce((sum,file)=>sum+file.received,0),
    }));
  }

  status(owner:string,id:string):UploadStatus {
    const {manifest,files}=this.get(owner,id);
    return {manifest,files:Object.fromEntries([...files].map(([name,{received,complete}])=>[name,{received,complete}]))};
  }

  async write(owner:string,id:string,name:string,offset:number,bytes:number,stream:Readable) {
    const batch=this.get(owner,id);
    const file=batch.files.get(name);
    if (!file) throw new UploadError('文件不在本次发布清单中');
    if (batch.publishing||file.writing||file.complete||offset!==file.received) throw new UploadError('上传位置已变化，请刷新任务后继续上传',409);
    if (!Number.isSafeInteger(bytes)||bytes<0||bytes>file.entry.bytes-offset||(bytes===0&&file.entry.bytes!==0)) {
      throw new UploadError('上传文件大小无效');
    }
    const destination=path.join(batch.directory,...name.split('/'));
    file.writing=true;
    batch.active++;
    let received=0;
    const verify=new Transform({transform(chunk,_encoding,next) {
      received+=chunk.length;
      next(received>bytes?new UploadError('上传文件大于声明的大小'):undefined,chunk);
    }});
    try {
      await mkdir(path.dirname(destination),{recursive:true});
      await pipeline(stream,verify,createWriteStream(destination,{flags:offset===0?'w':'a'}));
      if (received!==bytes) throw new UploadError('上传文件大小不完整，可重新选择文件续传');
      file.received=offset+received;
      file.complete=file.received===file.entry.bytes;
    } catch (error) {
      const info=await lstat(destination).catch(()=>undefined);
      file.received=info?.size??offset;
      file.complete=file.entry.bytes>0&&file.received===file.entry.bytes;
      if ((error as NodeJS.ErrnoException).code==='ENOSPC') throw new UploadError('服务端素材盘空间不足',507);
      throw error;
    } finally { batch.active--;file.writing=false;batch.touched=Date.now(); }
  }

  async publish(owner:string,id:string) {
    const batch=this.get(owner,id);
    if (batch.active||batch.publishing||[...batch.files.values()].some(file=>!file.complete)) throw new UploadError('选中的素材尚未全部上传',409);
    batch.publishing=true;
    batch.active++;
    const release=()=>{batch.publishing=false;batch.active--;batch.touched=Date.now();};
    try {
      const {input}=batch.manifest;
      const files:Plan['files']=[];
      for (const entry of batch.manifest.files) {
        const sourcePath=path.join(batch.directory,...entry.sourcePath.split('/'));
        const stats=await lstat(sourcePath);
        if (!stats.isFile()||stats.size!==entry.bytes) throw new UploadError('上传文件不完整，请重新上传');
        files.push({...entry,sourcePath,modified:stats.mtimeMs,keep:true,reason:''});
      }
      const plan:Plan={id,root:batch.directory,sources:[],scanRoots:[],title:input.title,preview:input.preview,files,sequences:[],rows:[]};
      return {input,plan,release};
    } catch (error) {release();throw error;}
  }

  async discard(owner:string,id:string) {
    const batch=this.get(owner,id);
    if (batch.active) throw new UploadError('该上传正在使用',409);
    batch.active++;
    try {await rm(batch.directory,{recursive:true,force:true});this.batches.delete(id);}
    finally {batch.active--;}
  }

  async finish(owner:string,id:string) {
    const batch=this.get(owner,id);
    this.batches.delete(id);
    await rm(batch.directory,{recursive:true,force:true});
  }

  async sweep() {
    const cutoff=Date.now()-lifetime;
    for (const [id,batch] of this.batches) {
      if (!batch.active&&batch.touched<cutoff) await this.discard(batch.owner,id);
    }
    const entries=await readdir(this.root,{withFileTypes:true}).catch((error:NodeJS.ErrnoException)=>{
      if (error.code==='ENOENT') return [];
      throw error;
    });
    for (const entry of entries) {
      if (!entry.isDirectory()||!uploadFolder.test(entry.name)||this.batches.has(entry.name.slice(7))) continue;
      const directory=path.join(this.root,entry.name);
      if ((await lstat(directory)).mtimeMs<cutoff) await rm(directory,{recursive:true,force:true});
    }
  }

  async close() {
    await Promise.allSettled([...this.batches].map(([id,batch])=>this.discard(batch.owner,id)));
  }
}
