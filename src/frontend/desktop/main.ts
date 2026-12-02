import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, session, shell, Tray } from 'electron';
import { createReadStream, createWriteStream, mkdirSync } from 'node:fs';
import { lstat, readFile, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createCatalogFilterStore, writeJson } from './preferences';
import { localSelection, uploadFile } from './upload';
import { checkDesktopUpdate } from './update';
import { detectHoudiniInstallations, openTemplateInHoudini, verifyTemplateShareDirectory } from './houdini';
import { uploadManifest, type UploadFile, type UploadStatus } from '../../shared/upload';
import { planLocalFiles } from '../../shared/import-plan';
import { DEFAULT_LIBRARY_SHARE_ROOT } from '../../shared/template-open';
import type { Plan, PublishInput, Template } from '../../shared/contracts';

protocol.registerSchemesAsPrivileged([{scheme:'vfx-media',privileges:{standard:true,secure:true,stream:true}}]);

const directory = path.dirname(fileURLToPath(import.meta.url));
const userData = process.env.VFX_USER_DATA ? path.resolve(process.env.VFX_USER_DATA)
  : path.join(app.getPath('appData'),'vfx-template-library');
mkdirSync(userData,{recursive:true});
app.setPath('userData',userData);
if (process.platform==='win32') app.setAppUserModelId('com.zylvia.vfx-template-library');

