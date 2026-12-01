import { useEffect, useId, useRef, useState } from 'react';
import type { UserAccount, UserInput } from '../../shared/contracts';
import { api, desktop } from './web-api';

const message = (error:unknown) => (error instanceof Error?error.message:String(error))
  .replace(/^Error invoking remote method .*?: Error: /,'');

export function AccountMenu({user,disabled,logout}:{user:UserAccount;disabled:boolean;logout:()=>void}) {
  const [open,setOpen]=useState(false);
  const [editing,setEditing]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [current,setCurrent]=useState('');
  const [password,setPassword]=useState('');
  const [confirmation,setConfirmation]=useState('');
  const root=useRef<HTMLDivElement>(null);
  const trigger=useRef<HTMLButtonElement>(null);
  const dialog=useRef<HTMLDialogElement>(null);
  const menuId=useId();
  const titleId=useId();
  useEffect(()=>{
    if (!open) return;
    const outside=(event:PointerEvent)=>{if(!root.current?.contains(event.target as Node))setOpen(false);};
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'){setOpen(false);trigger.current?.focus();}};
    document.addEventListener('pointerdown',outside);
    document.addEventListener('keydown',escape);
    return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};
  },[open]);
  useEffect(()=>{if(editing)dialog.current?.showModal();},[editing]);
  const close=()=>{
    dialog.current?.close();setEditing(false);setCurrent('');setPassword('');setConfirmation('');setError('');
    trigger.current?.focus();
  };
  return <div className="account" ref={root}>
    <button type="button" className="avatar" ref={trigger} title={user.username} aria-label="账号"
      aria-expanded={open} aria-controls={menuId} disabled={disabled||busy} onClick={()=>{setError('');setOpen(!open);}}>
      {user.username.slice(0,1).toUpperCase()}
    </button>
    {open&&<div className="account-popover" id={menuId}>
      <div className="account-identity"><strong>{user.username}</strong><span>{user.role==='admin'?'管理员':'普通用户'}</span></div>
      <button type="button" onClick={()=>{setOpen(false);setEditing(true);}}>修改密码</button>
      <button type="button" disabled={busy} onClick={()=>{
        setBusy(true);
        void api.logout().then(logout).catch(reason=>setError(message(reason))).finally(()=>setBusy(false));
      }}>退出登录</button>
      {error&&<p role="alert" className="warning">{error}</p>}
    </div>}
    {editing&&<dialog ref={dialog} className="password-dialog" aria-labelledby={titleId} onCancel={event=>{
      if(busy){event.preventDefault();return;}event.preventDefault();close();
    }}>
      <form onSubmit={event=>{
        event.preventDefault();
        if(busy)return;
        if(password!==confirmation){setError('两次输入的密码不一致');return;}
        setBusy(true);setError('');
        void api.changePassword(password,current).then(logout).catch(reason=>setError(message(reason))).finally(()=>setBusy(false));
      }}>
        <div className="dialog-heading"><h2 id={titleId}>修改密码</h2>
          <button type="button" className="icon-button" aria-label="关闭修改密码" disabled={busy} onClick={close}>×</button></div>
        <label>当前密码<input type="password" autoComplete="current-password" required maxLength={256}
          value={current} onChange={event=>setCurrent(event.target.value)}/></label>
        <label>新密码<input type="password" autoComplete="new-password" required minLength={6} maxLength={256}
          value={password} onChange={event=>setPassword(event.target.value)}/></label>
        <label>确认新密码<input type="password" autoComplete="new-password" required minLength={6} maxLength={256}
          value={confirmation} onChange={event=>setConfirmation(event.target.value)}/></label>
        {error&&<p role="alert" className="warning">{error}</p>}
        <div className="dialog-actions"><button type="button" disabled={busy} onClick={close}>取消</button>
          <button className="primary" disabled={busy}>{busy?'正在保存…':'保存密码'}</button></div>
      </form>
    </dialog>}
  </div>;
}

