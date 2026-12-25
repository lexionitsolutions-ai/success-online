// Explicit maintainer acceptance run: signed synthetic cases only, no real transfer.
import assert from 'node:assert/strict';
import {loadEnvFile} from 'node:process';
import {existsSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {randomUUID,randomInt} from 'node:crypto';
import {createDatabase} from '../database.js';
import {acceptanceToken,isAcceptanceCase} from '../acceptance-tests.js';
import {deleteUnpaidCase} from '../case-deletion.js';
import '../public/intake-rules.js';
if(existsSync('.env')) loadEnvFile('.env');
const origin=process.argv[2];
if(!origin || new URL(origin).protocol!=='https:' || !process.argv.includes('--create-test') || !process.argv.includes('--simulate-payments')) throw Error('Pass an HTTPS origin, --create-test and --simulate-payments.');
if(!process.env.DATABASE_URL || !process.env.SESSION_SECRET) throw Error('Private target database and server secret required.');
const db=createDatabase(),created=[],guests=[],report={origin,startedAt:new Date().toISOString(),checks:[],cases:[],cleanup:[],realMoneyTransferred:false,whatsAppMessagesSent:false};
let admin,office,guest,adminUser;
const check=(name)=>{report.checks.push(name);console.log('PASS:',name);};
async function request(path,cookie,body,method=body?'POST':'GET') {
  // Retrying a case creation is safe because its clientRequestId is immutable.
  // Read/search requests can also be retried after an interrupted connection.
  const retryable=method==='GET' || path==='/api/public/documents' || path==='/api/cases' && !!body?.clientRequestId;
  let response;
  for(let attempt=0;;attempt++) try {
    response=await fetch(origin+path,{method,headers:{origin,'content-type':'application/json',...(cookie?{cookie}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(45000)});break;
  } catch(error) {if(!retryable || attempt>=2) throw Error(path+': '+error.message);}
  return {response,status:response.status,data:await response.json().catch(()=>({}))};
}
async function ok(path,cookie,body,method) {const r=await request(path,cookie,body,method);assert.ok(r.response.ok,`${path}: HTTP ${r.status} ${r.data.error || ''}`);return r.data;}
async function roleLogin(role) {
  const username=process.env['LIVE_TEST_'+role+'_USERNAME'] || process.env['INITIAL_'+role+'_USERNAME'],password=process.env['LIVE_TEST_'+role+'_PASSWORD'] || process.env['INITIAL_'+role+'_PASSWORD'];
  assert.ok(username && password,'Configured verification credentials required for '+role);
  const r=await request('/api/login',null,{username,password});assert.equal(r.status,200,'Staff login '+role);
  return {cookie:r.response.headers.get('set-cookie').split(';')[0],user:r.data.user};
}
function makePdf() {
  const stream='BT /F1 12 Tf 40 740 Td (SYNTHETIC PUBLIC CUSTOMER QA - NO REAL PAYMENT) Tj ET';
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`];
  let content='%PDF-1.4\n',offsets=[];objects.forEach((obj,i)=>{offsets.push(Buffer.byteLength(content));content+=`${i+1} 0 obj\n${obj}\nendobj\n`;});
  const start=Buffer.byteLength(content);return Buffer.from(content+`xref\n0 6\n0000000000 65535 f \n${offsets.map(n=>String(n).padStart(10,'0')+' 00000 n ').join('\n')}\ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);
}
const pdf=makePdf();
async function upload(base,type,cookie,key) {
  const auth=await ok(base+'/upload-url',cookie,{docType:type,fileName:'synthetic-public-qa.pdf',mimeType:'application/pdf',size:pdf.length});
  assert.ok((await fetch(auth.uploadUrl,{method:'PUT',headers:{'content-type':'application/pdf'},body:pdf,signal:AbortSignal.timeout(45000)})).ok,'Private cloud upload');
  await ok(base+'/documents',cookie,{uploadId:auth.uploadId,...(key?{uploadKey:key}:{}),deferMirrors:true});
}
const lookup=(mobile,cookie)=>ok('/api/public/documents',cookie,{mobile});
async function browserCheck(c,serviceId) {
  const {chromium}=await import('playwright');
  const executable=process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
  const browser=await chromium.launch({headless:true,...(executable?{executablePath:executable}:{})});
  mkdirSync('deliverables/live-customer-browser',{recursive:true});
  try {
    for(const width of [390,1280]) {
      const context=await browser.newContext({viewport:{width,height:900},acceptDownloads:true});
      const page=await context.newPage(),errors=[];page.setDefaultTimeout(8000);page.on('pageerror',e=>errors.push(e.message));
      await page.goto(origin);await page.locator('#login').waitFor();
      assert.equal(await page.locator('.auth-public-entry').count(),0);
      await page.goto(new URL('/customer',origin).href);await page.locator('.auth-public-entry').waitFor();
      await page.screenshot({path:`deliverables/live-customer-browser/login-${width}.png`,fullPage:true});
      await page.getByRole('button',{name:'Download Document',exact:true}).click();
      await page.locator('#publicDownloadForm [name=mobile]').fill(c.customer.mobile);
      assert.equal(await page.locator('#publicDownloadForm [name=downloadCode]').count(),0);
      await page.getByRole('button',{name:'Find Document',exact:true}).click();
      const link=page.getByRole('link',{name:'Download Document',exact:true});await link.waitFor();
      assert.match(await page.locator('#publicDownloadResults').innerText(),new RegExp(c.ref));
      await page.screenshot({path:`deliverables/live-customer-browser/document-${width}.png`,fullPage:true});
      const downloading=page.waitForEvent('download');await link.click();const download=await downloading;
      const file=`deliverables/live-customer-browser/completed-${width}.pdf`;await download.saveAs(file);assert.deepEqual(readFileSync(file),pdf);
      await page.locator('#closePublicDownloads').click();
      await context.addCookies([{name:'so_session',value:guest.slice('so_session='.length),url:origin,httpOnly:true,secure:true,sameSite:'Lax'}]);
      await page.getByRole('button',{name:'Create a Case',exact:true}).click();await page.locator('#name').waitFor();
      const owner=await (await context.request.get(origin+'/api/me')).json();assert.equal(owner.user.publicCustomer,true);if(!guests.some(g=>g.id===owner.user.id)) guests.push({id:owner.user.id});
      await page.locator('#name').fill('Synthetic Browser Preview');await page.locator('#mobile').fill(c.customer.mobile);await page.locator('#whatsappConsent').check();
      await page.getByRole('button',{name:'Continue',exact:true}).click();await page.locator('#service').selectOption(serviceId);
      const inputs=await page.locator('#wizard .upload-options input[type=file]').count();
      for(let i=0;i<inputs;i++) await page.locator('#wizard .upload-options input[type=file]').nth(i).setInputFiles({name:'synthetic-qa.pdf',mimeType:'application/pdf',buffer:pdf});
      await page.getByRole('button',{name:'Continue',exact:true}).click();
      assert.equal(await page.getByRole('button',{name:'Pay',exact:true}).isVisible(),true);
      for(const label of ['Save & create another','Save & pay later']) assert.equal(await page.getByRole('button',{name:label,exact:true}).count(),0);
      assert.equal(await page.locator('.customer-portal-nav,.nav,.mobile-nav').count(),0);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await page.screenshot({path:`deliverables/live-customer-browser/pay-only-${width}.png`,fullPage:true});
      assert.deepEqual(errors,[]);await context.close();
      check(`live browser ${width}px: login buttons, direct intake, Pay-only review, no customer dashboard, phone-only document search and actual file download`);
    }
  } finally {await browser.close();}
}
try {
  assert.equal((await ok('/api/health')).ok,true);check('production API health');
  const qrResponse=await fetch(origin+'/downloads/success-online-login-qr.png',{signal:AbortSignal.timeout(45000)});
  assert.equal(qrResponse.status,200);
  const {PNG}=await import('pngjs'),{default:jsQR}=await import('jsqr');
  const qr=PNG.sync.read(Buffer.from(await qrResponse.arrayBuffer()));
  assert.equal(jsQR(new Uint8ClampedArray(qr.data),qr.width,qr.height)?.data,origin+'/');
  check('public login QR downloads and scans to the correct production address');
  const a=await roleLogin('ADMIN');admin=a.cookie;adminUser=a.user;
  office=(await roleLogin('BACKOFFICE')).cookie;
  const sales=(await roleLogin('SALES')).cookie;
  for(const [cookie,role] of [[admin,'admin'],[office,'backoffice'],[sales,'sales']]) {assert.equal((await ok('/api/me',cookie)).user.role,role);await ok('/api/cases',cookie);}
  await ok('/api/admin/employees',admin);check('admin, back-office and sales login and access');
  for(let i=0;i<2;i++) {
    const r=await request('/api/public/session',null,{});assert.equal(r.status,201);assert.equal(r.data.user.publicCustomer,true);
    guests.push({id:r.data.user.id,cookie:r.response.headers.get('set-cookie').split(';')[0]});
  }
  guest=guests[0].cookie;const other=guests[1].cookie;
  for(const path of ['/api/users','/api/admin/employees','/api/admin/pricing']) assert.equal((await request(path,guest)).status,403);
  assert.equal((await request('/api/cases')).status,401);check('public sessions remain isolated from staff APIs');
  const catalog=await ok('/api/services',guest);assert.equal(catalog.cloudUploads,true);
  for(const service of catalog.services.filter(s=>!['passport','pf-assistance','ration-card'].includes(s.slug))) for(const variant of service.variants) assert.ok(variant.amounts.total>0,'Public service has configured retail price: '+service.slug+' / '+variant.name);
  check('all fixed-price public services have a positive configured retail price');
  let mobile;do {mobile='9'+randomInt(100000000,999999999);} while(await db.one('SELECT id FROM customers WHERE mobile=$mobile LIMIT 1',{$mobile:mobile}));
  const customer={name:'Synthetic Public Customer Verification',mobile,whatsappConsent:true};
  for(const slug of ['pan','ration-card']) {
    const service=catalog.services.find(s=>s.slug===slug),variant=service.variants[0],details=slug==='ration-card'?{'Is the ration card white?':'No'}:{};
    const manifest=variant.documents.filter(d=>d.required && IntakeRules.matches(d.when,details,true)).map(d=>({key:randomUUID(),docType:d.label,fileName:'synthetic-public-qa.pdf',mimeType:'application/pdf',size:pdf.length}));
    const clientRequestId=randomUUID(),caseId='case_'+clientRequestId;
    created.push(caseId);
    const c=(await ok('/api/cases',guest,{clientRequestId,acceptanceTestToken:acceptanceToken(caseId,process.env.SESSION_SECRET),variantId:variant.id,details,customer,consent:true,uploadManifest:manifest})).case;
    const base='/api/cases/'+c.id;
    assert.equal(c.syntheticTest,true);assert.equal(c.sales.username,'Customer');assert.equal(c.downloadCode,undefined);
    assert.equal((await request(base,other)).status,403);
    assert.equal((await lookup(customer.mobile)).documents.some(d=>d.ref===c.ref),false);
    for(const file of manifest) await upload(base,file.docType,guest,file.key);
    await ok(base+'/finish-uploads',guest,{});
    if(slug==='ration-card') {
      await ok(base+'/submit-review',guest,{});
      assert.ok((await ok('/api/cases',office)).cases.some(row=>row.id===c.id));
      await ok(base+'/set-quote',office,{amount:42000,reason:'SYNTHETIC QA ONLY. No payment or service required.'});
    }
    const order=await ok(base+'/payment-order',guest,{individual:true});assert.ok(order.upiIntent);assert.ok(order.amount>0);
    if(slug==='pan') assert.equal(order.amount,variant.amounts.total,'Checkout uses the displayed retail price');
    if(slug==='ration-card') assert.equal(order.amount,42000);
    // No UTR, cash claim or real receipt: use the existing private synthetic gateway.
    await db.transaction(async()=>{
      const row=await db.one('SELECT * FROM cases WHERE id=$id FOR UPDATE',{$id:c.id});
      assert.ok(isAcceptanceCase(row,process.env.SESSION_SECRET));assert.equal(row.sales_user_id,guests[0].id);
      const owner=await db.one('SELECT name FROM customers WHERE id=$id',{$id:row.customer_id});assert.equal(owner.name,customer.name);
      const p=await db.one("SELECT * FROM payments WHERE id=$id AND case_id=$case AND gateway='direct_upi' AND status='PENDING'",{$id:order.id,$case:c.id});assert.ok(p);
      const stamp=new Date().toISOString();
      await db.run("INSERT INTO payments VALUES ($id,$case,'acceptance_test',$order,NULL,$amount,$service,$fee,$tax,'PAID',$at,$at)",{$id:'qa_'+randomUUID(),$case:c.id,$order:'SYNTHETIC-'+randomUUID(),$amount:p.amount,$service:p.service_charge,$fee:p.official_fee,$tax:p.tax,$at:stamp});
      await db.run("UPDATE cases SET payment_state='paid',status='Ready for Assignment',updated_at=$at WHERE id=$id",{$id:c.id,$at:stamp});
      await db.run('INSERT INTO audit_logs VALUES ($id,$actor,$action,$type,$entity,$reason,$at)',{$id:'aud_'+randomUUID(),$actor:adminUser.id,$action:'acceptance.simulated_payment',$type:'case',$entity:c.id,$reason:'Explicit public-customer synthetic acceptance run; no transfer, bank reference, financial collection or government submission. Temporary synthetic receipt removed after verification.',$at:stamp});
    });
    assert.equal((await ok(base,admin)).case.sales.username,'Customer');
    await ok(base+'/claim',office,{});
    const first=manifest[0];
    await ok(base+'/request-reupload',office,{documentTypes:[first.docType],reason:'SYNTHETIC QA: replace this test document.'});
    await upload(base,first.docType,guest);await ok(base+'/submit-reupload',guest,{});
    for(const status of ['Ready to Submit','Submitted to Official Portal','Document Received']) await ok(base+'/progress',office,{status,note:'SYNTHETIC QA ONLY. No real application or government submission.'});
    await upload(base,'Received Document',office);
    assert.equal((await lookup(customer.mobile)).documents.some(d=>d.ref===c.ref),false,'Unsubmitted final document stays private');
    const completed=(await ok(base+'/submit-received-document',office,{})).case;
    assert.equal(completed.status,'Closed');assert.ok(completed.received_document);
    const result=await lookup(customer.mobile);const matched=result.documents.find(d=>d.ref===c.ref);assert.ok(matched);
    const response=await fetch(origin+matched.downloadUrl,{signal:AbortSignal.timeout(45000)});
    assert.equal(response.status,200);assert.deepEqual(Buffer.from(await response.arrayBuffer()),pdf);
    assert.ok((await lookup(customer.mobile,guest)).documents.some(d=>d.ref===c.ref));
    assert.ok((await lookup(customer.mobile,other)).documents.some(d=>d.ref===c.ref));
    assert.equal((await request('/api/public/documents',null,{mobile:'123'})).status,400);
    assert.equal((await db.one('SELECT COUNT(*) n FROM sync_jobs WHERE entity_id=$id',{$id:c.id})).n,0);
    report.cases.push({ref:c.ref,service:slug,source:'Customer',status:'Closed',payment:'private simulated receipt; no bank transfer',documentDownloaded:true,fileBytesMatch:true});
    check(`${service.name}: intake, cloud uploads, ${slug==='ration-card'?'back-office quote, ':''}checkout, staff processing, corrections, completion and public document download`);
    if(slug==='pan' && process.argv.includes('--browser-check')) await browserCheck(c,service.id);
  }
  assert.equal((await ok('/api/payments',admin)).payments.some(p=>p.gateway==='acceptance_test'),false);
  check('synthetic receipts excluded from financial reports; cases excluded from Sheets');
} catch(error) {report.error=error.message;process.exitCode=1;console.error(error.message);}
finally {
  for(const caseId of created) try {
    let persisted=false;
    await db.transaction(async()=>{
      const c=await db.one('SELECT * FROM cases WHERE id=$id FOR UPDATE',{$id:caseId});if(!c) return;persisted=true;assert.ok(isAcceptanceCase(c,process.env.SESSION_SECRET));assert.equal(c.sales_user_id,guests[0].id);
      await db.run("DELETE FROM payments WHERE case_id=$id AND gateway='acceptance_test'",{$id:caseId});
      await db.run("UPDATE cases SET payment_state='unpaid',status='Awaiting Payment',backoffice_user_id=NULL,completed_at=NULL WHERE id=$id",{$id:caseId});
    });
    if(persisted) await ok('/api/cases/'+caseId,guest,undefined,'DELETE');report.cleanup.push({caseId,status:persisted?'removed from active lists; synthetic receipt removed':'no case persisted'});
  } catch(error) {
    // A network failure after DELETE may occur even when the server committed.
    // Only this run's signed QA case can use the guarded maintenance fallback.
    try {
      await db.transaction(async()=>{
        const c=await db.one('SELECT * FROM cases WHERE id=$id FOR UPDATE',{$id:caseId});
        assert.ok(isAcceptanceCase(c,process.env.SESSION_SECRET));assert.equal(c.sales_user_id,guests[0].id);
        const customer=await db.one('SELECT name FROM customers WHERE id=$id',{$id:c.customer_id});assert.equal(customer.name,'Synthetic Public Customer Verification');
        assert.equal((await db.one("SELECT COUNT(*) n FROM payments WHERE case_id=$id AND gateway='acceptance_test'",{$id:c.id})).n,0);
        if(c.status!=='Deleted') await deleteUnpaidCase({db,c,user:{id:c.sales_user_id,role:'sales'},recomputeCase:()=>{throw Error('Unexpected combined payment in synthetic cleanup');}});
      });
      report.cleanup.push({caseId,status:'removed from active lists; synthetic receipt removed',recovery:'Guarded cleanup after transient HTTP failure'});
    } catch(cleanupError) {report.cleanup.push({caseId,error:cleanupError.message});process.exitCode=1;}
  }
  for(const g of guests) try {
    assert.ok(g.id.startsWith('guest_'));
    await db.run("UPDATE users SET active=0 WHERE id=$id AND role='customer'",{$id:g.id});
  } catch(error) {report.cleanup.push({guest:g.id,error:error.message});process.exitCode=1;}
  await db.close();report.finishedAt=new Date().toISOString();mkdirSync('deliverables',{recursive:true});
  const file='deliverables/live-public-customer-verification-'+Date.now()+'.json';writeFileSync(file,JSON.stringify(report,null,2));console.log('Report:',file);
}
