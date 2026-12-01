import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';
import { createWebServer } from '../src/backend/web';
import type { UserAccount } from '../src/shared/contracts';
import { planLocalFiles } from '../src/shared/import-plan';
import { uploadManifest } from '../src/shared/upload';

const id = '12345678-1234-1234-1234-123456789012';
const template = '/api/templates/'+id;
const viewer = {username:'viewer',role:'viewer',enabled:true} satisfies UserAccount;
const admin = {username:'admin',role:'admin',enabled:true} satisfies UserAccount;
const viewerToken = 'a'.repeat(64);
const adminToken = 'b'.repeat(64);
const initialToken = 'c'.repeat(64);
const otherAdminToken = 'd'.repeat(64);
const cookie = (token:string)=>({cookie:'vfx_session='+token});
const accounts = {
  async session(token:string|undefined) {
    if (token===viewerToken) return viewer;
    if (token===adminToken) return admin;
    if (token===initialToken) return {...admin,mustChangePassword:true};
    if (token===otherAdminToken) return {...admin,username:'other-admin'};
  },
  async login() { return undefined; },
  async logout() {},
  async list() { return [admin,viewer]; },
  async write() { return viewer; },
  async changePassword() { return true; },
  async remove(username:string,actor:string) { assert.equal(username,viewer.username);assert.equal(actor,admin.username); },
};

test('普通用户只能读取已发布模板，只有管理员能修改模板与管理用户',async t=>{
  const backend = Fastify();
  backend.post('/library',async request=>{
    assert.equal(request.headers.authorization,'Bearer local-service');
    assert.deepEqual(request.body,{search:'烟雾',tags:[],mode:'any',page:0});
    return {items:[],tags:[],hasNext:false};
  });
  backend.put('/templates/:id/title',async()=>({ok:true}));
  backend.put('/templates/:id/description',async()=>({ok:true}));
  backend.post('/backup',async()=>({ok:true}));
  const origin = await backend.listen({host:'127.0.0.1',port:0});
  const web = createWebServer({origin,token:'local-service',uiDirectory:'',configured:()=>true,accounts});
  t.after(async()=>{await web.close();await backend.close();});

  assert.equal((await web.inject('/api/status')).statusCode,401);
  const status = await web.inject({url:'/api/status',headers:cookie(viewerToken)});
  assert.equal(status.statusCode,200);
  assert.deepEqual(status.json(),{configured:true});
  assert.equal((await web.inject({url:'/api/templates/invalid',headers:cookie(viewerToken)})).statusCode,400);

  for (const [method,url] of [
    ['PUT',template+'/title'],['PUT',template+'/tags'],['PUT',template+'/description'],['POST','/api/publish'],['POST','/api/uploads'],
    ['DELETE',template],['POST',template+'/restore'],['POST','/api/backup'],['GET','/api/tools/compress-storage'],
    ['GET','/api/users'],['POST','/api/users'],['PUT','/api/users'],['DELETE','/api/users/viewer'],
  ] as const) {
    assert.equal((await web.inject({method,url,headers:cookie(viewerToken)})).statusCode,403,`${method} ${url}`);
  }
  const search = {search:'烟雾',tags:[],mode:'any',page:0};
  assert.equal((await web.inject({method:'POST',url:'/api/library',headers:cookie(viewerToken),payload:{...search,trashed:true}})).statusCode,403);
  assert.equal((await web.inject({method:'POST',url:'/api/library',headers:cookie(viewerToken),payload:search})).statusCode,200);
  assert.equal((await web.inject({url:'/api/users',headers:cookie(adminToken)})).statusCode,200);
  assert.equal((await web.inject({url:'/api/users/viewer',method:'DELETE',headers:cookie(adminToken)})).statusCode,200);
  assert.equal((await web.inject({method:'POST',url:'/api/backup',headers:cookie(adminToken)})).statusCode,200);
  for (const method of ['GET','POST'] as const) {
    const disabled = await web.inject({method,url:'/api/tools/compress-storage',headers:cookie(adminToken)});
    assert.equal(disabled.statusCode,410);
    assert.equal(disabled.json().message,'压缩功能已移除');
  }
  assert.equal((await web.inject({url:'/api/settings',headers:cookie(adminToken)})).statusCode,404);
  assert.equal((await web.inject({method:'PUT',url:template+'/title',headers:cookie(adminToken),payload:{title:'新名称'}})).statusCode,200);
  assert.equal((await web.inject({method:'PUT',url:template+'/description',headers:cookie(adminToken),payload:{description:'更新'}})).statusCode,200);
  assert.equal((await web.inject({method:'PUT',url:template+'/description',
    headers:{...cookie(adminToken),origin:'https://external.test'},payload:{description:'跨站'}})).statusCode,403);
});

