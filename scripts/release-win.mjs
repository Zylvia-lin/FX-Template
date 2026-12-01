import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') throw new Error('Windows 安装包需要在 Windows 环境编译。');

const root = fileURLToPath(new URL('..',import.meta.url));
const manifest = JSON.parse(readFileSync(path.join(root,'package.json'),'utf8'));
const candidates = [
  process.env.VFX_ISCC,
  ...[process.env['ProgramFiles(x86)'],process.env.ProgramFiles]
    .filter(Boolean).map(directory=>path.join(directory,'Inno Setup 6','ISCC.exe')),
];
const compiler = candidates.find(candidate=>candidate && existsSync(candidate)) ?? 'ISCC.exe';

function run(executable,args) {
  const result = spawnSync(executable,args,{cwd:root,stdio:'inherit',windowsHide:true});
  if (result.error) throw result.error;
  if (result.status!==0) process.exit(result.status??1);
}

run(process.execPath,[path.join(root,'scripts','build.mjs')]);
const electronDist = path.join(root,'node_modules','electron','dist');
const localRuntime = existsSync(path.join(electronDist,'electron.exe')) && process.arch==='x64'
  ? ['--config.electronDist='+electronDist] : [];
run(process.execPath,[path.join(root,'node_modules','electron-builder','cli.js'),'--win','--x64','--dir','--publish','never',...localRuntime]);
run(compiler,[
  `/DReleaseVersion=${manifest.version}`,
  `/DReleaseAuthor=${manifest.author.name}`,
  `/DReleaseCopyright=${manifest.build.copyright}`,
  path.join(root,'installer','setup.iss'),
]);
const output = path.join(root,'release');
const installer = path.join(output,`VFX-Template-Library-${manifest.version}-Setup.exe`);
const digest = createHash('sha256');
let bytes = 0;
for await (const chunk of createReadStream(installer)) {
  digest.update(chunk);
  bytes+=chunk.length;
}
const metadata = path.join(output,'desktop-update.json');
await writeFile(metadata+'.tmp',JSON.stringify({version:manifest.version,bytes,sha256:digest.digest('hex')},null,2)+'\n');
await rename(metadata+'.tmp',metadata);
