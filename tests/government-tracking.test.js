import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AsyncLocalStorage} from 'node:async_hooks';
import {PGlite} from '@electric-sql/pglite';
import {createDatabase,postgresQuery} from '../database.js';
import {publicCaseDetails} from '../pf-credentials.js';
import {serviceCatalog} from '../service-catalog.js';
import {governmentServiceCatalog,governmentService} from '../government-tracking-services.js';
import {GOVERNMENT_TRACKING_KEY as key,validateTracking,publicTracking,fetchGovernmentStatus,parsePassportStatus,parseGazetteStatus,parseAapleStatus,createGovernmentTracking} from '../government-tracking.js';

const passport={provider:'passport',fileNumber:'BN1234567890123',dateOfBirth:'1990-02-15',enabled:true};
const gazette={provider:'gazette',service:'Change in Name',applicantId:'APP123',registrationNumber:'REG456',enabled:true};
const passportResponse=status=>({requestResponseMap:{applicationStatus:[{FILE_NO:passport.fileNumber,STATUS_MESSAGE:status}]},actionErrors:[],fieldErrors:{}});
const form=(state='one',selected=false)=>`<form method="post" action="CitizenApplicationStatus.aspx"><input type="hidden" name="__VIEWSTATE" value="${state}"><table><tr><td>Select Services</td><td><select name="ctl00$ddlService" onchange="__doPostBack('ctl00$ddlService','')"><option value="0">Select</option><option value="7" ${selected?'selected':''}>Change in Name</option></select></td></tr><tr><td>Applicant ID</td><td><input name="ctl00$txtApplicantID"></td></tr><tr><td>Registration Number</td><td><input name="ctl00$txtRegistrationNumber"></td></tr></table><input name="ctl00$btnSearch" type="submit" value="Check Status"></form>`;
const result=status=>`<table><tr><th>Applicant ID</th><th>Registration Number</th><th>Application Status</th></tr><tr><td>APP123</td><td>REG456</td><td>${status}</td></tr></table>`;

test('tracking validates receipt identifiers and dates and keeps private inputs out of case details',()=>{
  assert.deepEqual(validateTracking('passport',passport),passport);
  assert.deepEqual(validateTracking('gazette',gazette),gazette);
  for(const input of [{...passport,fileNumber:'26-12345'},{...passport,dateOfBirth:'2025-02-30'},{...passport,dateOfBirth:'2999-01-01'},{...passport,enabled:'false'}])assert.throws(()=>validateTracking('passport',input));
  assert.throws(()=>validateTracking('gazette',{...gazette,registrationNumber:'<script>'}));
  assert.throws(()=>validateTracking('pan',passport));
  assert.throws(()=>validateTracking('passport',null),{code:'invalid'});
  assert.equal(publicCaseDetails({Name:'Client',[key]:passport})[key],undefined);
  assert.equal(publicTracking(passport).dateOfBirth,undefined);
  assert.equal(publicTracking(passport,true).dateOfBirth,passport.dateOfBirth);
});

test('Passport uses the observed official request and accepts only a matching file response',async()=>{
  const requests=[];
  const status=await fetchGovernmentStatus(passport,{fetchImpl:async(url,options)=>{requests.push({url,options});return new Response(JSON.stringify(passportResponse('Police verification pending')));}});
  assert.equal(status,'Police verification pending');
  assert.equal(requests[0].url,'https://api1.passportindia.gov.in/v1/online/trackStatusForFileNo');
  assert.deepEqual(JSON.parse(requests[0].options.body),{requestResponseMap:{fileNo:passport.fileNumber,applDob:'15/02/1990',optStatus:'Application_Status'}});
  assert.equal(requests[0].options.redirect,'manual');
  const mismatch=passportResponse('Granted');mismatch.requestResponseMap.applicationStatus[0].FILE_NO='BN9999999999999';
  assert.throws(()=>parsePassportStatus(mismatch,passport.fileNumber),{code:'identity_mismatch'});
  assert.throws(()=>parsePassportStatus({actionErrors:['Invalid file number']},passport.fileNumber),{code:'not_found'});
  assert.throws(()=>parsePassportStatus({requestResponseMap:{redirect_URL:'https://other.example'}},passport.fileNumber),{code:'manual_required'});
  assert.throws(()=>parsePassportStatus(passportResponse({unexpected:true}),passport.fileNumber),{code:'portal_changed'});
});

