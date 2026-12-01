import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createInterface } from 'node:readline';
import { isSea } from 'node:sea';
import { promisify } from 'node:util';
import pg from 'pg';
import type { ArchiveProgress, Settings } from '../shared/contracts';
import { Accounts } from './accounts';
import { createServer } from './server';
import { createWebServer } from './web';

interface ServerConfig {
  libraryRoot: string;
  desktopUpdateDirectory?:string;
  catalogToken?:string;
  listen?: {host?:string;port?:number;tls?:{key:string;cert:string}};
  database: {host:string;port:number;name:string;user:string;passwordFile?:string};
  backup?: {directory:string;time:string;retention:number};
  pgBin?: string;
}

const programDirectory = isSea() ? path.dirname(process.execPath) : __dirname;
const logs = path.join(programDirectory,'logs');

function directory(value:string,name:string) {
  if (typeof value!=='string' || !path.isAbsolute(value) || path.parse(value).root===path.normalize(value)) {
    throw new Error(`${name} 必须是专用的绝对目录`);
  }
  return path.normalize(value);
}

async function databasePassword(file:string) {
  const command = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Security',
    '$data = [IO.File]::ReadAllBytes($env:VFX_DPAPI_READ_FILE)',
    '$plain = [Security.Cryptography.ProtectedData]::Unprotect($data,$null,[Security.Cryptography.DataProtectionScope]::LocalMachine)',
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    '[Console]::Write([Text.Encoding]::UTF8.GetString($plain))',
  ].join('; ');
  const powershell = path.join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const {stdout} = await promisify(execFile)(powershell,['-NoProfile','-NonInteractive','-Command',command],{
    env:{...process.env,VFX_DPAPI_READ_FILE:file},windowsHide:true,
  }).catch(()=>{throw new Error('无法读取加密数据库密码，请检查文件和服务账号权限');});
  return stdout;
}

