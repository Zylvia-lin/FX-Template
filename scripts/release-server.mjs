import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

if (process.platform!=='win32' || process.arch!=='x64') throw new Error('后端发行包需要 Windows x64 和 Node.js x64。');
const root = fileURLToPath(new URL('../',import.meta.url));
const require = createRequire(import.meta.url);
const output = path.join(root,'release','server');
const intermediate = path.join(root,'dist','backend');
const compiler = path.join(process.env.SystemRoot??'C:\\Windows','Microsoft.NET','Framework64','v4.0.30319','csc.exe');
const exe = path.join(output,'VfxTemplateServer.exe');
const config = path.join(intermediate,'sea.json');
const blob = path.join(intermediate,'server.blob');

function run(executable,args) {
  const result = spawnSync(executable,args,{cwd:root,stdio:'inherit',windowsHide:true});
  if (result.error) throw result.error;
  if (result.status!==0) throw new Error(`构建步骤退出（${result.status}）：${executable}`);
}

run(process.execPath,[path.join(root,'scripts','build.mjs')]);
await mkdir(output,{recursive:true});
await writeFile(config,JSON.stringify({main:path.join(intermediate,'main.cjs'),output:blob,disableExperimentalSEAWarning:true}));
run(process.execPath,['--experimental-sea-config',config]);
await cp(process.execPath,exe,{force:true});
const postject = path.join(path.dirname(require.resolve('postject/package.json')),'dist','cli.js');
run(process.execPath,[postject,exe,'NODE_SEA_BLOB',blob,'--sentinel-fuse','NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2']);
run(compiler,['/nologo','/target:exe','/platform:x64','/codepage:65001','/reference:System.ServiceProcess.dll',
  '/out:'+path.join(output,'VfxTemplateService.exe'),path.join(root,'installer','ServerService.cs')]);
await Promise.all([
  cp(path.join(root,'dist','frontend','web'),path.join(output,'web'),{recursive:true}),
  ...['server.example.json','Install-VfxService.ps1','Install-VfxService.bat','Set-VfxDatabasePassword.ps1'].map(file=>
    cp(path.join(root,'installer','server',file),path.join(output,file))),
]);
console.log('Windows 后端发行目录 '+output);