test('Gazette preserves ASP.NET form state and session across service postback and lookup',async()=>{
  const calls=[];
  const status=await fetchGovernmentStatus(gazette,{fetchImpl:async(url,options)=>{
    calls.push({url,options});
    if(calls.length===1)return new Response(form(),{headers:{'set-cookie':'ASP.NET_SessionId=test-session; Path=/; Secure'}});
    if(calls.length===2)return new Response(form('two',true));
    return new Response(result('Published'));
  }});
  assert.equal(status,'Published');assert.equal(calls.length,3);
  const postback=new URLSearchParams(calls[1].options.body),submitted=new URLSearchParams(calls[2].options.body);
  assert.equal(postback.get('__EVENTTARGET'),'ctl00$ddlService');
  assert.equal(postback.get('ctl00$btnSearch'),null);
  assert.equal(submitted.get('__VIEWSTATE'),'two');
  assert.equal(submitted.get('ctl00$ddlService'),'7');
  assert.equal(submitted.get('ctl00$txtApplicantID'),'APP123');
  assert.equal(submitted.get('ctl00$txtRegistrationNumber'),'REG456');
  assert.equal(calls[2].options.headers.cookie,'ASP.NET_SessionId=test-session');
  assert.throws(()=>parseGazetteStatus(result('Published').replace('REG456','REG999'),gazette),{code:'identity_mismatch'});
  assert.throws(()=>parseGazetteStatus('<h1>Check Application Status</h1>'+form(),gazette),{code:'portal_changed'});
  assert.throws(()=>parseGazetteStatus('<span id="lblStatus">No records found</span>',gazette),{code:'not_found'});
});

test('connectors stop at CAPTCHA, access restrictions, unsafe form actions and unavailable portals',async()=>{
  let requests=0;
  await assert.rejects(fetchGovernmentStatus(gazette,{fetchImpl:async()=>{requests++;return new Response(form()+'<input name="txtCaptcha">');}}),{code:'manual_required'});
  assert.equal(requests,1);
  await assert.rejects(fetchGovernmentStatus(passport,{fetchImpl:async()=>new Response('',{status:429})}),{code:'manual_required'});
  await assert.rejects(fetchGovernmentStatus(gazette,{fetchImpl:async()=>new Response(form().replace('action="CitizenApplicationStatus.aspx"','action="https://attacker.example/collect"'))}),{code:'portal_changed'});
  await assert.rejects(fetchGovernmentStatus(passport,{fetchImpl:async()=>{throw Error('private diagnostic with DOB');}}),error=>error.code==='unavailable'&&!error.message.includes('DOB'));
});