export function DownloadClient({reportError,className}:{reportError:(text:string)=>void;className?:string}) {
  const [busy,setBusy]=useState(false);
  return <button type="button" className={className} disabled={busy} onClick={()=>{
    setBusy(true);
    void fetch('/api/desktop-update').then(async response=>{
      if (!response.ok) throw new Error('无法获取客户端，请联系管理员');
      const {release}=await response.json();
      if (!release) throw new Error('管理员尚未发布客户端安装包');
      const link=document.createElement('a');
      link.href='/api/desktop-update/'+encodeURIComponent(release.version);
      link.download='';
      link.click();
    }).catch(error=>reportError(message(error))).finally(()=>setBusy(false));
  }}>{busy?'正在获取客户端…':'下载客户端'}</button>;
}

export function DesktopUpdateButton({address,disabled,className,report,reportError,onBusy}:{
  address?:string;
  disabled?:boolean;
  className?:string;
  report:(text:string)=>void;
  reportError:(text:string)=>void;
  onBusy?:(busy:boolean)=>void;
}) {
  const [checking,setChecking] = useState(false);
  const client = desktop;
  if (!client) return null;
  return <button type="button" className={className} disabled={disabled||checking} onClick={()=>{
    setChecking(true);onBusy?.(true);reportError('');report('');
    void client.checkUpdate(address).then(({current,latest,installing})=>{
      if (!installing) report(latest&&latest!==current?'当前 '+current+' · 发行版本 '+latest:'当前 '+current+' · 已是最新版本');
    }).catch(reason=>reportError(message(reason))).finally(()=>{setChecking(false);onBusy?.(false);});
  }}>{checking?'正在检查或下载…':'检查更新'}</button>;
}

export function SignIn({error,onLogin}:{error:string;onLogin:(user:UserAccount)=>void}) {
  const [username,setUsername] = useState('');
  const [password,setPassword] = useState('');
  const [address,setAddress] = useState('');
  const [failure,setFailure] = useState<string>();
  const [updateStatus,setUpdateStatus] = useState('');
  const [busy,setBusy] = useState(false);
  useEffect(()=>{void desktop?.address().then(setAddress).catch(reason=>setFailure(message(reason)));},[]);
  return <main className="sign-in">
    <form className="settings content" onSubmit={event=>{
      event.preventDefault();
      if (busy) return;
      setBusy(true); setFailure('');
      void (async()=>{
        if (desktop && address!==await desktop.address()) await desktop.setAddress(address);
        const {user} = await api.login(username,password);
        onLogin(user);
      })().catch(reason=>setFailure(message(reason))).finally(()=>setBusy(false));
    }}>
      <h1>特效模板库</h1>
      {desktop&&<label>后端地址<input type="url" required value={address} onChange={event=>setAddress(event.target.value)}/></label>}
      <label>用户名<input autoComplete="username" required maxLength={40} value={username} onChange={event=>setUsername(event.target.value)}/></label>
      <label>密码<input type="password" autoComplete="current-password" required maxLength={256} value={password} onChange={event=>setPassword(event.target.value)}/></label>
      {(failure??error)&&<p className="warning" role="alert">{failure??error}</p>}
      <div className="toolbar">
        <button className="primary" disabled={busy}>登录</button>
        {!desktop&&<DownloadClient reportError={setFailure}/>}
        {desktop&&<DesktopUpdateButton address={address} disabled={busy||!address} report={setUpdateStatus}
          reportError={setFailure} onBusy={setBusy}/>}
      </div>
      {updateStatus&&<p role="status">{updateStatus}</p>}
    </form>
  </main>;
}

export function FirstPassword({complete}:{complete:()=>void}) {
  const [password,setPassword] = useState('');
  const [confirmation,setConfirmation] = useState('');
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  return <main className="sign-in">
    <form className="settings content" onSubmit={event=>{
      event.preventDefault();
      if (busy) return;
      if (password!==confirmation) {setError('两次输入的密码不一致');return;}
      setBusy(true);setError('');
      void api.changePassword(password).then(complete)
        .catch(reason=>setError(message(reason))).finally(()=>setBusy(false));
    }}>
      <h1>修改初始密码</h1>
      <p>请先设置至少 6 个字符的新密码。</p>
      <label>新密码<input type="password" autoComplete="new-password" required minLength={6} maxLength={256}
        value={password} onChange={event=>setPassword(event.target.value)}/></label>
      <label>确认新密码<input type="password" autoComplete="new-password" required minLength={6} maxLength={256}
        value={confirmation} onChange={event=>setConfirmation(event.target.value)}/></label>
      {error&&<p className="warning" role="alert">{error}</p>}
      <button className="primary" disabled={busy}>修改密码</button>
    </form>
  </main>;
}

