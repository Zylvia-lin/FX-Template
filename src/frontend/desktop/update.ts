import { app, dialog, net, shell, type BrowserWindow } from 'electron';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Readable,Transform } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { pipeline } from 'node:stream/promises';
import { installerName, isNewerVersion, validUpdate } from '../../shared/desktop-update';

export async function checkDesktopUpdate(window:BrowserWindow,address:string) {
  const current = app.getVersion();
  const endpoint = address+'/api/desktop-update';
  const response = await net.fetch(endpoint,{redirect:'error',signal:AbortSignal.timeout(15000)});
  if (response.status===401) throw new Error('更新接口拒绝访问，请检查服务端版本及访问配置');
  if (response.status===404) throw new Error('服务端未提供更新接口，请升级服务端并确认服务地址');
  if (!response.ok) {
    const error = await response.json().catch(()=>undefined);
    throw new Error(error?.message ?? '后端无法提供更新信息（'+response.status+'）');
  }
  const {release} = await response.json();
  if (release===null) throw new Error('服务端尚未发布可用安装包，请检查 desktopUpdateDirectory、安装包与版本清单');
  if (!validUpdate(release)) throw new Error('后端返回的安装包信息无效');
  if (!isNewerVersion(release.version,current)) return {current,latest:release.version};
  const {response:choice} = await dialog.showMessageBox(window,{
    type:'info',title:'客户端更新',message:'客户端 '+release.version+' 可用',
    detail:'安装包约 '+Math.ceil(release.bytes/1048576)+' MB。下载校验通过后启动安装程序，客户端将退出。',
    buttons:['下载并安装','稍后'],defaultId:1,cancelId:1,noLink:true,
  });
  if (choice!==0) return {current,latest:release.version};
  const workspace = await mkdtemp(path.join(app.getPath('temp'),'vfx-update-'));
  const destination = path.join(workspace,installerName(release.version));
  const partial = destination+'.partial';
  try {
    const download = await net.fetch(endpoint+'/'+release.version,{redirect:'error'});
    if (!download.ok || !download.body) {
      await download.body?.cancel();
      throw new Error('更新安装包暂不可下载，请重新检查更新');
    }
    const digest = createHash('sha256');
    let bytes = 0;
    const verify = new Transform({transform(chunk,_encoding,done){
      bytes+=chunk.length;
      if (bytes>release.bytes) {done(new Error('安装包大小与版本清单不符'));return;}
      digest.update(chunk);
      done(null,chunk);
    }});
    await pipeline(Readable.fromWeb(download.body as unknown as ReadableStream<Uint8Array>),verify,
      createWriteStream(partial,{flags:'wx'}));
    if (bytes!==release.bytes || digest.digest('hex')!==release.sha256) throw new Error('安装包校验失败');
    await rename(partial,destination);
    const error = await shell.openPath(destination);
    if (error) throw new Error('无法打开更新安装程序：'+error);
    app.quit();
    return {current,latest:release.version,installing:true};
  } catch (error) {
    await rm(workspace,{recursive:true,force:true}).catch(()=>undefined);
    throw error;
  }
}