test('初始管理员会话只能从本机改密',async t=>{
  const web = createWebServer({origin:'http://127.0.0.1:1',token:'local-service',uiDirectory:'',configured:()=>true,accounts});
  t.after(()=>web.close());
  const headers = {...cookie(initialToken),host:'127.0.0.1:8787'};
  assert.equal((await web.inject({url:'/api/status',headers})).statusCode,403);
  assert.equal((await web.inject({url:template+'/preview',headers})).statusCode,403);
  const update = {method:'PUT',url:'/api/session/password',payload:{password:'changed-secret-123'}} as const;
  assert.equal((await web.inject({...update,headers:{...headers,host:'vfx.example.test'}})).statusCode,403);
  const result = await web.inject({...update,headers});
  assert.equal(result.statusCode,200);
  assert.match(String(result.headers['set-cookie']),/Max-Age=0/);
});

test('普通用户可提交当前密码和新密码修改自己的密码，成功后清除登录 Cookie',async t=>{
  const web=createWebServer({origin:'http://127.0.0.1:1',token:'local-service',uiDirectory:'',configured:()=>true,
    accounts:{...accounts,async changePassword(token,password,currentPassword) {
      assert.equal(token,viewerToken);
      assert.equal(password,'new123');
      assert.equal(currentPassword,'old123');
      return true;
    }}});
  t.after(()=>web.close());
  const result=await web.inject({method:'PUT',url:'/api/session/password',headers:cookie(viewerToken),
    payload:{password:'new123',currentPassword:'old123'}});
  assert.equal(result.statusCode,200,result.body);
  assert.match(String(result.headers['set-cookie']),/Max-Age=0/);
});

test('Web 端返回元数据与归档路径，并流式转发预览与下载',async t=>{
  const backend = Fastify();
  const archived = {path:'project.hip',sourcePath:'D:/private/project.hip',bytes:3,sha256:'test',kind:'houdini'};
  backend.get('/templates/:id',async()=>({tags:['烟雾'],description:'飘散',
    manifest:[archived,{...archived,path:'render.zip',entries:[archived]}]}));
  backend.get('/templates/:id/preview',async (request,reply)=>{
    assert.equal(request.headers.range,'bytes=1-2');
    return reply.code(206).header('content-range','bytes 1-2/3').type('video/quicktime').send(Buffer.from('bc'));
  });
  backend.get<{Querystring:{mode:string}}>('/templates/:id/package',async (request,reply)=>
    reply.type('application/zip').send(Buffer.from(request.query.mode)));
  const origin = await backend.listen({host:'127.0.0.1',port:0});
  const web = createWebServer({origin,token:'local-service',uiDirectory:'',configured:()=>true,accounts});
  t.after(async()=>{await web.close();await backend.close();});

  const headers = cookie(viewerToken);
  const {sourcePath,...file} = archived;
  const detail = await web.inject({url:template,headers});
  assert.deepEqual(detail.json(),{tags:['烟雾'],description:'飘散',
    manifest:[file,{...file,path:'render.zip',entries:[file]}]});

  const preview = await web.inject({url:template+'/preview',headers:{...headers,range:'bytes=1-2'}});
  assert.equal(preview.statusCode,206);
  assert.equal(preview.headers['content-range'],'bytes 1-2/3');
  assert.equal(preview.body,'bc');
  for (const mode of ['slim','full']) {
    const download = await web.inject({url:template+'/package?mode='+mode,headers});
    assert.equal(download.statusCode,200,download.body);
    assert.equal(download.headers['content-disposition'],`attachment; filename="template-${id}-${mode}.zip"`);
    assert.equal(download.body,mode);
  }
});