export function UsersView({current}:{current:string}) {
  const [users,setUsers]=useState<UserAccount[]>([]);
  const [draft,setDraft]=useState<UserInput>();
  const [create,setCreate]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [saved,setSaved]=useState('');
  const administrators=users.filter(user=>user.role==='admin'&&user.enabled);
  const lastAdministrator=(user:UserAccount)=>user.role==='admin'&&user.enabled&&administrators.length===1;
  const protectedDraft=!create&&draft&&(draft.username===current||lastAdministrator(draft));
  const refresh=async()=>setUsers(await api.users());
  useEffect(()=>{void refresh().catch(reason=>setError(message(reason)));},[]);
  const perform=(operation:()=>Promise<void>)=>{
    setBusy(true);setError('');setSaved('');
    void operation().catch(reason=>setError(message(reason))).finally(()=>setBusy(false));
  };
  return <section className="content user-management">
    <div className="toolbar">
      <button type="button" className="primary" disabled={busy} onClick={()=>{
        setCreate(true);setDraft({username:'',password:'',role:'viewer',enabled:true});setSaved('');setError('');
      }}>创建用户</button>
    </div>
    {users.map(user=><div className="user-row" key={user.username}>
      <div><strong>{user.username}</strong><p className="muted">{user.role==='admin'?'管理员':'普通用户'} · {user.enabled?'已启用':'已停用'}</p></div>
      <div className="user-actions">
        <button type="button" disabled={busy} aria-label={'修改用户 '+user.username}
          onClick={()=>{setCreate(false);setDraft({...user,password:''});setError('');setSaved('');}}>修改</button>
        <button type="button" disabled={busy||user.username===current||lastAdministrator(user)}
          title={lastAdministrator(user)?'至少保留一个启用的管理员':user.username===current?'不能删除当前登录的账号':undefined}
          aria-label={'删除用户 '+user.username} onClick={()=>{
          if (!window.confirm('删除账号「'+user.username+'」？该账号将无法登录。')) return;
          perform(async()=>{
            await api.deleteUser(user.username);
            if (draft?.username===user.username) setDraft(undefined);
            setSaved('用户已删除');
            await refresh();
          });
        }}>删除</button>
      </div>
    </div>)}
    {draft&&<form className="settings user-editor" onSubmit={event=>{
      event.preventDefault();
      if (busy) return;
      perform(async()=>{
        const {password,...user}=draft;
        await api.writeUser({...user,...(password?{password}:{})},create);
        setDraft(undefined);setSaved(create?'用户已创建':'用户已修改');
        await refresh();
      });
    }}>
      <h2>{create?'创建用户':'修改用户'}</h2>
      <div className="form-grid">
        <label>用户名<input required readOnly={!create} minLength={3} maxLength={40} autoComplete="off"
          value={draft.username} onChange={event=>setDraft({...draft,username:event.target.value})}/></label>
        <label>{create?'密码':'重置密码'}<input required={create} type="password" autoComplete="new-password" minLength={6} maxLength={256}
          placeholder={create?'至少 6 个字符':'留空保留原密码'} value={draft.password}
          onChange={event=>setDraft({...draft,password:event.target.value})}/></label>
        <label>角色<select value={draft.role} disabled={busy||Boolean(protectedDraft)}
          onChange={event=>setDraft({...draft,role:event.target.value==='admin'?'admin':'viewer'})}>
          <option value="viewer">普通用户</option><option value="admin">管理员</option>
        </select></label>
        <label className="user-enabled"><input type="checkbox" checked={draft.enabled} disabled={busy||Boolean(protectedDraft)}
          onChange={event=>setDraft({...draft,enabled:event.target.checked})}/>启用账号</label>
      </div>
      <div className="toolbar user-form-actions">
        <button type="button" disabled={busy} onClick={()=>{setDraft(undefined);setError('');}}>取消</button>
        <button className="primary" type="submit" disabled={busy}>{create?'创建':'保存修改'}</button>
      </div>
    </form>}
    {error&&<p role="alert" className="warning">{error}</p>}
    {saved&&<p role="status">{saved}</p>}
  </section>;
}
