import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type pg from 'pg';
import type { UserAccount, UserInput } from '../shared/contracts';

const derive = promisify(scrypt);
const sessionAge = 12*60*60;
const tokenHash = (token:string) => createHash('sha256').update(token).digest('hex');
const accountFields = 'username, role, enabled, must_change_password AS "mustChangePassword"';
const usernamePattern = /^[a-z0-9][a-z0-9_.-]{2,39}$/;
const schema = `
  CREATE TABLE IF NOT EXISTS vfx_users (
    username text PRIMARY KEY, role text NOT NULL CHECK (role IN ('admin','viewer')),
    enabled boolean NOT NULL, salt text NOT NULL, digest text NOT NULL
  );
  ALTER TABLE vfx_users ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false;
  CREATE TABLE IF NOT EXISTS vfx_sessions (
    token_hash text PRIMARY KEY, username text NOT NULL REFERENCES vfx_users(username) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
  );
  CREATE INDEX IF NOT EXISTS vfx_sessions_username_idx ON vfx_sessions(username);
`;

async function credentials(password:string,initial=false) {
  if (typeof password!=='string' || !initial && password.length<6 || password.length>256) throw new Error('密码长度必须为 6 至 256 个字符');
  const salt = randomBytes(16).toString('hex');
  return {salt,digest:(await derive(password,salt,64) as Buffer).toString('hex')};
}

export class Accounts {
  constructor(private pool:pg.Pool) {}

  async initialize() { await this.pool.query(schema); }

  async ensureDefaultAdministrator() {
    const {rowCount} = await this.pool.query('SELECT 1 FROM vfx_users LIMIT 1');
    if (rowCount) return;
    const {salt,digest} = await credentials('admin',true);
    await this.pool.query(`INSERT INTO vfx_users(username,role,enabled,salt,digest,must_change_password)
      SELECT 'admin','admin',true,$1,$2,true WHERE NOT EXISTS(SELECT 1 FROM vfx_users) ON CONFLICT DO NOTHING`,[salt,digest]);
  }

