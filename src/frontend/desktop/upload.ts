import { createReadStream } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { getCACertificates } from 'node:tls';
import type { UploadFile, UploadSelection } from '../../shared/upload';

export async function localSelection(paths:string[],previousPlanId?:string):Promise<UploadSelection<string>> {
  if (!Array.isArray(paths) || paths.length>100 || !paths.every(value=>typeof value==='string' && path.isAbsolute(value))) {
    throw new Error('请选择有效的本机文件或目录');
  }
  const sources:string[] = [];
  const files:UploadFile<string>[] = [];
  const used = new Set<string>();
  async function visit(file:string,relative:string,directory:boolean,bytes:number,modified:number) {
    if (!directory) {
      files.push({path:relative,size:bytes,modified,content:file});
      if (files.length>200000) throw new Error('单批上传文件数超过 20 万');
      return;
    }
    for (const entry of await readdir(file,{withFileTypes:true})) {
      if (entry.isSymbolicLink() || entry.isDirectory() && ['.git','.svn','node_modules'].includes(entry.name.toLowerCase())) continue;
      const child = path.join(file,entry.name);
      const info = await lstat(child);
      if (info.isDirectory() || info.isFile()) await visit(child,relative+'/'+entry.name,info.isDirectory(),info.size,info.mtimeMs);
    }
  }
  for (const file of new Set(paths.map(value=>path.normalize(value)))) {
    const info = await lstat(file);
    const name = path.basename(file);
    if (!name || !info.isFile() && !info.isDirectory()) throw new Error('请选择实际的文件或项目目录');
    const extension = info.isFile()?path.extname(name):'';
    const prefix = extension?name.slice(0,-extension.length):name;
    let relative = name;
    for (let suffix=2;used.has(relative.toLowerCase());suffix++) relative = prefix+'-'+suffix+extension;
    used.add(relative.toLowerCase());
    const before = files.length;
    await visit(file,relative,info.isDirectory(),info.size,info.mtimeMs);
    if (files.length>before) sources.push(relative);
  }
  return {files,sources,previousPlanId};
}

let certificates:string[]|undefined;

export async function uploadFile(address:string,cookie:string,id:string,file:UploadFile<string>,offset=0) {
  const info=await lstat(file.content);
  if (!info.isFile()||info.size!==file.size||info.mtimeMs!==file.modified) throw new Error('源文件已修改，请重新选择素材：'+file.path);
  const url = new URL(address+'/api/uploads/'+id+'/file');
  const bytes=file.size-offset;
  url.search = new URLSearchParams({path:file.path,offset:String(offset),bytes:String(bytes)}).toString();
  const secure = url.protocol==='https:';
  const send = secure ? httpsRequest : httpRequest;
  const request = send(url,{
    method:'PUT',headers:{cookie,'content-type':'application/octet-stream','content-length':bytes},
    ...(secure?{ca:certificates??=[...getCACertificates('default'),...getCACertificates('system')]}:{}),
  });
  const response = new Promise<void>((resolve,reject)=>{
    request.once('error',reject);
    request.once('response',async incoming=>{
      try {
        let body = '';
        for await (const chunk of incoming) body+=String(chunk);
        const status = incoming.statusCode??502;
        if (status<200 || status>=300) throw new Error(JSON.parse(body).message??'素材上传失败（'+status+'）');
        resolve();
      } catch (error) { reject(error); }
    });
  });
  try { await Promise.all([response,pipeline(createReadStream(file.content,{start:offset}),request)]); }
  catch (error) { request.destroy(); throw error; }
}
