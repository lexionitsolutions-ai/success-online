import {PDFDocument} from 'pdf-lib';
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {pfDetails} from './pf-fixture.js';
import {confirmTestReceiver} from './payment-fixture.js';
import {CASH_SALES_ID,cashAccount} from '../cash-payments.js';
import {testPort} from './test-port.js';

test('Main branch cash counts immediately and full settlement unlocks final files',{timeout:60000},async()=>{
  const root=mkdtempSync(join(tmpdir(),'cash-plan-')),path=join(root,'test.sqlite'),port=await testPort(),origin=`http://localhost:${port}`;
  const child=spawn(process.execPath,['server.js'],{env:{...process.env,NODE_ENV:'test',VERCEL:'',DATABASE_URL:'',SUPABASE_URL:'',SUPABASE_SECRET_KEY:'',PORT:String(port),DATABASE_PATH:path,STORAGE_PATH:join(root,'files'),SHEETS_MODE:'demo',TEST_PRICING_MODE:'true',SESSION_SECRET:'isolated-cash-test-secret-not-production',APP_ORIGIN:origin},stdio:['ignore','pipe','pipe']});
  let errors='';child.stderr.on('data',data=>errors+=data);
  try {
    await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error(errors)),15000);child.stdout.on('data',d=>{if(String(d).includes('running')){clearTimeout(timer);resolve();}});child.on('exit',()=>{clearTimeout(timer);reject(Error(errors));});});
    const db=new DatabaseSync(path);
    db.prepare("UPDATE users SET id=?,username='7028405101',name='Mahalaxmi Online Services' WHERE username='sales01'").run(CASH_SALES_ID);db.close();
    const request=async(route,{cookie,body,method=body?'POST':'GET'}={})=>{
      const response=await fetch(origin+route,{method,headers:{'content-type':'application/json',...(cookie?{cookie}:{})},body:body?JSON.stringify(body):undefined});
      const type=response.headers.get('content-type');return {status:response.status,response,data:type?.includes('json')?await response.json():await response.arrayBuffer()};
    };
    const login=async username=>(await request('/api/login',{body:{username,password:'Demo@12345'}})).response.headers.get('set-cookie').split(';')[0];
    const sales=await login('7028405101'),other=await login('sales02'),admin=await login('admin01'),office=await login('backoffice01');
    assert.equal((await request('/api/me',{cookie:sales})).data.user.cashPaymentsAllowed,true);
    assert.equal((await request('/api/me',{cookie:other})).data.user.cashPaymentsAllowed,false);
    assert.equal(cashAccount({id:'different',username:'7028405101',role:'sales'}),false);
    const variant=(await request('/api/services',{cookie:sales})).data.services.find(s=>s.slug==='pan').variants[0];
    assert.equal((await request('/api/admin/pricing',{cookie:admin,body:{salesUserId:CASH_SALES_ID,variantId:variant.id,price:60000}})).status,200);
    const payload={variantId:variant.id,details:pfDetails,customer:{name:'Cash Trial',mobile:'9876543210'},consent:true};
    for(const cookie of [other,admin]) assert.equal((await request('/api/cases',{cookie,body:{...payload,cashPayment:{amount:10000}}})).status,403);
    for(const amount of [0,-1,60001,1.5,'10000']) assert.equal((await request('/api/cases',{cookie:sales,body:{...payload,cashPayment:{amount}}})).status,400);
    // Discounts are restricted by the stable main-branch account ID and change real checkout amounts.
    assert.equal((await request('/api/me',{cookie:sales})).data.user.discountsAllowed,true);
    assert.equal((await request('/api/me',{cookie:other})).data.user.discountsAllowed,false);
    for(const cookie of [other,admin]) assert.equal((await request('/api/cases',{cookie,body:{...payload,discount:1000}})).status,403);
    for(const discount of [-1,60000,60001,1.5,'10000']) assert.equal((await request('/api/cases',{cookie:sales,body:{...payload,discount}})).status,400);
    const discounted=(await request('/api/cases',{cookie:sales,body:{...payload,discount:10000}})).data.case;
    assert.equal(discounted.amounts.total,50000);assert.equal(discounted.payment.amount,50000);assert.equal(discounted.discount,10000);
    assert.equal(discounted.details._intakeDiscount,undefined);
    const discountPath=`/api/cases/${discounted.id}/discount`;
    for(const cookie of [other,admin,office]) assert.equal((await request(discountPath,{cookie,body:{discount:20000}})).status,403);
    const reduced=await request(discountPath,{cookie:sales,body:{discount:20000}});
    assert.equal(reduced.status,200,JSON.stringify(reduced.data));assert.equal(reduced.data.case.amounts.total,40000);
    await request('/api/payment-settings',{cookie:admin,body:{action:'enable-receiver',ownerConfirmed:true}});
    const discountedOrder=(await request(`/api/cases/${discounted.id}/payment-order`,{cookie:sales,body:{individual:true}})).data;
    assert.equal(discountedOrder.amount,40000);assert.equal(new URL(discountedOrder.upiIntent).searchParams.get('am'),'400.00');
    assert.equal((await request(discountPath,{cookie:sales,body:{discount:0}})).data.case.amounts.total,60000);
    const discountedCash=(await request('/api/cases',{cookie:sales,body:{...payload,discount:10000,cashPayment:{amount:10000}}})).data.case;
    assert.equal(discountedCash.cashPayment.total,50000);assert.equal(discountedCash.cashPayment.amountToPay,40000);
    assert.equal((await request(`/api/cases/${discountedCash.id}/discount`,{cookie:sales,body:{discount:20000}})).status,409);
    const pdf=Buffer.from('%PDF-1.4\ncash fixture\n%%EOF');
    const upload=(id,docType,cookie=sales)=>request(`/api/cases/${id}/documents`,{cookie,body:{docType,fileName:'fixture.pdf',mimeType:'application/pdf',size:pdf.length,content:pdf.toString('base64')}});
    async function create(initial=10000) {
      const response=await request('/api/cases',{cookie:sales,body:{...payload,cashPayment:{amount:initial}}});assert.equal(response.status,201,JSON.stringify(response.data));
      const c=response.data.case;assert.equal(c.amounts.total,60000);assert.equal(c.cashPayment.amountToPay,60000-initial);assert.equal(c.cashPayment.releaseAllowed,false);
      for(const doc of variant.documents.filter(d=>d.required)) assert.equal((await upload(c.id,doc.label)).status,201);
      for(const cookie of [admin,office]) assert.ok((await request('/api/cases',{cookie})).data.cases.some(row=>row.id===c.id),'Partial cash is forwarded');
      assert.equal((await request('/api/payments/batch',{cookie:sales,body:{caseIds:[c.id,c.id]}})).status,400);
      return (await request(`/api/cases/${c.id}`,{cookie:sales})).data.case;
    }
    async function complete(c) {
      assert.equal((await request(`/api/cases/${c.id}/claim`,{cookie:office,method:'POST'})).status,200);
      for(const status of ['Ready to Submit','Submitted to Official Portal','Document Received']) assert.equal((await request(`/api/cases/${c.id}/progress`,{cookie:office,body:{status}})).status,200,status);
      const uploaded=await upload(c.id,'Received Document',office);assert.equal(uploaded.status,201);
      const detail=(await request(`/api/cases/${c.id}`,{cookie:office})).data;
      const doc=detail.documents.find(d=>d.doc_type==='Received Document');
      assert.equal((await request(`/api/cases/${c.id}/submit-received-document`,{cookie:office,method:'POST'})).status,200);
      return doc;
    }
    async function locked(c,doc) {
      for(const action of ['download','preview','view']) assert.equal((await request(`/api/documents/${doc.id}/${action}`,{cookie:sales})).status,403);
      const detail=(await request(`/api/cases/${c.id}`,{cookie:sales})).data;
      assert.equal(detail.case.received_document,null);assert.ok(!detail.documents.some(d=>d.id===doc.id));
      assert.equal((await request(doc.download_url,{cookie:other})).status,403);
    }
    const c=await create(),initial=c.cashReceipts[0];
    assert.equal(initial.status,'PAID');
    assert.equal((await request(`/api/payments/${initial.id}/verify`,{cookie:sales,body:{}})).status,403);
    assert.equal((await request(`/api/cases/${c.id}/cash-payment`,{cookie:other,body:{amount:50000,requestId:randomUUID()}})).status,403);
    const doc=await complete(c);await locked(c,doc);
    const record={amount:50000,requestId:randomUUID()};
    const deposit=await request(`/api/cases/${c.id}/cash-payment`,{cookie:sales,body:record});assert.equal(deposit.status,201);
    const repeated=await request(`/api/cases/${c.id}/cash-payment`,{cookie:sales,body:record});assert.equal(repeated.data.receipt.id,deposit.data.receipt.id);
    assert.equal((await request(`/api/cases/${c.id}/cash-payment`,{cookie:sales,body:{amount:1,requestId:randomUUID()}})).status,400);
    const adminPayments=(await request('/api/payments',{cookie:admin})).data.payments;
    assert.ok(adminPayments.some(p=>p.id===deposit.data.receipt.id));
    assert.equal((await request(doc.download_url,{cookie:sales})).status,200);
    assert.equal((await request(`/api/cases/${c.id}`,{cookie:sales})).data.case.cashPayment.releaseAllowed,true);
    const report=(await request('/api/admin/performance?role=sales&employee='+CASH_SALES_ID+'&period=all',{cookie:admin})).data.report;
    assert.equal(report.metrics.collected,70000);
    assert.equal((await request(`/api/payments/${deposit.data.receipt.id}/refund`,{cookie:admin,body:{refundReceived:true,notes:'Synthetic refund fixture'}})).status,200);await locked(c,doc);
    // Settle a separate case using a prefilled UPI balance payment.
    const c2=await create(),doc2=await complete(c2);await locked(c2,doc2);
    await confirmTestReceiver(request,admin);
    const balance=await request(`/api/cases/${c2.id}/payment-order`,{cookie:sales,body:{individual:true}});
    assert.equal(balance.status,201);assert.equal(balance.data.amount,50000);assert.equal(new URL(balance.data.upiIntent).searchParams.get('am'),'500.00');
    assert.equal((await request(`/api/payments/${balance.data.id}/submit`,{cookie:sales,body:{utr:'333333333333'}})).status,200);
    assert.equal((await request(`/api/cases/${c2.id}/cash-payment`,{cookie:sales,body:{amount:100,requestId:randomUUID()}})).status,400);
    assert.equal((await request(doc2.download_url,{cookie:sales})).status,200);
    const c3=await create(),c4=await create();
    assert.equal((await request('/api/payments/batch',{cookie:sales,body:{caseIds:[c3.id,c4.id]}})).status,409,'Instalments cannot be charged again through combined checkout');
    const stale=(await request(`/api/cases/${c3.id}/payment-order`,{cookie:sales,body:{}})).data;
    assert.equal((await request(`/api/cases/${c3.id}/cash-payment`,{cookie:sales,body:{amount:10000,requestId:randomUUID()}})).status,201);
    assert.equal((await request(`/api/payments/${stale.id}/submit`,{cookie:sales,body:{utr:'444444444444'}})).status,409,'An old QR cannot overpay after more cash is recorded');
    assert.equal((await request(`/api/payments/${c4.cashReceipts[0].id}/refund`,{cookie:admin,body:{refundReceived:true,notes:'Cash not received in test fixture'}})).status,200);
    assert.ok(!(await request('/api/cases',{cookie:office})).data.cases.some(row=>row.id===c4.id));
    assert.equal((await request(`/api/cases/${c4.id}/claim`,{cookie:office,method:'POST'})).status,409,'Refunded cash no longer permits processing');
    // Ordinary accounts retain their full-price UPI flow.
    const normal=(await request('/api/cases',{cookie:other,body:payload})).data.case;
    assert.equal(normal.cashPayment,null);
    assert.equal((await request(`/api/cases/${normal.id}/cash-payment`,{cookie:other,body:{amount:1,requestId:randomUUID()}})).status,403);
    assert.equal((await request(`/api/cases/${normal.id}/payment-order`,{cookie:other,body:{}})).data.cashPaymentAllowed,false);
    const online=(await request('/api/cases',{cookie:sales,body:payload})).data.case;
    const onlineOrder=(await request(`/api/cases/${online.id}/payment-order`,{cookie:sales,body:{individual:true}})).data;
    assert.equal(onlineOrder.cashPaymentAllowed,true,'Cash is available from existing online checkout');
    const cashEntry={amount:10000,requestId:randomUUID(),enroll:true};
    const converted=await request(`/api/cases/${online.id}/cash-payment`,{cookie:sales,body:cashEntry});
    assert.equal(converted.status,201,JSON.stringify(converted.data));
    assert.equal(converted.data.case.cashPayment.amountToPay,50000);
    assert.equal((await request(`/api/cases/${online.id}/cash-payment`,{cookie:sales,body:cashEntry})).data.receipt.id,converted.data.receipt.id,'Retrying cash conversion cannot duplicate the initial cash entry');
    assert.equal((await request(`/api/payments/${onlineOrder.id}/submit`,{cookie:sales,body:{utr:'555555555555'}})).status,409);
    // A completed case remains payable later: INR 600 total, INR 400 confirmed,
    // and INR 200 clearly listed until the final receipt is confirmed.
    const later=await create(40000);
    const laterDoc=await complete(later);
    const pending=()=>request('/api/payments/cash-pending',{cookie:sales});
    const pendingRow=(await pending()).data.cases.find(row=>row.case_id===later.id);
    assert.equal(pendingRow.case_status,'Closed');assert.equal(pendingRow.pending_amount,20000);assert.equal(pendingRow.amount_to_pay,20000);
    assert.equal((await request('/api/payments/cash-pending',{cookie:other})).status,403);
    assert.equal((await request('/api/payments/cash-pending',{cookie:office})).status,403);
    const upi200=(await request(`/api/cases/${later.id}/payment-order`,{cookie:sales,body:{individual:true}})).data;
    assert.equal(upi200.amount,20000);assert.equal(new URL(upi200.upiIntent).searchParams.get('am'),'200.00');
    const lastCash=(await request(`/api/cases/${later.id}/cash-payment`,{cookie:sales,body:{amount:20000,requestId:randomUUID()}})).data.receipt;
    assert.ok(!(await pending()).data.cases.some(row=>row.case_id===later.id));
    assert.equal((await request(laterDoc.download_url,{cookie:sales})).status,200);
    // Extra charges belong only to the stable Main Branch sales account.
    for(const cookie of [other,admin,office]) assert.equal((await request('/api/cases',{cookie,body:{...payload,additionalPayment:2500}})).status,403);
    for(const additionalPayment of [-1,1.5,'2500',100000001]) assert.equal((await request('/api/cases',{cookie:sales,body:{...payload,additionalPayment}})).status,400);
    const extraCreated=await request('/api/cases',{cookie:sales,body:{...payload,discount:10000,additionalPayment:2500}});
    assert.equal(extraCreated.status,201,JSON.stringify(extraCreated.data));
    const extra=extraCreated.data.case,extraPath=`/api/cases/${extra.id}/additional-payment`;
    assert.equal(extra.amounts.total,52500);assert.equal(extra.payment.amount,52500);assert.equal(extra.additionalPayment,2500);
    assert.equal(extra.details._intakeAdditionalPayment,undefined);
    for(const cookie of [other,admin,office]) assert.equal((await request(extraPath,{cookie,body:{additionalPayment:4500}})).status,403);
    const changed=await request(extraPath,{cookie:sales,body:{additionalPayment:4500}});
    assert.equal(changed.status,200,JSON.stringify(changed.data));assert.equal(changed.data.case.amounts.total,54500);
    const changedOrder=(await request(`/api/cases/${extra.id}/payment-order`,{cookie:sales,body:{}})).data;
    assert.equal(new URL(changedOrder.upiIntent).searchParams.get('am'),'545.00');
    assert.equal((await request(`/api/payments/${extra.payment.id}/submit`,{cookie:sales,body:{utr:'888888888881'}})).status,409,'Old checkout cannot collect an outdated amount');
    assert.equal((await request(extraPath,{cookie:sales,body:{additionalPayment:4500}})).data.case.amounts.total,54500,'Retrying sets the same extra amount without duplicating it');
    assert.equal((await request(extraPath,{cookie:sales,body:{additionalPayment:0}})).data.case.amounts.total,50000);
    // Cash deposits retain their existing receipt; the extra charge only increases the balance.
    const extraCash=await create(10000),extraCashPath=`/api/cases/${extraCash.id}/additional-payment`;
    const cashRaised=await request(extraCashPath,{cookie:sales,body:{additionalPayment:2500}});
    assert.equal(cashRaised.status,200,JSON.stringify(cashRaised.data));
    assert.equal(cashRaised.data.case.cashPayment.total,62500);assert.equal(cashRaised.data.case.cashPayment.confirmedPaid,10000);assert.equal(cashRaised.data.case.cashPayment.amountToPay,52500);
    // A fully paid online case can receive a last-minute charge after completion.
    const paidLate=(await request('/api/cases',{cookie:sales,body:payload})).data.case;
    const paidOrder=(await request(`/api/cases/${paidLate.id}/payment-order`,{cookie:sales,body:{}})).data;
    assert.equal((await request(`/api/payments/${paidOrder.id}/submit`,{cookie:sales,body:{utr:'888888888882'}})).status,200);
    for(const doc of variant.documents.filter(d=>d.required)) await upload(paidLate.id,doc.label);
    const lateDocument=await complete(paidLate);
    const lateExtraPath=`/api/cases/${paidLate.id}/additional-payment`;
    const lateExtra=await request(lateExtraPath,{cookie:sales,body:{additionalPayment:7500}});
    assert.equal(lateExtra.status,200,JSON.stringify(lateExtra.data));
    assert.equal(lateExtra.data.case.amounts.total,67500);assert.equal(lateExtra.data.case.cashPayment.confirmedPaid,60000);assert.equal(lateExtra.data.case.cashPayment.amountToPay,7500);
    assert.ok(lateExtra.data.case.cashReceipts.some(p=>p.id===paidOrder.id),'The original UPI payment remains in history');
    await locked(paidLate,lateDocument);
    const extraBalance=(await request(`/api/cases/${paidLate.id}/payment-order`,{cookie:sales,body:{}})).data;
    assert.equal(extraBalance.amount,7500);assert.equal(extraBalance.gateway,'balance_upi');assert.equal(new URL(extraBalance.upiIntent).searchParams.get('am'),'75.00');
    assert.equal((await request(`/api/payments/${extraBalance.id}/submit`,{cookie:sales,body:{utr:'888888888883'}})).status,200);
    const settled=(await request(`/api/cases/${paidLate.id}`,{cookie:sales})).data.case;
    assert.equal(settled.cashPayment.confirmedPaid,67500);assert.equal(settled.cashPayment.releaseAllowed,true);
    assert.equal((await request(lateDocument.download_url,{cookie:sales})).status,200);
    assert.equal((await request(lateExtraPath,{cookie:sales,body:{additionalPayment:5000}})).status,409,'Confirmed charges cannot silently be reduced');
    const source=await PDFDocument.create();
    source.addPage([410,240]);
    const scan=Buffer.from(await source.save());
    const uploadManifest=[1,2,3,4].map(i=>({key:'page'+i,docType:'Other Documents',fileName:'Other '+i+'.pdf',mimeType:'application/pdf',size:scan.length}));
    const bundle=await request('/api/cases',{cookie:sales,body:{...payload,uploadManifest,cashPayment:{amount:60000}}});
    assert.equal(bundle.status,201,JSON.stringify(bundle.data));
    const base='/api/cases/'+bundle.data.case.id;
    for(const file of uploadManifest){
      const saved=await request(base+'/documents',{cookie:sales,body:{...file,uploadKey:file.key,content:scan.toString('base64'),deferMirrors:true}});
      assert.equal(saved.status,201,JSON.stringify(saved.data));
    }
    const target=variant.documents[0].label;
    const finish=await request(base+'/finish-uploads',{cookie:sales,body:{suggestions:{page1:target,page4:'PAN Card'}}});
    assert.equal(finish.data.case?.status,'Ready for Assignment',JSON.stringify(finish.data));
    const detail=(await request(base,{cookie:office})).data;
    assert.ok(detail.documents.some(d=>d.doc_type==='PAN Card'));
    assert.ok(detail.case.variant.documents.some(d=>d.label==='PAN Card'));
    const others=detail.documents.filter(d=>d.doc_type==='Other Documents');
    assert.deepEqual(others.map(d=>d.file_name).sort(),['Other Documents 1.pdf','Other Documents 2.pdf']);
    const body={documentId:others[0].id,label:target,name:'Customer proof'};
    assert.equal((await request(base+'/classify-document',{cookie:sales,body})).status,403);
    assert.equal((await request(base+'/classify-document',{cookie:office,body})).status,200);
    const moved=(await request(base,{cookie:office})).data.documents.find(d=>d.id===body.documentId);
    assert.equal(moved.file_name,'Customer proof.pdf');
    assert.equal(moved.doc_type,target);
    assert.equal((await request(moved.download_url,{cookie:office})).status,200);
    const combined=await request(moved.download_url+'?combined=1',{cookie:office});
    assert.equal(combined.status,200);
    assert.equal((await PDFDocument.load(combined.data)).getPageCount(),2);
    assert.equal((await request(moved.download_url+'?combined=1',{cookie:other})).status,403);
    const zip=Buffer.from((await request(base+'/download-all',{cookie:office})).data);
    assert.equal(zip.readUInt16LE(zip.length-12),3);
    assert.ok(zip.includes(Buffer.from('/'+target+'.pdf')));
    assert.ok(zip.includes(Buffer.from('/Other Documents ')));
    // Quoted services keep the original back-office quote and add the extra separately.
    const pfVariant=(await request('/api/services',{cookie:sales})).data.services.find(s=>s.slug==='pf-assistance').variants[0];
    const quotedPayload={...payload,variantId:pfVariant.id};
    assert.equal((await request('/api/cases',{cookie:sales,body:{...quotedPayload,additionalPayment:5000}})).status,400);
    const quoted=(await request('/api/cases',{cookie:sales,body:quotedPayload})).data.case,quotedPath=`/api/cases/${quoted.id}`;
    for(const doc of pfVariant.documents.filter(d=>d.required)) await upload(quoted.id,doc.label);
    assert.equal((await request(quotedPath+'/submit-review',{cookie:sales,body:{}})).status,200);
    assert.equal((await request(quotedPath+'/set-quote',{cookie:office,body:{amount:90000,reason:'Synthetic PF quote fixture'}})).status,200);
    const quotedExtra=await request(quotedPath+'/additional-payment',{cookie:sales,body:{additionalPayment:5000}});
    assert.equal(quotedExtra.status,200,JSON.stringify(quotedExtra.data));
    assert.equal(quotedExtra.data.case.quote.amount,90000);assert.equal(quotedExtra.data.case.amounts.total,95000);
    assert.equal((await request(quotedPath+'/payment-order',{cookie:sales,body:{}})).data.amount,95000);

    const agreed={...payload,finalPayment:43215,collectionMethod:'online'};
    const branchServices=async()=> (await request('/api/services',{cookie:sales})).data.services;
    const catalog=await branchServices();
    const udyam=catalog.find(s=>s.slug==='udyam-aadhaar').variants[0];
    assert.deepEqual(udyam.fields,[]);
    assert.ok(udyam.documents.some(d=>d.required && d.templateUrl==='/downloads/udyam-aadhaar-information.pdf'));
    assert.ok(catalog.every(service=>service.variants.every(v=>!v.needsQuote)));
    const passport=catalog.find(s=>s.slug==='passport').variants.find(v=>v.name==='Above 60');
    const manual={...payload,variantId:passport.id,details:{'Applicant age':'Above 60'},finalPayment:270000,paidNow:270000,collectionMethod:'other_qr'};
    for(const cookie of [other,admin])assert.equal((await request('/api/cases',{cookie,body:manual})).status,403);
    const paidPassport=await request('/api/cases',{cookie:sales,body:manual});
    assert.equal(paidPassport.status,201,paidPassport.data.error);
    assert.equal(paidPassport.data.case.amounts.total,270000);
    assert.equal(paidPassport.data.case.cashPayment.amountToPay,0);
    const ration=catalog.find(s=>s.slug==='ration-card').variants[0];
    const fixed=await request('/api/cases',{cookie:sales,body:{...agreed,variantId:ration.id,details:{'Add a member?':'No'}}});
    assert.equal(fixed.status,201,fixed.data.error);
    assert.equal(fixed.data.case.amounts.total,43215);
    assert.equal(fixed.data.case.quote,null);
    const after=(await branchServices()).flatMap(s=>s.variants).find(v=>v.id===passport.id);
    assert.deepEqual(after.amounts,passport.amounts);
    for(const slug of ['passport','domicile-certificate']){
      const rates=catalog.find(s=>s.slug===slug).variants.map((v,i)=>({variantId:v.id,price:12300+i}));
      const save=rates=>request('/api/admin/pricing',{cookie:admin,body:{salesUserId:CASH_SALES_ID,rates}});
      assert.equal((await save(rates)).status,200);
      assert.equal((await save([{...rates[0],price:99999},{...rates[1],price:0}])).status,400);
      const saved=(await request('/api/admin/pricing',{cookie:admin})).data.overrides;
      for(const rate of rates)assert.equal(saved.find(o=>o.sales_user_id===CASH_SALES_ID && o.variant_id===rate.variantId).price,rate.price);
    }
    assert.equal((await request('/api/cases',{cookie:other,body:agreed})).status,403);
    assert.equal((await request('/api/cases',{cookie:sales,body:{...agreed,finalPayment:0}})).status,400);
    {
      const pending={...agreed,finalPayment:50000,collectionMethod:'pending',clientRequestId:randomUUID()};
      const created=await request('/api/cases',{cookie:sales,body:pending});
      assert.equal(created.status,201);
      const item=created.data.case;
      assert.equal(item.cashPayment.confirmedPaid,0);assert.equal(item.cashReceipts.length,0);assert.equal(item.cashPayment.amountToPay,50000);
      const path='/api/cases/'+item.id;
      assert.equal((await request(path+'/balance-statement',{cookie:sales})).response.headers.get('content-type'),'application/pdf');
      for(const [amount,due] of [[20000,30000],[30000,0]]){
        const b={amount,expectedBalance:amount+due,requestId:randomUUID()};
        const result=await request(path+'/cash-payment',{cookie:sales,body:b});
        assert.equal(result.data.case.cashPayment.pendingAmount,due);
        assert.equal(result.data.case.cashReceipts.length,due?1:2);
      }
    }
    for(const collectionMethod of ['cash','other_qr']){
      const partial={...agreed,collectionMethod,finalPayment:50000,paidNow:20000,clientRequestId:randomUUID()};
      for(const paidNow of [0,-1,50001,0.5]){
        assert.equal((await request('/api/cases',{cookie:sales,body:{...partial,paidNow}})).status,400);
      }
      const create=()=>request('/api/cases',{cookie:sales,body:partial});
      const c=(await create()).data.case;
      assert.equal(c.cashPayment.awaitingVerification,0);
      assert.equal(c.cashPayment.processingAllowed,true);
      assert.equal(c.cashPayment.releaseAllowed,false);
      assert.equal(c.cashPayment.confirmedPaid,20000);
      const receipt=(await request('/api/payments/'+c.cashReceipts[0].id+'/receipt',{cookie:sales})).data;
      assert.equal(receipt.balance.pendingAmount,30000);
      assert.equal(c.cashPayment.amountToPay,30000);
      assert.equal((await create()).data.case.cashReceipts.length,1);
      const path='/api/cases/'+c.id+'/cash-payment';
      const final={gateway:collectionMethod,amount:30000,expectedBalance:30000,requestId:randomUUID()};
      assert.equal((await request(path,{cookie:sales,body:{...final,expectedBalance:50000}})).status,409);
      const results=await Promise.all([final,{...final,requestId:randomUUID()}].map(body=>request(path,{cookie:sales,body})));
      assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
      const settled=results.find(r=>r.status===201).data.case;
      assert.equal(settled.cashPayment.amountToPay,0);
      assert.equal(settled.cashReceipts.length,2);
      assert.equal(settled.cashPayment.releaseAllowed,true);
    }
    assert.equal((await request('/api/cases',{cookie:sales,body:{...agreed,paidNow:100}})).status,400);
    for(const collectionMethod of ['cash','other_qr','online']) {
      const result=await request('/api/cases',{cookie:sales,body:{...agreed,collectionMethod}});
      assert.equal(result.status,201,JSON.stringify(result.data));
      const item=result.data.case;
      assert.equal(item.amounts.total,43215);
      if(collectionMethod==='online') {
        const order=(await request('/api/cases/'+item.id+'/payment-order',{cookie:sales,body:{}})).data;
        assert.equal(new URL(order.upiIntent).searchParams.get('am'),'432.15');
        assert.ok(order.qrDataUrl);
        const paid=await request('/api/payments/'+order.id+'/submit',{cookie:sales,body:{utr:'765432109876'}});
        assert.equal(paid.data.payment?.status,'PAID',JSON.stringify(paid.data.error));
      } else assert.equal(item.cashReceipts[0].method,collectionMethod==='cash'?'Cash':'Paid to Other QR');
      for(const doc of variant.documents.filter(d=>d.required)) assert.equal((await upload(item.id,doc.label)).status,201);
      const ready=(await request('/api/cases/'+item.id,{cookie:office})).data.case;
      assert.equal(ready.payment_state,'paid');
      assert.equal(ready.status,'Ready for Assignment');
    }
    const caseIds=[];
    for(const finalPayment of [12025,35000]) caseIds.push((await request('/api/cases',{cookie:sales,body:{...agreed,finalPayment}})).data.case.id);
    const batchOrder=(await request('/api/payments/batch',{cookie:sales,body:{caseIds}})).data;
    assert.equal(new URL(batchOrder.upiIntent).searchParams.get('am'),'470.25');
    const receipt=await request('/api/payments/'+batchOrder.id+'/submit',{cookie:sales,body:{utr:'765432109875'}});
    assert.equal(receipt.data.payment.status,'PAID');
  } finally {child.kill();}
});