  async login(username:string,password:string,allowInitial:boolean) {
    if (typeof username!=='string' || typeof password!=='string' || password.length>256) return;
    const {rows:[user]} = await this.pool.query<UserAccount & {salt:string;digest:string}>(
      `SELECT ${accountFields},salt,digest FROM vfx_users WHERE username=$1`,[username.trim().toLowerCase()]);
    const hash = await derive(password,user?.salt??'vfx-invalid-login',64) as Buffer;
    if (!user?.enabled || user.mustChangePassword && !allowInitial || !timingSafeEqual(hash,Buffer.from(user.digest,'hex'))) return;
    const token = randomBytes(32).toString('hex');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const {rowCount} = await client.query(
        'SELECT username FROM vfx_users WHERE username=$1 AND enabled AND digest=$2 AND role=$3 FOR SHARE',
        [user.username,user.digest,user.role]);
      if (!rowCount) { await client.query('ROLLBACK'); return; }
      await client.query('DELETE FROM vfx_sessions WHERE expires_at<=now()');
      await client.query("INSERT INTO vfx_sessions VALUES ($1,$2,now()+$3*interval '1 second')",
        [tokenHash(token),user.username,sessionAge]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
    return {token,maxAge:sessionAge,user:{username:user.username,role:user.role,enabled:user.enabled,
      mustChangePassword:user.mustChangePassword}};
  }

  async session(token:string|undefined) {
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return;
    const {rows:[user]} = await this.pool.query<UserAccount>(
      `SELECT ${accountFields} FROM vfx_sessions s JOIN vfx_users u USING(username)
       WHERE s.token_hash=$1 AND s.expires_at>now() AND u.enabled`,[tokenHash(token)]);
    return user;
  }

  async logout(token:string|undefined) {
    if (token && /^[a-f0-9]{64}$/.test(token)) await this.pool.query('DELETE FROM vfx_sessions WHERE token_hash=$1',[tokenHash(token)]);
  }

  async list() {
    return (await this.pool.query<UserAccount>(`SELECT ${accountFields} FROM vfx_users ORDER BY username`)).rows;
  }

  async remove(username:string,actor:string) {
    if (!usernamePattern.test(username)) throw new Error('用户名无效');
    const client=await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('LOCK TABLE vfx_users IN SHARE ROW EXCLUSIVE MODE');
      const {rows}=await client.query<UserAccount>(`SELECT ${accountFields} FROM vfx_users`);
      if (!rows.some(user=>user.username===actor&&user.enabled&&user.role==='admin'&&!user.mustChangePassword)) {
        throw new Error('当前账号已无管理权限');
      }
      const user=rows.find(user=>user.username===username);
      if (!user) throw new Error('找不到账号');
      if (user.enabled&&user.role==='admin'&&!rows.some(other=>other.username!==username&&other.role==='admin'&&other.enabled)) {
        throw new Error('至少保留一个启用的管理员');
      }
      if (username===actor) throw new Error('不能删除当前登录的账号');
      await client.query('DELETE FROM vfx_users WHERE username=$1',[username]);
      await client.query('COMMIT');
    } catch(error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {client.release();}
  }

  async changePassword(token:string,password:string,currentPassword?:string) {
    if (!/^[a-f0-9]{64}$/.test(token)) return false;
    const hash = tokenHash(token);
    const {salt,digest} = await credentials(password);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const {rows:[user]} = await client.query<{username:string;must_change_password:boolean;salt:string;digest:string}>(`
        SELECT u.username,u.must_change_password,u.salt,u.digest FROM vfx_sessions s JOIN vfx_users u USING(username)
        WHERE s.token_hash=$1 AND s.expires_at>now() AND u.enabled FOR UPDATE OF u`,[hash]);
      if (!user) { await client.query('ROLLBACK'); return false; }
      if (!user.must_change_password) {
        if (typeof currentPassword!=='string'||currentPassword.length>256) throw new Error('请输入当前密码');
        const previous=await derive(currentPassword,user.salt,64) as Buffer;
        if (!timingSafeEqual(previous,Buffer.from(user.digest,'hex'))) throw new Error('当前密码错误');
      }
      const {rowCount} = await client.query('SELECT 1 FROM vfx_sessions WHERE token_hash=$1 AND expires_at>now()',[hash]);
      if (!rowCount) { await client.query('ROLLBACK'); return false; }
      await client.query('UPDATE vfx_users SET salt=$2,digest=$3,must_change_password=false WHERE username=$1',
        [user.username,salt,digest]);
      await client.query('DELETE FROM vfx_sessions WHERE username=$1',[user.username]);
      await client.query('COMMIT');
      return true;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async write(input:UserInput,mode:'create'|'update',actor:string) {
    const username = typeof input?.username==='string' ? input.username.trim().toLowerCase() : '';
    if (!usernamePattern.test(username)) throw new Error('用户名需为 3 至 40 个小写字母、数字或 . _ -');
    if (!['admin','viewer'].includes(input.role) || typeof input.enabled!=='boolean') throw new Error('用户角色或状态无效');
    const password = input.password!==undefined || mode!=='update' ? await credentials(input.password!) : undefined;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('LOCK TABLE vfx_users IN SHARE ROW EXCLUSIVE MODE');
      const actorAccount = await client.query("SELECT 1 FROM vfx_users WHERE username=$1 AND enabled AND role='admin' AND NOT must_change_password",[actor]);
      if (!actorAccount.rowCount) throw new Error('当前账号已无管理权限');
      if (mode==='update') {
        const {rows:[current]} = await client.query<UserAccount>(`SELECT ${accountFields} FROM vfx_users WHERE username=$1`,[username]);
        if (!current) throw new Error('找不到账号');
        if (current.enabled && current.role==='admin' && (!input.enabled || input.role!=='admin')) {
          const {rowCount} = await client.query("SELECT 1 FROM vfx_users WHERE username<>$1 AND enabled AND role='admin' LIMIT 1",[username]);
          if (!rowCount) throw new Error('至少保留一个启用的管理员');
        }
        await client.query(
          'UPDATE vfx_users SET role=$2,enabled=$3,salt=COALESCE($4,salt),digest=COALESCE($5,digest),must_change_password=must_change_password AND $5 IS NULL WHERE username=$1',
          [username,input.role,input.enabled,password?.salt,password?.digest]);
        if (password || current.role!==input.role || current.enabled!==input.enabled) {
          await client.query('DELETE FROM vfx_sessions WHERE username=$1',[username]);
        }
      } else {
        const {rowCount} = await client.query('INSERT INTO vfx_users(username,role,enabled,salt,digest) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
          [username,input.role,input.enabled,password!.salt,password!.digest]);
        if (!rowCount) throw new Error('用户名已存在');
      }
      await client.query('COMMIT');
      return {username,role:input.role,enabled:input.enabled};
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }
}