const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const requestRoutes = /^(?:\/(?:session(?:\/password)?|status|library|users(?:\/[a-z0-9_.-]+)?|uploads(?:\/[a-f0-9-]+)?|publish|backup|progress\/[a-f0-9-]+|templates\/[a-f0-9-]+(?:\/(?:title|tags|description|restore))?))(?:\?[^#]*)?$/;

function serverAddress(value:string) {
  const url = new URL(value.trim());
  if (url.username || url.password || url.pathname!=='/' || url.search || url.hash ||
      (url.protocol!=='https:' && url.protocol!=='http:')) {
    throw new Error('请输入完整的 HTTP 或 HTTPS 后端地址。');
  }
  return url.origin;
}

async function start() {
  const configFile = path.join(userData,'server-address.json');
  const catalogFile = path.join(userData,'fx-agent-catalog.json');
  const filters = createCatalogFilterStore(path.join(userData,'catalog-filters.json'));
  const saved = await readFile(configFile,'utf8').then(text=>JSON.parse(text).address).catch(()=>undefined);
  let address = serverAddress(process.env.VFX_SERVER_URL ?? saved ?? 'http://127.0.0.1:8787');
  let sessionCookie:string|undefined;
  let addressRevision = 0;
  let tray:Tray|undefined;
  let quitting = false;
  const syncCatalog = () => {
    if (sessionCookie) void writeJson(catalogFile,{url:address,cookie:sessionCookie}).catch(()=>undefined);
    else void rm(catalogFile,{force:true}).catch(()=>undefined);
  };
  const readStoredSessionCookie = async () => {
    const cookies = await session.defaultSession.cookies.get({url:address+'/api',name:'vfx_session'}).catch(()=>[]);
    const value = cookies.find(item=>/^[a-f0-9]{64}$/.test(item.value))?.value;
    return value ? `vfx_session=${value}` : undefined;
  };
  const window = new BrowserWindow({
    title:'特效模板库',width:1340,height:860,minWidth:880,minHeight:640,backgroundColor:'#15181a',
    webPreferences:{preload:path.join(directory,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true},
  });

  async function access(route:string,method='GET',body?:unknown,range?:string,signal?:AbortSignal) {
    const revision = addressRevision;
    const response = await net.fetch(address+'/api'+route,{
      method,redirect:'error',signal,
      headers:{
        ...(sessionCookie?{cookie:sessionCookie}:{}),
        ...(body===undefined?{}:{'content-type':'application/json'}),
        ...(range?{range}:{}),
      },
      ...(body===undefined?{}:{body:JSON.stringify(body)}),
    });
    if (revision!==addressRevision) {
      await response.body?.cancel();
      throw new Error('后端地址已改变');
    }
    if (route==='/session'||route==='/session/password') {
      const token = response.headers.get('set-cookie')?.match(/^vfx_session=([a-f0-9]{64});/);
      if (token) { sessionCookie = token[0].slice(0,-1); syncCatalog(); }
      if (response.ok && (method==='DELETE'||route==='/session/password')) { sessionCookie = undefined; syncCatalog(); }
    }
    return response;
  }

  const handle = (name:string,callback:(...args:any[])=>unknown) => ipcMain.handle(name,(event,...args)=>{
    if (event.sender!==window.webContents || event.senderFrame?.parent) throw new Error('无权调用桌面接口');
    return callback(...args);
  });
  handle('address',()=>address);
  handle('catalog-filters-load',()=>filters.load());
  handle('catalog-filters-save',value=>filters.save(value));
  handle('set-address',async (value:string)=>{
    const next = serverAddress(value);
    await writeJson(configFile,{address:next});
    address = next;
    addressRevision++;
    sessionCookie = undefined;
    syncCatalog();
  });
  handle('request',async (route:string,method:string,body?:unknown)=>{
    if (!requestRoutes.test(route)||!['GET','POST','PUT','DELETE'].includes(method)) throw new Error('无效请求');
    const response = await access(route,method,body).catch(()=>{throw new Error('无法连接后端，请检查服务地址与运行状态');});
    const data = await response.json();
    if (route==='/session') {
      if (method==='DELETE' || (response.ok && !data?.user)) {
        sessionCookie = undefined;
        syncCatalog();
      } else if (response.ok && data?.user) {
        if (!sessionCookie) sessionCookie = await readStoredSessionCookie();
        syncCatalog();
      }
    }
    return {ok:response.ok,status:response.status,body:data};
  });
  handle('pick-directories',async()=>(await dialog.showOpenDialog(window,{properties:['openDirectory','multiSelections']})).filePaths);
  handle('pick-source',async()=>(await dialog.showOpenDialog(window,{properties:['openFile','multiSelections']})).filePaths);
  let updating = false;
  handle('check-update',async(addressOverride?:string)=>{
    if (updating) throw new Error('正在检查或下载更新');
    updating = true;
    try { return await checkDesktopUpdate(window,addressOverride?serverAddress(addressOverride):address); }
    finally { updating=false; }
  });
  const drafts = new Map<string,{plan:Plan;paths:string[];files:Map<string,UploadFile<string>>}>();
  handle('inspect',async(paths:string[],previousPlanId?:string)=>{
    if (!Array.isArray(paths)) throw new Error('请选择有效的本机文件或目录');
    const previous = previousPlanId ? drafts.get(previousPlanId) : undefined;
    const inputs = [...(previous?.paths??[]),...paths];
    const selection = await localSelection(inputs);
    const plan = planLocalFiles(randomUUID(),selection);
    if (previousPlanId) drafts.delete(previousPlanId);
    drafts.set(plan.id,{plan,paths:inputs,files:new Map(selection.files.map(file=>[file.path,file]))});
    return plan;
  });
  handle('discard-draft',(id:string)=>{drafts.delete(id);});
  const pendingPublishes=new Set<Promise<unknown>>();
  const publishDraft=async(input:PublishInput)=>{
    const cookie=sessionCookie;
    const draft=drafts.get(input.id);
    if (!cookie) throw new Error('请登录后上传素材');
    if (!draft) throw new Error('本地预检已失效，请重新选择素材');
    const manifest=uploadManifest(draft.plan,input);
    const server=address;
    const revision=addressRevision;
    const json=async<T>(route:string,method:string,body?:unknown)=>{
      if (addressRevision!==revision || sessionCookie!==cookie) throw new Error('登录状态或后端地址已改变');
      const response=await access(route,method,body);
      const result=await response.json();
      if (!response.ok) throw new Error(result.message??'录入处理失败');
      return result as T;
    };
    const previous=await access('/uploads/'+input.id);
    let status:UploadStatus|undefined;
    if(previous.status===404) await json('/uploads','POST',manifest);
    else {
      const result=await previous.json();
      if(!previous.ok)throw new Error(result.message??'无法读取上传状态');
      status=result as UploadStatus;
      if(JSON.stringify(status.manifest)!==JSON.stringify(manifest))throw new Error('上传清单已改变，请重新选择素材');
    }
    for (const entry of manifest.files) {
      const received=status?.files[entry.sourcePath];
      if(received?.complete)continue;
      await uploadFile(server,cookie,input.id,draft.files.get(entry.sourcePath)!,received?.received??0);
    }
    const template=await json<Template>('/publish','POST',{id:input.id});
    drafts.delete(input.id);
    return template;
  };
  handle('publish-draft',(input:PublishInput)=>{
    const pending=publishDraft(input);
    pendingPublishes.add(pending);
    return pending.finally(()=>pendingPublishes.delete(pending));
  });
  handle('export',async(id:string,mode:'slim'|'full',title:string)=>{
    if (!idPattern.test(id)||!['slim','full'].includes(mode)) throw new Error('无效的模板导出请求');
    const filename = title.replace(/[<>:"/\\|?*\x00-\x1F]/g,'_').slice(0,70);
    const {filePath} = await dialog.showSaveDialog(window,{
      defaultPath:filename+'-'+id.slice(0,8)+'-'+(mode==='slim'?'精简':'完整')+'.zip',
      filters:[{name:'模板包',extensions:['zip']}],
    });
    if (!filePath) return;
    const temporary = filePath+'.'+randomUUID()+'.partial';
    try {
      const response = await access('/templates/'+id+'/package?mode='+mode);
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error('模板包下载失败（'+response.status+'）');
      }
      await pipeline(Readable.fromWeb(response.body as unknown as ReadableStream<Uint8Array>),
        createWriteStream(temporary,{flags:'wx'}));
      await rename(temporary,filePath);
      return filePath;
    } catch (error) {
      await rm(temporary,{force:true}).catch(()=>undefined);
      throw error;
    }
  });
  const shareRoot = process.env.VFX_LIBRARY_SHARE_ROOT || DEFAULT_LIBRARY_SHARE_ROOT;
  handle('houdini-versions',()=>detectHoudiniInstallations());
  handle('open-template-houdini',async(id:string,version:string,relativePath:string,executable:string)=>{
    if (typeof id!=='string'||typeof version!=='string'||typeof relativePath!=='string'||typeof executable!=='string') {
      throw new Error('无效的打开模板请求');
    }
    return openTemplateInHoudini({id,version,relativePath,executable,shareRoot});
  });
  handle('open-template-directory',async(id:string,version:string)=>{
    if (typeof id!=='string'||typeof version!=='string') throw new Error('无效的打开目录请求');
    const projectDir = await verifyTemplateShareDirectory({id,version,shareRoot});
    const openError = await shell.openPath(projectDir);
    if (openError) throw new Error('无法打开资源管理器目录：'+openError);
    return projectDir;
  });

  protocol.handle('vfx-media',async request=>{
    const url = new URL(request.url);
    const id = url.pathname.slice(1);
    if (!idPattern.test(id)) return new Response(null,{status:404});
    const source = url.searchParams.get('path');
    if (url.hostname==='scan-preview'&&source) {
      const draft=drafts.get(id);
      const preview=draft?.plan.files.find(file=>file.path===source&&file.kind==='movie');
      const local=preview&&draft?.files.get(preview.sourcePath);
      if (!local) return new Response(null,{status:404});
      try {
        const info=await lstat(local.content);
        if (!info.isFile()||info.size!==local.size||info.mtimeMs!==local.modified) return new Response(null,{status:409});
        const range=request.headers.get('range');
        const match=range&&/^bytes=(\d*)-(\d*)$/.exec(range);
        const start=match?.[1]?Number(match[1]):match?.[2]?Math.max(0,info.size-Number(match[2])):0;
        const end=match?.[1]&&match[2]?Math.min(info.size-1,Number(match[2])):info.size-1;
        const headers=new Headers({'content-type':'video/quicktime','accept-ranges':'bytes'});
        if (range&&(!match||!Number.isSafeInteger(start)||start>end||(!match[1]&&!match[2]))) {
          headers.set('content-range','bytes */'+info.size);
          return new Response(null,{status:416,headers});
        }
        if (range) headers.set('content-range','bytes '+start+'-'+end+'/'+info.size);
        headers.set('content-length',String(end-start+1));
        const body=info.size?Readable.toWeb(createReadStream(local.content,{start,end,signal:request.signal})):null;
        return new Response(body as unknown as BodyInit,{status:range?206:200,headers});
      } catch { return new Response(null,{status:404}); }
    }
    const route = url.hostname==='preview' ? '/templates/'+id+'/preview' : undefined;
    if (!route) return new Response(null,{status:404});
    try {
      const response = await access(route,'GET',undefined,request.headers.get('range')??undefined,request.signal);
      const headers = new Headers(response.headers);
      for (const name of ['connection','keep-alive','transfer-encoding','set-cookie']) headers.delete(name);
      return new Response(response.body,{status:response.status,headers});
    } catch { return new Response(null,{status:502}); }
  });
  window.setMenuBarVisibility(false);
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  window.webContents.on('will-navigate',event=>event.preventDefault());
  await window.loadFile(path.join(directory,'../web/index.html'));
  app.on('second-instance',()=>{window.show();window.focus();});
  if (process.platform==='win32') {
    try {
      tray = new Tray(await app.getFileIcon(process.execPath,{size:'small'}));
      tray.setToolTip('特效模板库');
      tray.setContextMenu(Menu.buildFromTemplate([
        {label:'打开特效模板库',click:()=>window.show()},
        {label:'退出',click:()=>app.quit()},
      ]));
      tray.on('double-click',()=>window.show());
      window.on('close',event=>{
        if (quitting) return;
        event.preventDefault();
        window.hide();
      });
    } catch (error) { console.warn('无法创建系统托盘',error); }
  }
  app.on('before-quit',event=>{
    const pending = pendingPublishes.size ? Promise.allSettled(pendingPublishes) : filters.pendingWrite();
    if (pending) {
      event.preventDefault();
      void pending.finally(()=>app.quit()).catch(()=>undefined);
      return;
    }
    quitting = true;
    tray?.destroy();
  });
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.whenReady().then(start).catch(error=>{
    dialog.showErrorBox('特效模板库启动失败',(error as Error).message);
    app.quit();
  });
  app.on('window-all-closed',()=>app.quit());
}
