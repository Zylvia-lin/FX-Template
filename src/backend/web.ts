import { open, readFile, realpath } from 'node:fs/promises';
import { request as localRequest } from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import type { DesktopProgress, Plan, TemplateDetail, UserAccount, UserInput } from '../shared/contracts';
import type { Accounts } from './accounts';
import { installerName, validUpdate } from '../shared/desktop-update';
import { UploadError, Uploads } from './uploads';
import type { UploadManifest } from '../shared/upload';

type TemplateParams = {id:string};
const templateId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const templateRoute = (id:string) => '/templates/'+encodeURIComponent(id);

export function createWebServer(options:{
  origin:string; token:string; catalogToken?:string; uiDirectory:string; configured:()=>boolean;
  accounts:Pick<Accounts,'login'|'logout'|'session'|'list'|'write'|'remove'|'changePassword'>;
  uploadRoot?:string;
  updates?:string;
  https?:{cert:Buffer;key:Buffer};
  progress?:(id:string)=>DesktopProgress|undefined;
  rememberPlan?:(plan:Plan)=>void;
}) {
  const app = Fastify({bodyLimit:16*1024*1024,...(options.https?{https:options.https}:{})});
  const accounts = options.accounts;
  const uploads = options.uploadRoot ? new Uploads(options.uploadRoot) : undefined;
  const uploadStore = () => {
    if (!uploads) throw new UploadError('后端暂不支持素材上传',503);
    return uploads;
  };
  const owner = (request:FastifyRequest) => identities.get(request)!.username;
  const identities = new WeakMap<FastifyRequest,UserAccount>();
  const rate = new Map<string,{count:number;until:number}>();
  const cookieName = 'vfx_session';
  const readToken = (request:FastifyRequest) =>
    request.headers.cookie?.match(/(?:^|;\s*)vfx_session=([a-f0-9]{64})(?:;|$)/)?.[1];
  const sessionCookie = (request:FastifyRequest,token:string,maxAge:number) =>
    `${cookieName}=${token}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${request.protocol==='https'?'; Secure':''}`;
  const localSetup = (request:FastifyRequest) =>
    ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(request.ip) &&
    /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(request.host) &&
    !request.headers.forwarded && !request.headers['x-forwarded-for'];
  const admin = async (request:FastifyRequest,reply:FastifyReply) => {
    if (identities.get(request)?.role!=='admin') return reply.code(403).send({message:'需要管理员权限'});
  };
  const update = async (version?:string) => {
    const unavailable = (message:string):never => { throw new UploadError(message,503); };
    if (!options.updates) return unavailable('服务端未配置客户端更新目录，请设置 desktopUpdateDirectory 后重启服务');
    const manifest = path.join(options.updates,'desktop-update.json');
    let release:unknown;
    try { release = JSON.parse((await readFile(manifest,'utf8')).replace(/^\uFEFF/,'')); }
    catch (error) {
      app.log.warn({err:error},'desktop_update.manifest_failed');
      return unavailable('无法读取客户端版本清单，请检查更新目录中的 desktop-update.json 及服务账号读取权限');
    }
    if (!validUpdate(release)) return unavailable('desktop-update.json 内容无效，请使用构建生成的版本清单');
    if (version!==undefined && release.version!==version) return;
    const archive = path.join(options.updates,installerName(release.version));
    try {
      if (path.relative(archive,await realpath(archive))) return unavailable('客户端安装包路径无效');
      const file = await open(archive,'r');
      let valid = false;
      try {
        const info = await file.stat();
        valid = info.isFile() && info.size===release.bytes;
      } finally { if (!valid) await file.close(); }
      if (!valid) return unavailable('客户端安装包大小与 desktop-update.json 不一致，请同时发布同次构建生成的两个文件');
      return {release,file};
    } catch (error) {
      if (error instanceof UploadError) throw error;
      app.log.warn({err:error},'desktop_update.installer_failed');
      return unavailable('无法读取客户端安装包 '+installerName(release.version)+'，请检查文件名和服务账号读取权限');
    }
  };
  app.addContentTypeParser('application/octet-stream',(_request,stream,done)=>done(null,stream));
  if (uploads) {
    const cleanup = () => uploads.sweep().catch(error=>app.log.warn({err:error},'upload.cleanup_failed'));
    app.addHook('onReady',cleanup);
    const timer = setInterval(()=>void cleanup(),30*60*1000);
    timer.unref();
    app.addHook('onClose',async ()=>{
      clearInterval(timer);
      await uploads.close();
    });
  }
  app.addHook('onRequest',async (request,reply)=>{
    void reply.header('cache-control','no-store').header('x-content-type-options','nosniff')
      .header('content-security-policy',"frame-ancestors 'none'");
    if (!request.url.startsWith('/api/')) return;
    const route = request.routeOptions.url;
    if ((request.method==='GET'||request.method==='HEAD') &&
      (route==='/api/desktop-update'||route==='/api/desktop-update/:version')) return;
    if (!['GET','HEAD','OPTIONS'].includes(request.method)) {
      const {origin,host} = request.headers;
      if (request.headers['sec-fetch-site']==='cross-site' || origin && !['http://','https://'].some(protocol=>origin===protocol+host)) {
        return reply.code(403).send({message:'请求来源无效'});
      }
    }
    if (route==='/api/session') return;
    const isCatalogRead = (request.method==='GET'||request.method==='HEAD') && (
      route==='/api/integrations/fx-agent/status' ||
      route==='/api/integrations/fx-agent/templates' ||
      route==='/api/integrations/fx-agent/templates/:id/preview'
    );
    if (isCatalogRead && options.catalogToken && request.headers.authorization===`Bearer ${options.catalogToken}`) return;
    const user = await accounts.session(readToken(request));
    if (!user) return reply.code(401).send({message:'请登录后访问'});
    if (user.mustChangePassword && (route!=='/api/session/password' || !localSetup(request))) {
      return reply.code(403).send({message:'请在服务主机本机修改初始密码'});
    }
    identities.set(request,user);
  });
  app.addHook('preValidation',async (request,reply)=>{
    const url = request.routeOptions.url;
    if ((url?.startsWith('/api/templates/') || url==='/api/integrations/fx-agent/templates/:id/preview') &&
      !templateId.test((request.params as TemplateParams).id)) {
      return reply.code(400).send({message:'模板编号无效'});
    }
  });
  app.setErrorHandler((error:Error & {statusCode?:number},_request,reply)=>{
    if (error instanceof UploadError) {
      void reply.code(error.statusCode).send({message:error.message});
      return;
    }
    const status = error.statusCode && error.statusCode<500 ? error.statusCode : 502;
    void reply.code(status).send({message:status===502?'模板库暂时无法处理请求':'请求内容无效'});
  });

  const forward = async (request:FastifyRequest,reply:FastifyReply,route:string,body?:unknown,finishOnDisconnect=false)=>{
    const abort = new AbortController();
    reply.raw.once('close',()=>{
      if (!finishOnDisconnect && !reply.raw.writableFinished) abort.abort();
    });
    const payload = body===undefined ? undefined : JSON.stringify(body);
    const response = await new Promise<Response>((resolve,reject)=>{
      const upstream = localRequest(options.origin+route,{
        method:request.method,signal:abort.signal,
        headers:{
          authorization:'Bearer '+options.token,
          ...(payload===undefined?{}:{'content-type':'application/json','content-length':Buffer.byteLength(payload)}),
          ...(request.headers.range ? {range:request.headers.range} : {}),
        },
      },incoming=>{
        const headers = new Headers();
        for (const [name,value] of Object.entries(incoming.headers)) {
          if (typeof value==='string') headers.set(name,value);
        }
        const status = incoming.statusCode??502;
        const empty = request.method==='HEAD'||[204,205,304].includes(status);
        if (empty) incoming.resume();
        resolve(new Response(empty?null:Readable.toWeb(incoming) as unknown as globalThis.ReadableStream<Uint8Array>,{status,headers}));
      });
      upstream.once('error',reject);
      upstream.end(payload);
    });
    if (!response.ok && response.status!==416) {
      const status = response.status>=500 ? 502 : response.status;
      const body = status<500 ? await response.json().catch(()=>undefined) : undefined;
      if (!response.bodyUsed) await response.body?.cancel();
      void reply.code(status).send({message:body?.message??(status===400?'操作未完成，请检查输入或刷新模板列表':'模板库请求失败')});
      return;
    }
    return response;
  };
  const send = async (request:FastifyRequest,reply:FastifyReply,route:string,body?:unknown,filename?:string)=>{
    const response = await forward(request,reply,route,body);
    if (!response) return reply;
    for (const name of ['accept-ranges','content-range','content-length','content-type']) {
      const value = response.headers.get(name);
      if (value) void reply.header(name,value);
    }
    if (filename && response.ok) void reply.header('content-disposition',`attachment; filename="${filename}"`);
    return reply.code(response.status).send(response.body ?
      Readable.fromWeb(response.body as ReadableStream<Uint8Array>) : undefined);
  };

  app.get('/',async (_request,reply)=>
    reply.type('text/html; charset=utf-8').send(await readFile(path.join(options.uiDirectory,'index.html'))));
  app.get<{Params:{file:string}}>('/assets/:file',async (request,reply)=>{
    const {file} = request.params;
    if (!/^[a-zA-Z0-9_-]+\.(?:js|css)$/.test(file)) return reply.code(404).send();
    const content = await readFile(path.join(options.uiDirectory,'assets',file)).catch((error:NodeJS.ErrnoException)=>{
      if (error.code!=='ENOENT') throw error;
    });
    if (!content) return reply.code(404).send();
    return reply.type(file.endsWith('.js')?'text/javascript':'text/css').send(content);
  });
  app.get('/api/status',async ()=>({configured:options.configured()}));
  app.get('/api/integrations/fx-agent/status',async (request,reply)=>
    send(request,reply,'/integrations/fx-agent/status'));
  app.get<{Querystring:{query?:string;offset?:string;limit?:string}}>('/api/integrations/fx-agent/templates',async (request,reply)=>{
    const params = new URLSearchParams();
    if (request.query.query!==undefined) params.set('query',request.query.query);
    if (request.query.offset!==undefined) params.set('offset',request.query.offset);
    if (request.query.limit!==undefined) params.set('limit',request.query.limit);
    const qs = params.toString();
    return send(request,reply,'/integrations/fx-agent/templates'+(qs?'?'+qs:''));
  });
  app.get<{Params:TemplateParams}>('/api/integrations/fx-agent/templates/:id/preview',{exposeHeadRoute:false},async (request,reply)=>
    send(request,reply,templateRoute(request.params.id)+'/preview'));
  app.get('/api/desktop-update',async ()=>{
    const available = await update();
    await available?.file.close();
    return {release:available?.release??null};
  });
  app.get<{Params:{version:string}}>('/api/desktop-update/:version',{exposeHeadRoute:false},async (request,reply)=>{
    const available = await update(request.params.version);
    if (!available) return reply.code(404).send({message:'该版本安装包暂不可下载'});
    const {release,file} = available;
    return reply.type('application/octet-stream').header('content-length',release.bytes)
      .header('content-disposition',`attachment; filename="${installerName(release.version)}"`)
      .send(file.createReadStream());
  });
  app.post<{Body:{search:string;tags:string[];mode:'all'|'any';trashed?:boolean;page?:number}}>('/api/library',async (request,reply)=>{
    const {search,tags,mode,page,trashed} = request.body??{};
    if (trashed && identities.get(request)?.role!=='admin') return admin(request,reply);
    return send(request,reply,'/library',{search,tags,mode,page,trashed});
  });
  app.get<{Params:TemplateParams}>('/api/templates/:id',async (request,reply)=>{
    const response = await forward(request,reply,templateRoute(request.params.id));
    if (!response) return reply;
    const detail = await response.json() as TemplateDetail;
    detail.manifest = detail.manifest.map(({path,bytes,sha256,kind,entries})=>({
      path,bytes,sha256,kind,
      entries:entries?.map(({path,bytes,sha256,kind})=>({path,bytes,sha256,kind})),
    }));
    return detail;
  });
  app.get<{Params:TemplateParams}>('/api/templates/:id/preview',{exposeHeadRoute:false},async (request,reply)=>
    send(request,reply,templateRoute(request.params.id)+'/preview'));
  app.get<{Params:TemplateParams;Querystring:{mode?:string}}>('/api/templates/:id/package',{exposeHeadRoute:false},async (request,reply)=>{
    const {id} = request.params;
    const {mode} = request.query;
    if (mode!=='slim'&&mode!=='full') {
      return reply.code(400).send({message:'导出类型无效'});
    }
    return send(request,reply,templateRoute(id)+'/package?mode='+mode,undefined,`template-${id}-${mode}.zip`);
  });
  app.get('/api/session',async request=>({user:await accounts.session(readToken(request))??null}));
  app.post<{Body:{username:string;password:string}}>('/api/session',async (request,reply)=>{
    const now = Date.now();
    if (rate.size>=2048) for (const [ip,attempts] of rate) if (attempts.until<=now) rate.delete(ip);
    const previous = rate.get(request.ip);
    if (!previous && rate.size>=2048 || previous && previous.until>now && previous.count>=15) {
      return reply.code(429).send({message:'登录尝试过多，请稍后重试'});
    }
    const attempts = previous && previous.until>now ? previous : {count:0,until:now+60_000};
    attempts.count++;
    rate.set(request.ip,attempts);
    const token = readToken(request);
    const session = await accounts.login(request.body?.username,request.body?.password,localSetup(request));
    if (!session) return reply.code(401).send({message:'账号或密码错误'});
    await accounts.logout(token);
    return reply.header('set-cookie',sessionCookie(request,session.token,session.maxAge)).send({user:session.user});
  });
  app.delete('/api/session',async (request,reply)=>{
    await accounts.logout(readToken(request));
    return reply.header('set-cookie',sessionCookie(request,'',0)).send({ok:true});
  });
  app.put<{Body:{password:string;currentPassword?:string}}>('/api/session/password',async (request,reply)=>{
    try {
      const changed = await accounts.changePassword(readToken(request)!,request.body?.password,request.body?.currentPassword);
      if (!changed) return reply.code(401).send({message:'登录已失效，请重新登录'});
      return reply.header('set-cookie',sessionCookie(request,'',0)).send({ok:true});
    } catch (error) {
      return reply.code(400).send({message:(error as Error).message});
    }
  });
  app.get('/api/users',{preHandler:admin},()=>accounts.list());
  app.delete<{Params:{username:string}}>('/api/users/:username',{preHandler:admin},async(request,reply)=>{
    try {
      await accounts.remove(request.params.username,owner(request));
      return {ok:true};
    } catch(error) {return reply.code(400).send({message:(error as Error).message});}
  });
  for (const [method,mode] of [['POST','create'],['PUT','update']] as const) {
    app.route<{Body:UserInput}>({method,url:'/api/users',preHandler:admin,async handler(request,reply) {
      try { return await accounts.write(request.body,mode,identities.get(request)!.username); }
      catch (error) {
        return reply.code(400).send({message:(error as Error).message});
      }
    }});
  }
  app.get('/api/uploads',{preHandler:admin},request=>uploadStore().pending(owner(request)));
  app.post<{Body:UploadManifest}>('/api/uploads',{onRequest:admin,bodyLimit:64*1024*1024},request=>
    uploadStore().begin(owner(request),request.body));
  app.get<{Params:TemplateParams}>('/api/uploads/:id',{preHandler:admin},request=>
    uploadStore().status(owner(request),request.params.id));
  app.put<{Params:TemplateParams;Querystring:{path:string;offset:string;bytes:string};Body:Readable}>(
    '/api/uploads/:id/file',{preHandler:admin},async (request,reply)=>{
      const {path,offset,bytes}=request.query;
      const body=request.body instanceof Readable ? request.body : bytes==='0' ? Readable.from([]) : undefined;
      if (request.headers['content-type']!=='application/octet-stream' || !body ||
        !/^\d{1,16}$/.test(offset) || !/^\d{1,16}$/.test(bytes)) {
        return reply.code(400).send({message:'上传文件格式或大小无效'});
      }
      await uploadStore().write(owner(request),request.params.id,path,Number(offset),Number(bytes),body);
      return {ok:true};
    });
  app.delete<{Params:TemplateParams}>('/api/uploads/:id',{preHandler:admin},async request=>{
    await uploadStore().discard(owner(request),request.params.id);
    return {ok:true};
  });
  app.post<{Body:{id:string}}>('/api/publish',{preHandler:admin},async (request,reply)=>{
    const {id}=request.body??{};
    const uploader=uploadStore();
    const username=owner(request);
    const {plan,input,release}=await uploader.publish(username,id);
    let published=false;
    try {
      if (!options.rememberPlan) throw new UploadError('素材库暂不可用',503);
      options.rememberPlan(plan);
      const response=await forward(request,reply,'/publish',input,true);
      if (!response) return reply;
      const result=await response.json();
      published=true;
      return result;
    } finally {
      release();
      if (published) await uploader.finish(username,id).catch(error=>app.log.warn({err:error},'upload.cleanup_failed'));
    }
  });
  app.get<{Params:TemplateParams}>('/api/progress/:id',{preHandler:admin},async request=>
    ({progress:options.progress?.(request.params.id)??null}));
  app.route({
    method:['GET','POST'],url:'/api/tools/compress-storage',preHandler:admin,
    handler:(_request,reply)=>reply.code(410).send({message:'压缩功能已移除'}),
  });
  app.post('/api/backup',{preHandler:admin},(request,reply)=>send(request,reply,'/backup'));
  app.delete<{Params:TemplateParams}>('/api/templates/:id',{preHandler:admin},(request,reply)=>send(request,reply,templateRoute(request.params.id)));
  app.post<{Params:TemplateParams}>('/api/templates/:id/restore',{preHandler:admin},(request,reply)=>
    send(request,reply,templateRoute(request.params.id)+'/restore'));
  for (const field of ['title','tags','description'] as const) {
    app.put<{Params:TemplateParams}>(`/api/templates/:id/${field}`,{preHandler:admin},(request,reply)=>
      send(request,reply,templateRoute(request.params.id)+'/'+field,request.body));
  }
  return app;
}