async function main() {
  const [configFile=path.join(programDirectory,'server.json'),command='serve',argument] = process.argv.slice(2);
  if (!['serve','migrate-storage','restore-backup'].includes(command)) {
    throw new Error('用法：VfxTemplateServer.exe [配置文件] [serve|migrate-storage <新目录>|restore-backup <备份文件>]');
  }
  const configPath = path.resolve(configFile);
  const configDirectory = path.dirname(configPath);
  const configText = await readFile(configPath,'utf8').catch((error:NodeJS.ErrnoException)=>{
    if (error.code==='ENOENT') throw new Error('找不到配置文件 '+configPath+'。请复制 server.example.json 为 server.json 并填写配置。');
    throw error;
  });
  let config:ServerConfig;
  try { config = JSON.parse(configText.replace(/^\uFEFF/,'')); }
  catch { throw new Error('配置文件的 JSON 格式错误 '+configPath); }
  const root = directory(config.libraryRoot,'libraryRoot');
  const contained = (parent:string,child:string) => {
    const relative = path.relative(parent,child);
    return relative==='' || relative!=='..' && !relative.startsWith('..'+path.sep) && !path.isAbsolute(relative);
  };
  const existingRoot = await realpath(root).catch((error:NodeJS.ErrnoException)=>{
    if (error.code!=='ENOENT') throw error;
    return root;
  });
  const uploadRoot = path.join(existingRoot,'staging','uploads');
  const updates = config.desktopUpdateDirectory ?
    await realpath(directory(config.desktopUpdateDirectory,'desktopUpdateDirectory')) : path.join(programDirectory,'updates');
  if (updates && (!(await stat(updates).catch((error:NodeJS.ErrnoException)=>{if (error.code!=='ENOENT') throw error; return {isDirectory:()=>true};})).isDirectory() || contained(existingRoot,updates)||contained(updates,existingRoot))) {
    throw new Error('desktopUpdateDirectory 必须是与素材库独立的目录');
  }
  const {database,backup,listen} = config;
  if (!database?.host || !database.user || !/^[a-zA-Z_][a-zA-Z_0-9]{0,62}$/.test(database.name) ||
      !Number.isInteger(database.port) || database.port<1 || database.port>65535) throw new Error('PostgreSQL 连接配置无效');
  if (backup && (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(backup.time) ||
      !Number.isInteger(backup.retention) || backup.retention<1 || backup.retention>365)) throw new Error('备份时间或保留份数无效');
  const host = listen?.host ?? '127.0.0.1';
  const port = listen?.port ?? 8787;
  if (!Number.isInteger(port) || port<1 || port>65535) throw new Error('监听端口必须为 1 至 65535');
  const settings:Settings = {root,host:database.host,port:database.port,user:database.user,database:database.name,
    password:database.passwordFile ? await databasePassword(path.resolve(configDirectory,database.passwordFile)) : '',
    backupDirectory:backup ? directory(backup.directory,'backup.directory') : '',
    backupTime:backup?.time??'',backupRetention:backup?.retention??14};
  if (config.pgBin) process.env.VFX_PG_BIN = path.resolve(configDirectory,config.pgBin);
  await mkdir(logs,{recursive:true});
  const logPath = path.join(logs,`application-${new Date().toISOString().slice(0,10)}.jsonl`);
  const token = randomUUID()+randomUUID();
  const catalogToken = typeof config.catalogToken==='string' && config.catalogToken.trim()
    ? config.catalogToken.trim() : randomUUID()+randomUUID();
  const progress = new Map<string,ArchiveProgress>();
  const service = createServer({
    logPath, token, catalogToken, uploadRoot, initializeMissing:true,
    loadSettings:async()=>settings,
    async saveSettings(next) {
      if (command!=='migrate-storage') throw new Error('请在服务主机上修改配置文件');
      const temporary = configPath+'.'+randomUUID()+'.tmp';
      await writeFile(temporary,JSON.stringify({...config,libraryRoot:next.root},null,2)+'\n',{flag:'wx'});
      await rename(temporary,configPath);
    },
    progress(event) {
      if ('type' in event) return;
      if (progress.size>=64 && !progress.has(event.id)) progress.delete(progress.keys().next().value!);
      progress.set(event.id,event);
    },
  });
  let pool:pg.Pool|undefined;
  let web:ReturnType<typeof createWebServer>|undefined;
  const close = async () => {
    await web?.close();
    await service.app.close();
    await pool?.end();
  };
  try {
    await service.initialize();
    if (!service.configured()) throw new Error(`无法打开素材库，请查看日志 ${logPath}`);
    if (command==='migrate-storage' || command==='restore-backup') {
      if (!argument || !path.isAbsolute(argument)) throw new Error('请提供绝对路径');
      if (command==='migrate-storage' && updates && (contained(updates,argument)||contained(argument,updates))) {
        throw new Error('目标目录不能与客户端更新目录重叠');
      }
      const response = await service.app.inject({method:'POST',
        url:command==='migrate-storage'?'/settings/migrate-storage':'/backup/restore',
        headers:{authorization:'Bearer '+token},payload:command==='migrate-storage'?{root:argument}:{file:argument}});
      const result = response.json();
      if (response.statusCode>=400) throw new Error(result.message);
      console.log(JSON.stringify(result));
      await close();
      return;
    }
    pool = new pg.Pool({host:settings.host,port:settings.port,database:settings.database,user:settings.user,
      password:settings.password,connectionTimeoutMillis:4500});
    pool.on('error',(error:NodeJS.ErrnoException)=>service.app.log.error({code:error.code},'accounts.connection_lost'));
    const accounts = new Accounts(pool);
    await accounts.initialize();
    await accounts.ensureDefaultAdministrator();
    const origin = await service.app.listen({host:'127.0.0.1',port:0});
    const uiDirectory = path.resolve(programDirectory,isSea()?'web':'../frontend/web');
    await stat(path.join(uiDirectory,'index.html'));
    const tls = listen?.tls;
    const https = tls ? {key:await readFile(path.resolve(configDirectory,tls.key)),
      cert:await readFile(path.resolve(configDirectory,tls.cert))} : undefined;
    web = createWebServer({origin,token,catalogToken,uiDirectory,accounts,uploadRoot,https,updates,configured:service.configured,rememberPlan:service.rememberPlan,
      progress:id=>progress.get(id)});
    await web.listen({host,port});
    const bound = web.server.address() as AddressInfo;
    const protocol = https ? 'https' : 'http';
    const boundHost = bound.family==='IPv6' ? '['+bound.address+']' : bound.address;
    const address = `${protocol}://${boundHost}:${bound.port}`;
    await writeFile(path.join(configDirectory,'fx-agent-catalog.json'),JSON.stringify({url:address,port:Number(new URL(origin).port),token:catalogToken},null,2)+'\n');
    service.app.log.info({address,configPath,host,port,desktopUpdateDirectory:updates},'backend.started');
    console.log(`特效模板库服务已启动\n配置文件：${configPath}\n实际监听：${address}\n客户端更新目录：${updates}`);
    let closing = false;
    const stop = () => {
      if (closing) return;
      closing = true;
      process.stdin.pause();
      void close().catch(error=>{console.error(error.message);process.exitCode=1;});
    };
    process.once('SIGINT',stop);
    process.once('SIGTERM',stop);
    if (!process.stdin.isTTY) {
      const input = createInterface({input:process.stdin,crlfDelay:Infinity});
      input.on('line',line=>{if (line==='stop') {input.close();stop();}});
    }
  } catch (error) {
    await close().catch(()=>undefined);
    throw error;
  }
}

void main().catch(async(error:Error)=>{
  process.exitCode = 1;
  const startupLog = path.join(logs,'startup.log');
  console.error(error.message);
  try {
    await mkdir(logs,{recursive:true});
    await appendFile(startupLog,`${new Date().toISOString()} ${error.message}\n`,'utf8');
    console.error('启动日志：'+startupLog);
  } catch { console.error('无法写入日志目录：'+logs); }
  if (isSea() && process.argv.length===2 && process.stdin.isTTY) {
    const input = createInterface({input:process.stdin,output:process.stderr});
    input.question('按回车关闭。',()=>input.close());
  }
});
