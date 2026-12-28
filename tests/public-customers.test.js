import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {testPort} from './test-port.js';
import {confirmTestReceiver,verifyTestOrder} from './payment-fixture.js';
import {customerContact} from '../public-customers.js';
import '../public/intake-rules.js';
import {DatabaseSync} from 'node:sqlite';
import {CASH_SALES_ID} from '../cash-payments.js';

test('public WhatsApp contact requires a valid number and explicit consent',()=>{
  assert.throws(()=>customerContact({mobile:'9876543210'}));
  assert.throws(()=>customerContact({mobile:'123',whatsappConsent:true}));
  assert.equal(customerContact({mobile:'9876543210',whatsapp:'',whatsappConsent:true}).number,'919876543210');
  assert.equal(customerContact({mobile:'9876543210',whatsapp:'9123456789',whatsappConsent:true}).number,'919123456789');
});

test('public customers complete paid intake, remain isolated, and receive final documents',{timeout:60000},async()=>{
  const root=mkdtempSync(join(tmpdir(),'public-customers-')),port=await testPort(),origin=`http://localhost:${port}`;
  const child=spawn(process.execPath,['server.js'],{env:{...process.env,NODE_ENV:'test',VERCEL:'',DATABASE_URL:'',SUPABASE_URL:'',SUPABASE_SECRET_KEY:'',PORT:String(port),DATABASE_PATH:join(root,'test.sqlite'),STORAGE_PATH:join(root,'files'),SHEETS_MODE:'demo',TEST_PRICING_MODE:'true',SESSION_SECRET:'isolated-public-customer-test-secret',APP_ORIGIN:origin},stdio:['ignore','pipe','pipe']});
  let errors='';child.stderr.on('data',d=>errors+=d);
  try {
    await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error(errors || 'Startup timed out')),15000);child.stdout.on('data',d=>{if(String(d).includes('running')){clearTimeout(timer);resolve();}});child.once('exit',()=>{clearTimeout(timer);reject(Error(errors));});});
    async function request(path,{cookie,body,method=body?'POST':'GET'}={}) {const response=await fetch(origin+path,{method,headers:{'content-type':'application/json',...(cookie?{cookie}:{})},body:body?JSON.stringify(body):undefined});return {response,status:response.status,data:await response.json().catch(()=>({}))};}
    async function ok(path,options) {const r=await request(path,options);assert.ok(r.response.ok,`${path}: ${r.status} ${JSON.stringify(r.data)}`);return r.data;}
    for(const route of ['/','/customer','/customer/']){
      const page=await fetch(origin+route);
      assert.equal(page.status,200);
      assert.match(await page.text(),/src="\/script.js"/);
    }
    const cookieOf=r=>r.response.headers.get('set-cookie').split(';')[0];
    const login=async username=>cookieOf(await request('/api/login',{body:{username,password:'Demo@12345'}}));
    const admin=await login('admin01'),office=await login('backoffice01'),sales=await login('sales01');
    await confirmTestReceiver(request,admin);
    const fixture=new DatabaseSync(join(root,'test.sqlite'));
    fixture.prepare("INSERT INTO users SELECT ?, 'main-branch-fixture', 'Main Branch Fixture', 'sales', password_hash, 1, created_at FROM users WHERE username='sales01'").run(CASH_SALES_ID);
    fixture.close();
    const staffServices=(await ok('/api/services',{cookie:sales})).services;
    const panId=staffServices.find(s=>s.slug==='pan').variants[0].id;
    await ok('/api/admin/pricing',{cookie:admin,body:{salesUserId:CASH_SALES_ID,variantId:panId,price:87500}});
    const group=(await ok('/api/admin/pricing',{cookie:admin})).salespeople.find(p=>p.name==='Independent Customers');
    await ok('/api/admin/pricing',{cookie:admin,body:{salesUserId:group.id,variantId:panId,price:97500}});
    assert.equal((await ok('/api/services',{cookie:sales})).services.find(s=>s.slug==='pan').variants[0].amounts.total,100,'ordinary salesperson retains their price');
    const income=staffServices.find(s=>s.slug==='income-certificate').variants[0];
    assert.equal(income.amounts.total,20000);
    await ok('/api/admin/pricing',{cookie:admin,body:{salesUserId:group.id,variantId:income.id,price:10000}});
    const first=await request('/api/public/session',{body:{}}),guest=cookieOf(first);
    assert.equal(first.status,201);assert.equal(first.data.user.publicCustomer,true);assert.equal(first.data.user.cashPaymentsAllowed,false);
    assert.match(first.response.headers.get('set-cookie'),/HttpOnly; SameSite=Lax; Max-Age=2592000/);
    assert.equal((await ok('/api/public/session',{cookie:guest,body:{}})).user.id,first.data.user.id);
    const second=await request('/api/public/session',{body:{}}),other=cookieOf(second);
    assert.notEqual(first.data.user.id,second.data.user.id);
    const alongside=await request('/api/public/session',{cookie:sales,body:{}});
    assert.equal(alongside.status,201);
    assert.match(cookieOf(alongside),/^so_customer=/);
    for(const path of ['/api/users','/api/admin/employees','/api/admin/pricing','/api/google/status','/api/announcements']) assert.equal((await request(path,{cookie:guest})).status,403,path);
    const services=(await ok('/api/services',{cookie:guest})).services;
    assert.equal(services.find(s=>s.slug==='income-certificate').variants[0].amounts.total,10000);
    const variant=services.find(s=>s.slug==='pan').variants[0];
    assert.equal(variant.amounts.total,97500,'public catalog uses independent price');
    const customer={name:'Public Applicant',mobile:'9876543210',whatsapp:'9123456789',whatsappConsent:true};
    const payload={variantId:variant.id,details:{_intakePublicCustomer:{number:'911234567890'}},customer,consent:true};
    assert.equal((await request('/api/cases',{cookie:guest,body:{...payload,customer:{...customer,whatsappConsent:false}}})).status,201);
    const c=(await ok('/api/cases',{cookie:guest,body:payload})).case,base='/api/cases/'+c.id;
    assert.equal(c.publicCustomerContact.number,'919876543210');assert.equal(c.details._intakePublicCustomer,undefined);
    assert.equal(c.sales.publicCustomer,true);
    assert.equal(c.sales.username,'Customer');assert.equal(c.sales.name,'Customer');
    assert.equal(c.downloadCode,undefined);
    const lookup=(mobile,cookie)=>ok('/api/public/documents',{cookie,body:{mobile}});
    assert.equal((await lookup(customer.mobile)).documents.length,0,'not available before payment/completion');
    assert.equal((await ok('/api/cases',{cookie:other})).cases.length,0);
    for(const cookie of [other,sales]) assert.equal((await request(base,{cookie})).status,403);
    for(const action of ['claim','set-quote','submit-received-document','payment-exception','discount','additional-payment']) assert.equal((await request(base+'/'+action,{cookie:guest,body:{}})).status,403,action);
    assert.equal((await ok('/api/cases',{cookie:office})).cases.some(row=>row.id===c.id),false);
    const pdf=Buffer.from('%PDF-1.4\nIsolated public customer test\n%%EOF');
    let firstDocument;
    for(const d of variant.documents.filter(d=>d.required)) {
      const uploaded=await ok(base+'/documents',{cookie:guest,body:{docType:d.label,fileName:'public.pdf',mimeType:'application/pdf',size:pdf.length,content:pdf.toString('base64')}});
      firstDocument ||= uploaded.document;
    }
    const detail=await ok(base,{cookie:guest});
    assert.equal(detail.case.document_state,'complete');
    const doc=detail.documents[0];
    assert.equal((await request(doc.download_url,{cookie:other})).status,403);
    const order=await ok(base+'/payment-order',{cookie:guest,body:{}});
    assert.equal(order.amount,97500,'actual checkout matches the public catalog rate');
    assert.equal((await request('/api/payments/'+order.id,{cookie:other})).status,404);
    assert.equal((await request('/api/payments/'+order.id+'/verify',{cookie:guest,body:{}})).status,403);
    await verifyTestOrder(request,admin,guest,order.id,'820000000001');
    assert.ok((await ok('/api/cases',{cookie:office})).cases.some(row=>row.id===c.id));
    await ok(base+'/claim',{cookie:office,body:{}});
    const firstRequired=variant.documents.find(d=>d.required);
    await ok(base+'/request-reupload',{cookie:office,body:{documentTypes:[firstRequired.label],reason:'Replace the blurry document.'}});
    await ok(base+'/documents',{cookie:guest,body:{docType:firstRequired.label,fileName:'corrected.pdf',mimeType:'application/pdf',size:pdf.length,content:pdf.toString('base64')}});
    await ok(base+'/submit-reupload',{cookie:guest,body:{}});
    for(const status of ['Ready to Submit','Submitted to Official Portal','Document Received']) await ok(base+'/progress',{cookie:office,body:{status,note:'Isolated test only.'}});
    await ok(base+'/documents',{cookie:office,body:{docType:'Received Document',fileName:'completed.pdf',mimeType:'application/pdf',size:pdf.length,content:pdf.toString('base64')}});
    const before=await ok(base,{cookie:office}),final=before.documents.find(d=>d.doc_type==='Received Document');
    assert.equal((await request(final.download_url,{cookie:guest})).status,403);
    const completed=(await ok(base+'/submit-received-document',{cookie:office,body:{}})).case;
    assert.equal(completed.status,'Closed');assert.equal(completed.publicCustomerContact.number,'919876543210');
    assert.equal((await request(final.download_url,{cookie:guest})).status,200);
    assert.equal((await request(final.download_url,{cookie:other})).status,403);
    assert.equal((await lookup(customer.mobile,other)).documents.length,0,'another session cannot retrieve the completed file');
    assert.equal((await lookup(customer.mobile)).documents.length,0,'a number alone cannot authorize a download');
    assert.equal((await lookup('9999999999')).documents.length,0,'nonmatching number returns no documents');
    assert.equal((await lookup(customer.whatsapp)).documents.length,0,'lookup uses customer details mobile, not a different WhatsApp number');
    const found=await lookup(customer.mobile,guest),sameBrowser=await lookup(customer.mobile,guest);
    assert.equal(found.documents.length,1);assert.equal(sameBrowser.documents.length,1);
    assert.equal(found.documents[0].ref,c.ref);assert.equal(found.documents[0].fileName,final.file_name);
    assert.equal((await fetch(origin+found.documents[0].downloadUrl,{headers:{cookie:other}})).status,404);
    const downloaded=await fetch(origin+found.documents[0].downloadUrl,{headers:{cookie:guest}});
    assert.equal(downloaded.status,200);assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()),pdf);
    assert.equal((await request(found.documents[0].downloadUrl.replace(/signature=[^&]+/,'signature='+'0'.repeat(64)))).status,403);
    assert.equal((await request(found.documents[0].downloadUrl.replace(/expires=\d+/,'expires=1000000000000'))).status,403);
    const adminCase=(await ok(base,{cookie:admin})).case,officeCase=(await ok(base,{cookie:office})).case;
    assert.equal(adminCase.sales.username,'Customer');assert.equal(officeCase.sales.username,'Customer');
    mkdirSync('deliverables',{recursive:true});
    writeFileSync('deliverables/public-customer-flow.json',JSON.stringify({environment:'Isolated demo database; synthetic bank verification, no money moved or government submission',caseReference:c.ref,submittedBy:adminCase.sales.username,payment:adminCase.payment_state,backOfficeStatus:officeCase.status,downloadLookup:'Owning session required',completedDocument:found.documents[0].fileName,downloadHttpStatus:downloaded.status,fileBytesMatch:true,caseAccessRemainsPrivate:true,phoneOnlyOnNewDeviceWorks:false},null,2));
    const employees=await ok('/api/admin/employees',{cookie:admin});
    assert.ok(employees.employees.every(e=>!e.id.startsWith('guest_')));
    assert.equal((await ok('/api/me',{cookie:guest})).user.publicCustomer,true);
    // Public customers also use back-office quotes and pay the exact quoted total.
    const quotedVariant=services.find(s=>s.slug==='ration-card').variants[0],details={'Is the ration card white?':'No'};
    const quote=(await ok('/api/cases',{cookie:guest,body:{variantId:quotedVariant.id,customer,details,consent:true}})).case,qbase='/api/cases/'+quote.id;
    assert.equal(quote.payment,undefined);
    for(const d of quotedVariant.documents.filter(d=>d.required && IntakeRules.matches(d.when,details,true))) await ok(qbase+'/documents',{cookie:guest,body:{docType:d.label,fileName:'quote.pdf',mimeType:'application/pdf',size:pdf.length,content:pdf.toString('base64')}});
    await ok(qbase+'/submit-review',{cookie:guest,body:{}});
    assert.ok((await ok('/api/cases',{cookie:office})).cases.some(row=>row.id===quote.id));
    await ok(qbase+'/remark',{cookie:guest,body:{remark:'Please review my application.'}});
    await ok(qbase+'/set-quote',{cookie:office,body:{amount:42000,reason:'Isolated quoted total.'}});
    const quotedOrder=await ok(qbase+'/payment-order',{cookie:guest,body:{}});
    assert.equal(quotedOrder.amount,42000);
    await verifyTestOrder(request,admin,guest,quotedOrder.id,'820000000002');
    await ok(qbase+'/claim',{cookie:office,body:{}});
    // Issued links recheck payment, so a refunded case cannot be downloaded.
    await ok('/api/payments/'+order.id+'/refund',{cookie:admin,body:{refundReceived:true,notes:'Isolated refund fixture; no real payment or refund.'}});
    assert.equal((await lookup(customer.mobile)).documents.length,0);
    assert.equal((await request(found.documents[0].downloadUrl)).status,404);
  } finally {child.kill();if(child.exitCode===null) await new Promise(resolve=>child.once('exit',resolve));rmSync(root,{recursive:true,force:true});}
});