test('Web 端对外转发 fx-agent 只读查询与预览下载接口，支持独立 catalogToken 和登录会话',async t=>{
  const backend = Fastify();
  backend.get('/integrations/fx-agent/status',async()=>({source:'vfx-template-library',ready:true}));
  backend.get<{Querystring:{query?:string;offset?:string;limit?:string}}>('/integrations/fx-agent/templates',async request=>({
    source:'vfx-template-library',
    items:[{id,title:request.query.query??'',tags:[],files:1,bytes:3,publishedAt:'2026-12-01T00:00:00Z'}],
    nextOffset:null,
    echo:{offset:request.query.offset,limit:request.query.limit},
  }));
  backend.get('/templates/:id/preview',async (_request,reply)=>reply.type('video/quicktime').send(Buffer.from('movdata')));
  const origin = await backend.listen({host:'127.0.0.1',port:0});
  const catalogToken = 'a'.repeat(72);
  const web = createWebServer({origin,token:'local-service',catalogToken,uiDirectory:'',configured:()=>true,accounts});
  t.after(async()=>{await web.close();await backend.close();});

  assert.equal((await web.inject('/api/integrations/fx-agent/status')).statusCode,401);
  assert.equal((await web.inject('/api/integrations/fx-agent/templates')).statusCode,401);
  assert.equal((await web.inject(`/api/integrations/fx-agent/templates/${id}/preview`)).statusCode,401);

  const auth = {authorization:`Bearer ${catalogToken}`};
  assert.equal((await web.inject({url:'/api/users',headers:auth})).statusCode,401);
  assert.deepEqual((await web.inject({url:'/api/integrations/fx-agent/status',headers:auth})).json(),{source:'vfx-template-library',ready:true});
  const search = await web.inject({url:'/api/integrations/fx-agent/templates?query=%E7%83%9F%E9%9B%BE&offset=2&limit=5',headers:auth});
  assert.equal(search.statusCode,200,search.body);
  assert.equal(search.json().items[0].title,'烟雾');
  assert.deepEqual(search.json().echo,{offset:'2',limit:'5'});
  const mov = await web.inject({url:`/api/integrations/fx-agent/templates/${id}/preview`,headers:auth});
  assert.equal(mov.statusCode,200);
  assert.equal(mov.body,'movdata');
  assert.equal((await web.inject({url:'/api/integrations/fx-agent/templates/invalid/preview',headers:auth})).statusCode,400);

  const bySession = await web.inject({url:'/api/integrations/fx-agent/templates?limit=3',headers:cookie(viewerToken)});
  assert.equal(bySession.statusCode,200,bySession.body);
});

