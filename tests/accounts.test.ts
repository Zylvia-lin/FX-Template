import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import { Accounts } from '../src/backend/accounts';

test('最后管理员禁止删除、停用、降级，多个管理员时禁止删除自己', {
  skip:!process.env.VFX_TEST_PG_PORT,
},async()=>{
  const database='vfx_accounts_'+randomUUID().replaceAll('-','');
  const connection={host:'127.0.0.1',port:Number(process.env.VFX_TEST_PG_PORT),user:'vfx_test'};
  const admin=new pg.Client({...connection,database:'postgres'});
  await admin.connect();
  let pool:pg.Pool|undefined;
  try {
    await admin.query('CREATE DATABASE "'+database+'"');
    pool=new pg.Pool({...connection,database});
    const accounts=new Accounts(pool);
    await accounts.initialize();
    await accounts.ensureDefaultAdministrator();
    const initial=await accounts.login('admin','admin',true);
    assert.ok(initial);
    await accounts.changePassword(initial.token,'admin6');
    await assert.rejects(()=>accounts.remove('admin','admin'),/至少保留/);
    await assert.rejects(()=>accounts.write({username:'admin',role:'viewer',enabled:true},'update','admin'),/至少保留/);
    await assert.rejects(()=>accounts.write({username:'admin',role:'admin',enabled:false},'update','admin'),/至少保留/);
    await accounts.write({username:'second',password:'admin6',role:'admin',enabled:true},'create','admin');
    await assert.rejects(()=>accounts.remove('admin','admin'),/当前登录/);
    await assert.rejects(()=>accounts.remove('second','second'),/当前登录/);
    await accounts.remove('second','admin');
    const users=await accounts.list();
    assert.equal(users.length,1);
    assert.equal(users[0].username,'admin');
    assert.equal(users[0].enabled,true);
  } finally {
    await pool?.end();
    await admin.query('DROP DATABASE IF EXISTS "'+database+'"');
    await admin.end();
  }
});