async function fixture(lookup=async()=> 'Under review') {
  process.env.DATABASE_URL='';process.env.VERCEL='';process.env.DATABASE_PATH=join(mkdtempSync(join(tmpdir(),'government-tracking-')),'test.sqlite');
  const db=createDatabase();
  await db.exec(`CREATE TABLE services(id TEXT PRIMARY KEY,slug TEXT);CREATE TABLE cases(id TEXT PRIMARY KEY,ref TEXT,service_id TEXT,status TEXT,sales_user_id TEXT,backoffice_user_id TEXT,details_json TEXT,updated_at TEXT);CREATE TABLE notifications(id TEXT,user_id TEXT,title TEXT,body TEXT,read_at TEXT,created_at TEXT);CREATE TABLE audit_logs(id TEXT,actor_id TEXT,action TEXT,type TEXT,entity_id TEXT,reason TEXT,created_at TEXT);INSERT INTO services VALUES ('p','passport'),('g','gazette'),('n','pan');INSERT INTO cases VALUES ('p1','REF1','p','Under Government Review','sales','office','{"unrelated":"keep"}','2026-01-01'),('g1','REF2','g','Under Government Review','sales','office','{}','2026-01-01'),('n1','REF3','n','Assigned','sales','office','{}','2026-01-01');`);
  let time=new Date('2026-11-30T00:00:00Z');
  const response=(res,status,data)=>{res.status=status;res.data=data;};
  const tracker=createGovernmentTracking({db,lookup,clock:()=>time,requireUser:async req=>req.user,canSee:(user,c)=>user.role!=='sales'||c.sales_user_id===user.id,staffCanReadCase:async()=>true,body:async req=>req.body,send:response,caseDetailData:async c=>({case:c})});
  return {db,tracker,tick:ms=>{time=new Date(time.getTime()+ms);},state:async(id='p1')=>JSON.parse((await db.one('SELECT * FROM cases WHERE id=$id',{$id:id})).details_json)[key]};
}
const office={id:'office',role:'backoffice'},admin={id:'admin',role:'admin'};

test('tracking stores only authorized settings and preserves internal workflow and unrelated details',async()=>{
  const {db,tracker,state}=await fixture();
  for(const user of [{id:'sales',role:'sales'},{id:'other',role:'backoffice'}])await assert.rejects(tracker.save('p1',user,passport),{status:403});
  await assert.rejects(tracker.save('n1',admin,passport),{code:'invalid'});
  await tracker.save('p1',office,passport);
  await assert.rejects(tracker.save('p1',office,passport),{code:'conflict'});
  const stored=await state();assert.ok(stored.revision);
  await tracker.check('p1',office);
  const c=await db.one("SELECT * FROM cases WHERE id='p1'");
  assert.equal(c.status,'Under Government Review');assert.equal(JSON.parse(c.details_json).unrelated,'keep');
  assert.equal((await state()).status,'Under review');
  assert.equal((await db.all('SELECT * FROM notifications')).length,2);
  assert.ok(!(await db.all('SELECT * FROM audit_logs'))[0].reason.includes(passport.dateOfBirth));
});

test('checks preserve confirmed status on failures and notify only actual changes',async()=>{
  let value='Under review',failure;
  const {db,tracker,state,tick}=await fixture(async()=>{if(failure)throw failure;return value;});
  await tracker.save('p1',office,passport);await tracker.check('p1',office);
  await assert.rejects(tracker.check('p1',office),{status:429});
  tick(61000);await tracker.check('p1',office);
  assert.equal((await state()).history.length,1);assert.equal((await db.all('SELECT * FROM notifications')).length,2);
  const successTime=(await state()).lastCheckedAt;
  failure=Object.assign(Error('Official portal unavailable'),{code:'unavailable'});tick(61000);await tracker.check('p1',office);
  assert.equal((await state()).status,'Under review');assert.equal((await state()).lastCheckedAt,successTime);
  assert.equal((await state()).lastError.code,'unavailable');
  failure=null;value='Passport dispatched';tick(61000);await tracker.check('p1',office);
  assert.equal((await state()).history.length,2);assert.equal((await state()).lastError,null);
  assert.equal((await db.all('SELECT * FROM notifications')).length,4);
});

test('a stale in-flight response cannot overwrite edited tracking details',async()=>{
  let release;const waiting=new Promise(resolve=>release=resolve);
  const {tracker,state}=await fixture(async()=>{await waiting;return 'Old file dispatched';});
  await tracker.save('p1',office,passport);
  const pending=tracker.check('p1',office);
  while(!(await state()).lease)await new Promise(resolve=>setTimeout(resolve,1));
  await assert.rejects(tracker.check('p1',office),{code:'busy'});
  await tracker.save('p1',office,{...passport,fileNumber:'BN9876543210123',revision:(await state()).revision});
  release();assert.equal((await pending).skipped,true);
  assert.equal((await state()).status,undefined);assert.equal((await state()).fileNumber,'BN9876543210123');
});