test('预检本地解析，确认后只上传所选文件，分片中断后可继续',async t=>{
  const temp=await mkdtemp(path.join(tmpdir(),'vfx-upload-test-'));
  const backend=Fastify();
  const content=Buffer.alloc(33*1024*1024,0x61);
  const sources=[{path:'项目 A/test.hip',size:content.length},{path:'项目 A/test.mov',size:4},
    ...[1,2,3,4,5].map(number=>({path:'项目 A/render/fx.'+number+'.exr',size:4})),
    {path:'项目 A/abc/test.abc',size:1024*1024*1024}];
  const plan=planLocalFiles(id,{sources:['项目 A'],files:sources.map(file=>({...file,modified:123,content:null}))});
  const manifest=uploadManifest(plan,{id,title:'项目 A',preview:'test.mov',tags:[],
    paths:plan.files.filter(file=>file.keep).map(file=>file.path),selection:{sequence:'sample',abc:false}});
  assert.deepEqual(manifest.files.filter(file=>file.kind==='image').map(file=>file.path),['render/fx.1.exr','render/fx.3.exr','render/fx.5.exr']);
  assert.ok(!manifest.files.some(file=>file.path.endsWith('.abc')));
  assert.deepEqual(await readdir(temp),[]);
  let prepared:typeof plan|undefined;
  backend.post('/publish',async()=>{
    const project=prepared?.files.find(file=>file.kind==='houdini');
    assert.ok(project);
    assert.ok((await readFile(project.sourcePath)).equals(content));
    return {id};
  });
  const origin=await backend.listen({host:'127.0.0.1',port:0});
  const web=createWebServer({origin,token:'local-service',uiDirectory:'',configured:()=>true,accounts,uploadRoot:temp,
    rememberPlan:plan=>{prepared=plan;}});
  t.after(async()=>{await web.close();await backend.close();await rm(temp,{recursive:true,force:true});});
  const base=await web.listen({host:'127.0.0.1',port:0});
  const headers=cookie(adminToken);
  const start=await web.inject({method:'POST',url:'/api/uploads',headers,payload:manifest});
  assert.equal(start.statusCode,200,start.body);
  const url='/api/uploads/'+id;
  const put=(filename:string,body:Buffer,offset=0,token=adminToken)=>fetch(
    base+url+'/file?'+new URLSearchParams({path:filename,bytes:String(body.length),offset:String(offset)}),
    {method:'PUT',headers:{...cookie(token),'content-type':'application/octet-stream'},body:new Uint8Array(body)});
  assert.equal((await put('../unsafe.hip',Buffer.from('test'))).status,400);
  assert.equal((await put('项目 A/test.hip',Buffer.from('test'),0,otherAdminToken)).status,404);
  const offset=17*1024*1024;
  assert.equal((await put('项目 A/test.hip',content.subarray(0,offset))).status,200);
  const incomplete=await web.inject({url,headers});
  assert.deepEqual(incomplete.json().files['项目 A/test.hip'],{received:offset,complete:false});
  assert.equal((await web.inject({url:'/api/uploads',headers})).json()[0].received,offset);
  assert.equal((await web.inject({method:'POST',url:'/api/publish',headers,payload:{id}})).statusCode,409);
  assert.equal((await put('项目 A/test.hip',Buffer.from('test'))).status,409);
  assert.equal((await put('项目 A/test.hip',content.subarray(offset),offset)).status,200);
  for (const file of manifest.files.filter(file=>file.kind!=='houdini')) {
    assert.equal((await put(file.sourcePath,Buffer.from('test'))).status,200);
  }
  const wrongOwner=await web.inject({method:'POST',url:'/api/publish',headers:cookie(otherAdminToken),payload:{id}});
  assert.equal(wrongOwner.statusCode,404);
  const published=await web.inject({method:'POST',url:'/api/publish',headers,payload:{id}});
  assert.equal(published.statusCode,200,published.body);
  assert.deepEqual(await readdir(temp),[]);
});

test('匿名客户端只能读取已发布版本清单与对应安装包',async t=>{
  const temp = await mkdtemp(path.join(tmpdir(),'vfx-update-test-'));
  const web = createWebServer({origin:'http://127.0.0.1:1',token:'local-service',uiDirectory:'',
    configured:()=>true,accounts,updates:await realpath(temp)});
  t.after(async()=>{await web.close();await rm(temp,{recursive:true,force:true});});
  const content = Buffer.from('installer fixture');
  const release = {version:'2.0.1',bytes:content.length,sha256:createHash('sha256').update(content).digest('hex')};
  await writeFile(path.join(temp,'desktop-update.json'),JSON.stringify(release));
  assert.equal((await web.inject('/api/desktop-update')).statusCode,503);
  await writeFile(path.join(temp,'VFX-Template-Library-2.0.1-Setup.exe'),content);
  assert.deepEqual((await web.inject('/api/desktop-update')).json(),{release});
  await writeFile(path.join(temp,'desktop-update.json'),'\uFEFF'+JSON.stringify(release));
  assert.deepEqual((await web.inject('/api/desktop-update')).json(),{release});
  await writeFile(path.join(temp,'desktop-update.json'),JSON.stringify({...release,bytes:release.bytes+1}));
  const mismatch = await web.inject('/api/desktop-update');
  assert.equal(mismatch.statusCode,503);
  assert.match(mismatch.json().message,/大小.*不一致/);
  await writeFile(path.join(temp,'desktop-update.json'),'{invalid');
  assert.equal((await web.inject('/api/desktop-update')).statusCode,503);
  await writeFile(path.join(temp,'desktop-update.json'),JSON.stringify(release));

  assert.equal((await web.inject('/api/desktop-update/2.0.0')).statusCode,404);
  const download = await web.inject('/api/desktop-update/2.0.1');
  assert.equal(download.statusCode,200);
  assert.ok(download.rawPayload.equals(content));
  assert.equal((await web.inject('/api/status')).statusCode,401);
});
