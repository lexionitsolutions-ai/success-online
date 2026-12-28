import {createServer} from 'node:http';
import {existsSync,mkdirSync} from 'node:fs';
import {CASH_SALES_ID} from '../cash-payments.js';
import {testPort} from './test-port.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {confirmTestReceiver} from './payment-fixture.js';
import '../public/intake-rules.js';

test('Customer account, enquiry and counter register',{timeout:180000},async()=>{
  const root=mkdtempSync(join(tmpdir(),'service-lifecycle-')),port=await testPort(),origin=`http://localhost:${port}`;
  let code;
  const sms=createServer(async(req,res)=>{let data='';for await(const chunk of req)data+=chunk;code=JSON.parse(data).code;res.end('ok');});
  await new Promise(resolve=>sms.listen(0,'127.0.0.1',resolve));
  const child=spawn(process.execPath,['server.js'],{env:{...process.env,CUSTOMER_SMS_URL:'http://127.0.0.1:'+sms.address().port,NODE_ENV:'test',VERCEL:'',DATABASE_URL:'',SUPABASE_URL:'',SUPABASE_SECRET_KEY:'',PORT:String(port),DATABASE_PATH:join(root,'test.sqlite'),STORAGE_PATH:join(root,'files'),SHEETS_MODE:'demo',TEST_PRICING_MODE:'true',SESSION_SECRET:'isolated-full-lifecycle-secret-32-characters',APP_ORIGIN:origin},stdio:['ignore','pipe','pipe']});
  let errors='';child.stderr.on('data',d=>errors+=d);
  try {
    await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error(errors || 'Startup timed out')),15000);child.stdout.on('data',d=>{if(String(d).includes('running')){clearTimeout(timer);resolve();}});child.on('exit',()=>{clearTimeout(timer);reject(Error(errors));});});
    async function request(path,{cookie,body,method=body?'POST':'GET'}={}) {const response=await fetch(origin+path,{method,headers:{'content-type':'application/json',...(cookie?{cookie}:{})},body:body?JSON.stringify(body):undefined});return {response,status:response.status,data:await response.json().catch(()=>({}))};}
    async function ok(path,options) {const r=await request(path,options);assert.ok(r.response.ok,`${path}: ${r.status} ${JSON.stringify(r.data)}`);return r.data;}
    async function login(username) {const r=await request('/api/login',{body:{username,password:'Demo@12345'}});assert.equal(r.status,200);return {cookie:r.response.headers.get('set-cookie').split(';')[0],user:r.data.user};}
    const sql=new DatabaseSync(join(root,'test.sqlite'));
    sql.prepare("UPDATE users SET id=? WHERE username='sales02'").run(CASH_SALES_ID);
    sql.close();
    const {cookie:sales,user:salesUser}=await login('sales01'),{cookie:office}=await login('backoffice01'),{cookie:admin}=await login('admin01');
    await confirmTestReceiver(request,admin);
    const services=(await ok('/api/services',{cookie:sales})).services;
    const branch=(await login('sales02')).cookie;

    const cookieOf=r=>r.response.headers.get('set-cookie').split(';')[0];
    const guest=cookieOf(await request('/api/public/session',{body:{}}));
    const mobile='9876500001',password='Synthetic!123',name='Test Owner';
    await ok('/api/customer/challenge',{body:{mobile}});
    const profile={mobile,password,confirmPassword:password,name,address:'Test Street',occupation:'Job'};
    assert.equal((await request('/api/customer/register',{cookie:admin,body:{mobile,name,password:'Short12',confirmPassword:'Short12'}})).status,400);
    assert.equal((await request('/api/customer/register',{body:{mobile,name}})).status,400);
    assert.equal((await request('/api/customer/register',{body:{...profile,confirmPassword:'different'}})).status,400);
    assert.equal((await request('/api/customer/register',{body:{...profile,code:'000000'}})).status,400);
    const registered=await request('/api/customer/register',{cookie:guest,body:{...profile,code}});
    assert.equal(registered.status,200,JSON.stringify(registered.data));
    const cookie=cookieOf(registered);
    assert.equal((await ok('/api/me',{cookie})).user.profile.mobile,mobile);
    assert.ok(!(await request('/api/me',{cookie:guest})).data.user);
    assert.equal((await request('/api/customer/login',{body:{mobile,password:'wrong'}})).status,401);
    const again=cookieOf(await request('/api/customer/login',{body:{mobile,password}}));
    const body={customer:{name,mobile},variantId:'var_other',clientRequestId:crypto.randomUUID(),enquiry:'Custom work',consent:true};
    const record=(await ok('/api/cases',{cookie,body})).case;
    const directory='/api/admin/independent-customers';
    for(const actor of [sales,office,cookie])assert.equal((await request(directory,{cookie:actor})).status,403);
    const client=(await ok(directory,{cookie:admin})).customers.find(c=>c.mobile===mobile);
    assert.equal(client.name,name);
    assert.equal(client.requests[0].id,record.id);
    assert.ok(!JSON.stringify(client).includes(password));
    const path='/api/cases/'+record.id;
    assert.equal((await ok(path,{cookie:again})).case.quote.custom,true);
    assert.equal((await ok('/api/cases',{cookie,body})).case.id,record.id);
    const stranger=cookieOf(await request('/api/public/session',{body:{}}));
    assert.ok((await request(path,{cookie:stranger})).status>=400);
    const quote=amount=>ok(path+'/enquiry',{cookie:admin,body:{action:'quote',amount,note:'Requested work'}});
    await ok(path+'/enquiry',{cookie:admin,body:{action:'requirements',note:'Photo\nIdentity'}});
    const pdf=Buffer.from('%PDF-1.4\nTest\n%%EOF');
    const evidence=(await ok(path+'/documents',{cookie,body:{docType:'Photo',fileName:'proof.pdf',mimeType:'application/pdf',size:pdf.length,content:pdf.toString('base64')}})).documentId;
    const mapping={action:'map',note:'Checked',labels:['Identity'],sourceId:evidence};
    assert.ok((await request(path+'/enquiry',{cookie,body:mapping})).status>=400);
    await ok(path+'/enquiry',{cookie:admin,body:mapping});
    assert.equal((await ok(path,{cookie})).case.document_state,'complete');
    await quote(50000);
    const version=(await ok(path,{cookie})).case.quote.version;
    await quote(60000);
    assert.equal((await request(path+'/enquiry',{cookie,body:{action:'accept',version}})).status,409);
    const revised=(await ok(path,{cookie})).case.quote;
    await ok(path+'/enquiry',{cookie,body:{action:'accept',version:revised.version}});
    assert.equal((await ok(path,{cookie})).case.payment.amount,60000);
    const visit={requestId:crypto.randomUUID(),version:0,items:['Print','Copy','Scan'].map(work=>({work,amount:15000})),collect:30000,mode:'Cash',name,mobile,worker:'Tester',date:'2026-12-27',documents:'Received',status:'Open'};
    assert.equal((await request('/api/visits',{cookie:sales,body:visit})).status,403);
    for(let i=0;i<2;i++)await ok('/api/visits',{cookie:branch,body:visit});
    const {visits}=await ok('/api/visits',{cookie:branch});
    assert.equal(visits.length,1);assert.equal(visits[0].history.length,1);assert.equal(visits[0].total-visits[0].paid,15000);
    const update={...visit,id:visits[0].id,requestId:crypto.randomUUID(),collect:15000,status:'Delivered'};
    assert.equal((await request('/api/visits',{cookie:branch,body:update})).status,409);
    await ok('/api/visits',{cookie:branch,body:{...update,version:1}});
  }finally{child.kill();sms.close();}
});