test('scheduled checks skip paused, closed, manual-challenge and not-yet-due applications',async()=>{
  const {db,tracker,state,tick}=await fixture();
  await tracker.save('p1',office,passport);await tracker.save('g1',office,gazette);
  assert.equal((await tracker.runDue()).checked,2);
  assert.equal((await tracker.runDue()).checked,0);
  tick(13*3600000);
  await tracker.save('g1',office,{...gazette,enabled:false,revision:(await state('g1')).revision});
  assert.equal((await tracker.runDue()).checked,1);
  await db.run("UPDATE cases SET status='Closed' WHERE id='p1'");tick(13*3600000);
  assert.equal((await tracker.runDue()).checked,0);
  await assert.rejects(tracker.save('p1',office,{...passport,revision:(await state()).revision}),{code:'closed'});
});

test('a portal security challenge suspends scheduled retries without inventing a status',async()=>{
  let calls=0;
  const {tracker,state,tick}=await fixture(async()=>{calls++;throw Object.assign(Error('Open the official tracker for a manual security check.'),{code:'manual_required'});});
  await tracker.save('p1',office,passport);await tracker.check('p1',office);
  assert.equal((await state()).status,undefined);assert.equal((await state()).lastError.code,'manual_required');
  tick(48*3600000);assert.equal((await tracker.runDue()).checked,0);assert.equal(calls,1);
});

test('cron endpoint requires its secret and rejects malformed authorization',async()=>{
  const {tracker}=await fixture();const saved=process.env.CRON_SECRET;
  try {
    process.env.CRON_SECRET='synthetic-cron-secret';
    for(const authorization of ['', 'Bearer incorrect','Bearer ééééééééééééééééééééé']) {
      const res={};assert.equal(await tracker.handle({method:'GET',headers:{authorization}},res,new URL('http://localhost/api/cron/government-status')),true);assert.equal(res.status,401);
    }
    const res={};await tracker.handle({method:'GET',headers:{authorization:'Bearer synthetic-cron-secret'}},res,new URL('http://localhost/api/cron/government-status'));assert.equal(res.status,200);
    delete process.env.CRON_SECRET;const disabled={};await tracker.handle({method:'GET',headers:{}},disabled,new URL('http://localhost/api/cron/government-status'));assert.equal(disabled.status,401);
  } finally {if(saved===undefined)delete process.env.CRON_SECRET;else process.env.CRON_SECRET=saved;}
});

test('PostgreSQL scheduling queries and short row-lock transactions persist official statuses',async()=>{
  const pg=new PGlite(),context=new AsyncLocalStorage();
  try {
    await pg.exec(`CREATE TABLE services(id TEXT PRIMARY KEY,slug TEXT);CREATE TABLE cases(id TEXT PRIMARY KEY,ref TEXT,service_id TEXT,status TEXT,sales_user_id TEXT,backoffice_user_id TEXT,details_json TEXT,updated_at TEXT);CREATE TABLE notifications(id TEXT,user_id TEXT,title TEXT,body TEXT,read_at TEXT,created_at TEXT);CREATE TABLE audit_logs(id TEXT,actor_id TEXT,action TEXT,type TEXT,entity_id TEXT,reason TEXT,created_at TEXT);INSERT INTO services VALUES ('p','passport');INSERT INTO cases VALUES ('p1','REF1','p','Under Government Review','sales','office','{}','2026-01-01');`);
    const query=async(sql,params={})=>{const bound=postgresQuery(sql,params);return (context.getStore() || pg).query(bound.text,bound.values);};
    const db={cloud:true,one:async(sql,params)=>(await query(sql,params)).rows[0],all:async(sql,params)=>(await query(sql,params)).rows,run:query,transaction:task=>pg.transaction(tx=>context.run(tx,task))};
    const tracker=createGovernmentTracking({db,canSee:()=>true,lookup:async()=> 'Passport granted',clock:()=>new Date('2026-11-30T00:00:00Z')});
    await tracker.save('p1',office,passport);
    assert.equal((await tracker.runDue()).checked,1);
    assert.equal((await tracker.runDue()).checked,0);
    const c=await db.one("SELECT * FROM cases WHERE id='p1'");
    assert.equal(JSON.parse(c.details_json)[key].status,'Passport granted');
    assert.equal(c.status,'Under Government Review');
  } finally {await pg.close();}
});

test('tracking audit covers every offered service and validates each receipt route',()=>{
  assert.deepEqual(new Set(governmentServiceCatalog.map(s=>s.slug)),new Set(serviceCatalog.map(s=>s.slug)));
  assert.equal(governmentServiceCatalog.filter(s=>s.mode==='automatic').length,10);
  assert.equal(governmentServiceCatalog.filter(s=>s.mode==='manual').length,6);
  assert.ok(governmentServiceCatalog.every(service=>new URL(service.portalUrl).protocol==='https:'),'Every service has an official tracker link');
  const income=validateTracking('income-certificate',{applicationId:'APP123',portalServiceId:'1251'});
  assert.equal(income.provider,'aaplesarkar');assert.equal(income.department,'Revenue');
  assert.equal(validateTracking('ews-certificate',{applicationId:'EWS123',portalServiceId:'5848'}).portalServiceId,'5848');
  assert.throws(()=>validateTracking('income-certificate',{applicationId:'APP123',portalServiceId:'5848'}),{code:'invalid'});
  assert.throws(()=>validateTracking('unknown',{applicationReference:'ABC'}),{code:'unsupported'});
  assert.equal(validateTracking('udyam-aadhaar',{applicationReference:'UDYAM-MH-01-1234567',enabled:true}).enabled,false);
  assert.equal(validateTracking('ration-card',{trackingMethod:'manual',applicationReference:'RCMS123'}).provider,'manual');
  assert.equal(governmentService('pan').mode,'manual');
});

const aapleResult=(id='APP123',status='Approved')=>`<form id="Login"><input name="Captcha"></form><form id="TheForm"><table><tr><td>Application ID :</td><td>${id}</td></tr><tr><td>Application Status :</td><td>${status}</td></tr></table></form>`;
test('Aaple Sarkar connector uses audited service IDs and ignores unrelated login CAPTCHA',async()=>{
  const config=validateTracking('income-certificate',{applicationId:'APP123',portalServiceId:'1251'}),calls=[];
  assert.equal(await fetchGovernmentStatus(config,{fetchImpl:async(url,options)=>{calls.push({url,options});return new Response(aapleResult());}}),'Approved');
  const url=new URL(calls[0].url);assert.equal(url.hostname,'aaplesarkar.mahaonline.gov.in');
  assert.equal(url.pathname,'/en/TrackApplicationStatus/DisplyaTrackApplicationStatus');
  assert.equal(url.searchParams.get('serviceId'),'1251');assert.equal(url.searchParams.get('deptName'),'Revenue');assert.equal(url.searchParams.get('applicationId'),'APP123');
  assert.throws(()=>parseAapleStatus(aapleResult('OTHER'),config),{code:'identity_mismatch'});
  assert.throws(()=>parseAapleStatus('<form id="TheForm"><h2>Application Status</h2></form>',config),{code:'portal_changed'});
  assert.throws(()=>parseAapleStatus('<form id="TheForm"><input name="Captcha"></form>',config),{code:'manual_required'});
  assert.throws(()=>parseAapleStatus('<form id="TheForm">No application found</form>',config),{code:'not_found'});
  await assert.rejects(fetchGovernmentStatus(validateTracking('pan',{applicationReference:'123456789012345'}),{fetchImpl:async()=>{throw Error('Must not be called');}}),{code:'manual_required'});
});

test('common check processes all selected supported services, isolates failures and respects scope',async()=>{
  let calls=0;
  const {db,tracker,state}=await fixture(async config=>{calls++;if(config.provider==='gazette')throw Object.assign(Error('Portal temporarily unavailable'),{code:'unavailable'});return 'Approved';});
  await db.exec(`INSERT INTO services VALUES ('i','income-certificate');INSERT INTO cases VALUES ('i1','REF4','i','Under Government Review','sales','office','{}','2026-01-01'),('i2','REF5','i','Under Government Review','sales','other','{}','2026-01-01'),('i3','REF6','i','Under Government Review','sales','office','{}','2026-01-01');`);
  await tracker.save('p1',office,passport);await tracker.save('g1',office,gazette);
  await tracker.save('i1',office,{applicationId:'APP123',portalServiceId:'1251'});
  await assert.rejects(tracker.overview({id:'sales',role:'sales'}),{status:403});
  const list=await tracker.overview(office);
  assert.equal((await tracker.overview(admin)).cases.some(c=>c.id==='i2'),true,'Admin common progress includes other employees’ active cases');
  assert.equal(list.cases.some(c=>c.id==='i2'),false);
  assert.equal(list.cases.find(c=>c.id==='i3').eligibility.code,'missing_details');
  assert.equal(list.cases.find(c=>c.id==='n1').eligibility.code,'manual_required');
  assert.ok(!JSON.stringify(list).includes(passport.dateOfBirth));
  await assert.rejects(tracker.checkAll(office,{caseIds:['p1','i2']}),{status:403});assert.equal(calls,0,'No partial work when any supplied case is unauthorized');
  await assert.rejects(tracker.checkAll(office,{caseIds:Array(9).fill('p1')}),{code:'invalid'});
  const result=await tracker.checkAll(office,{caseIds:['p1','g1','i1','n1','i3']});
  assert.equal(result.results.filter(r=>r.ok).length,2);assert.equal(result.results.filter(r=>r.ok===false).length,1);assert.equal(result.results.filter(r=>r.skipped).length,2);assert.equal(calls,3);
  assert.equal((await state()).status,'Approved');assert.equal((await state('g1')).lastError.code,'unavailable');
  assert.equal((await db.one("SELECT status FROM cases WHERE id='i1'")).status,'Under Government Review');
  const retry=await tracker.checkAll(office,{caseIds:['p1','g1','i1']});assert.ok(retry.results.every(r=>r.skipped));assert.equal(calls,3);
});

test('manual portal checks require confirmation and revision, retain provenance and do not close cases',async()=>{
  const {db,tracker,state}=await fixture();
  await tracker.save('n1',office,{applicationReference:'123456789012345'});
  const revision=(await state('n1')).revision;
  await assert.rejects(tracker.check('n1',office),{code:'manual_required'});
  await assert.rejects(tracker.recordManual('n1',office,{status:'Under process',revision}),{code:'invalid'});
  await assert.rejects(tracker.recordManual('n1',{id:'other',role:'backoffice'},{status:'Under process',confirmed:true,revision}),{status:403});
  await tracker.recordManual('n1',office,{status:'Under process',confirmed:true,revision});
  const tracking=await state('n1');assert.equal(tracking.status,'Under process');assert.equal(tracking.statusSource,'staff');assert.equal(tracking.history[0].source,'staff');assert.ok(tracking.lastManualCheckAt);assert.equal(tracking.lastCheckedAt,undefined);
  assert.equal((await db.one("SELECT status FROM cases WHERE id='n1'")).status,'Assigned');
  await assert.rejects(tracker.recordManual('n1',office,{status:'Approved',confirmed:true,revision}),{code:'conflict'});
  assert.equal((await db.all("SELECT * FROM audit_logs WHERE action='government_tracking.manual_status'")).length,1);
});
