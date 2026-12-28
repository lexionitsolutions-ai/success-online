import {chromium} from 'playwright';
import {existsSync} from 'node:fs';

import {testPort} from './test-port.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {confirmTestReceiver} from './payment-fixture.js';


test('Admin service builder and applicant forms',{timeout:180000},async()=>{
  const root=mkdtempSync(join(tmpdir(),'service-lifecycle-')),port=await testPort(),origin=`http://localhost:${port}`;
  const child=spawn(process.execPath,['server.js'],{env:{...process.env,NODE_ENV:'test',VERCEL:'',DATABASE_URL:'',SUPABASE_URL:'',SUPABASE_SECRET_KEY:'',PORT:String(port),DATABASE_PATH:join(root,'test.sqlite'),STORAGE_PATH:join(root,'files'),SHEETS_MODE:'demo',TEST_PRICING_MODE:'false',SESSION_SECRET:'isolated-full-lifecycle-secret-32-characters',APP_ORIGIN:origin},stdio:['ignore','pipe','pipe']});
  let errors='';child.stderr.on('data',d=>errors+=d);
  try {
    await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error(errors || 'Startup timed out')),15000);child.stdout.on('data',d=>{if(String(d).includes('running')){clearTimeout(timer);resolve();}});child.on('exit',()=>{clearTimeout(timer);reject(Error(errors));});});
    async function request(path,{cookie,body,method=body?'POST':'GET'}={}) {const response=await fetch(origin+path,{method,headers:{'content-type':'application/json',...(cookie?{cookie}:{})},body:body?JSON.stringify(body):undefined});return {response,status:response.status,data:await response.json().catch(()=>({}))};}
    async function ok(path,options) {const r=await request(path,options);assert.ok(r.response.ok,`${path}: ${r.status} ${JSON.stringify(r.data)}`);return r.data;}
    async function login(username) {const r=await request('/api/login',{body:{username,password:'Demo@12345'}});assert.equal(r.status,200);return {cookie:r.response.headers.get('set-cookie').split(';')[0],user:r.data.user};}
    const {cookie:admin}=await login('admin01'),{cookie:sales}=await login('sales01');
    await confirmTestReceiver(request,admin);
    const guest=(await request('/api/public/session',{body:{}})).response.headers.get('set-cookie').split(';')[0];
    for(const cookie of [sales,guest])assert.equal((await request('/api/admin/services',{cookie,body:{}})).status,403);
    const browser=await chromium.launch({channel:'chrome'});
    try{
      const page=await browser.newPage({viewport:{width:1280,height:850}});
      const pageErrors=[];page.on('pageerror',err=>{console.error(err.message);pageErrors.push(err.message);});
      page.setDefaultTimeout(6500);
      await page.context().addCookies([{url:origin,name:'so_session',value:admin.split('=')[1]}]);
      await page.goto(origin);
      await page.locator('.nav [data-view=createService]').click();
      const box=page.locator('.service-builder'),button=action=>box.locator('[data-action='+action+']').first();
      const next=()=>box.locator('[type=submit]').click();
      const check=async name=>{
        for(const width of [320,390,1280]){
          await page.setViewportSize({width,height:width===320?650:800});
          assert.ok(await box.evaluate(el=>[el,...el.querySelectorAll('header,footer,.sb-body')].every(n=>n.scrollWidth<=n.clientWidth+1)),name+' overflow '+width);
          if(process.env.BUILDER_PREVIEW&&width!==320)await page.screenshot({path:join(tmpdir(),name+width+'.png')});
        }
      };
      await box.locator('[data-key=name]').fill('Police Bharti');
      await check('service');await next();
      await button('add').click();
      await box.locator('[data-prop=label]').fill('District');
      await box.locator('select').selectOption('select');
      await box.locator('textarea').fill('Pune\nNagpur');
      await box.locator('[data-key=sameQuestions]').uncheck();
      await box.locator('[data-list=Pro] select').selectOption('tel');
      await box.locator('[data-list=Pro] [data-prop=label]').fill('Alternate contact');
      await check('questions');await next();
      await button('add').click();
      await box.locator('[data-prop=label]').fill('Education certificate');
      await check('documents');await next();
      await box.locator('[data-key=regularPrice]').fill('450');
      await box.locator('[data-key=samePrice]').uncheck();
      await box.locator('[data-key=proPrice]').fill('350');
      await check('prices');
      const created=page.waitForResponse(r=>r.url()===origin+'/api/admin/services'&&r.request().method()==='POST');
      await next();
      const response=await created;
      assert.equal(response.status(),201,await response.text());
      const body=response.request().postDataJSON();
      assert.equal((await request('/api/admin/services',{cookie:admin,body})).status,409);
      await page.locator('.service-card').filter({hasText:'Police Bharti'}).waitFor();
      for(const cookie of [guest,sales]){
        const pro=cookie===sales;
        const services=(await ok('/api/services',{cookie})).services;
        const service=services.find(s=>s.name==='Police Bharti');
        assert.equal(service.variants.length,1);
        const [v]=service.variants;
        assert.equal(v.name,pro?'Pro':'Regular');
        assert.equal(v.amounts.total,pro?35000:45000);
        const payload={variantId:v.id,customer:{name:'Synthetic Applicant',mobile:'9876543210'},details:pro?{'Alternate contact':'123'}:{District:'Other'},consent:true};
        assert.equal((await request('/api/cases',{cookie,body:payload})).status,400);
        payload.details=pro?{'Alternate contact':'9876543210'}:{District:'Pune'};
        const result=await ok('/api/cases',{cookie,body:payload});
        assert.equal(result.case.amounts.total,v.amounts.total);
        const applicant=await browser.newPage({viewport:{width:375,height:780}});
        applicant.on('pageerror',e=>{console.log(e.message);pageErrors.push(e.message);});
        applicant.setDefaultTimeout(6500);
        await applicant.context().addCookies([{url:origin,name:cookie.split('=')[0],value:cookie.split('=')[1]}]);
        await applicant.goto(origin+(pro?'':'/customer'));
        assert.equal(await applicant.locator('[data-view=createService]').count(),0);
        if(pro)await applicant.locator('.new-case-button').first().click();
        await applicant.locator('.service-choices button').filter({hasText:'Police Bharti'}).click();
        await applicant.fill('#name','Test Applicant');await applicant.fill('#mobile','9876543210');
        await applicant.click('#wizard .form-actions .primary');
        if(pro){
          await applicant.fill('#serviceFields input','9876543210');
          await applicant.getByText('Upload all documents',{exact:true}).waitFor();
          await applicant.locator('#compiledPDF').setInputFiles('public/downloads/passport-information.pdf');
          await applicant.locator('.scan-name').first().waitFor({timeout:15000});
          await applicant.click('#wizard .form-actions .primary');
          await applicant.locator('#reviewTotalPayable').waitFor();
        }else{
          await applicant.locator('#serviceFields select').selectOption('Pune');
          await applicant.locator('.upload-list').getByText('Education certificate',{exact:false}).first().waitFor();
          await applicant.locator('.upload-list input[type=file]').first().setInputFiles('public/downloads/passport-information.pdf');
          await applicant.click('#wizard .form-actions .primary');
          await applicant.locator('#reviewTotalPayable').waitFor();
        }
        assert.match(await applicant.locator('#reviewTotalPayable').innerText(),pro?/350/:/450/);
        await applicant.close();
      }
      const questions=['text','textarea','email','date','digits'].map(type=>({label:'Field '+type,type}));
      const config={questions,price:22550};
      const extra={name:'Additional test form',Regular:config,Pro:config,documents:[]};
      assert.equal((await request('/api/admin/services',{cookie:admin,body:{...extra,Pro:{...config,price:-1}}})).status,400);
      await ok('/api/admin/services',{cookie:admin,body:extra});
      const [v]=(await ok('/api/services',{cookie:sales})).services.find(s=>s.name===extra.name).variants;
      const answers={'Field text':'Short','Field textarea':'Long text','Field email':'sample@example.com','Field date':'2026-12-28','Field digits':'000456'};
      const submit=details=>request('/api/cases',{cookie:sales,body:{variantId:v.id,details,customer:{name:'Test Applicant',mobile:'9876543210'},consent:true}});
      for(const [type,value] of [['digits','1e5'],['email','invalid'],['date','2026-02-31'],['text','']]){
        assert.equal((await submit({...answers,['Field '+type]:value})).status,400);
      }
      const result=await submit(answers);
      assert.equal(result.status,201,result.data.error);
      assert.equal(result.data.case.amounts.total,22550);
      const extraCase=result.data.case;
      await page.reload();
      await page.locator('.nav [data-view=services]').click();
      const cards=page.locator('.service-card');
      await page.locator('.service-card').filter({hasText:extra.name}).waitFor();
      assert.ok(await cards.count()>=18);
      const card=cards.filter({hasText:extra.name});
      const path='/api/admin/services/'+extraCase.service.id;
      assert.equal((await request(path,{cookie:sales})).status,403);
      const old=await ok(path,{cookie:admin});
      await card.getByText('Edit service',{exact:true}).click();
      const editor=page.locator('.service-editor');
      await editor.locator('[data-prop=name]').fill('Updated test form');
      await editor.getByText('Questions',{exact:true}).click();
      await editor.locator('[data-mode]').selectOption('Pro');
      await editor.getByText('Delete question',{exact:true}).first().click();
      await editor.locator('[data-action=add]').click();
      await editor.locator('[data-prop=label]').fill('New answer');
      await editor.locator('[data-action=collapse]').click();
      await page.setViewportSize({width:360,height:760});
      assert.ok(await editor.evaluate(el=>el.scrollWidth<=el.clientWidth));
      if(process.env.BUILDER_PREVIEW)await page.screenshot({path:join(tmpdir(),'service-edit.png')});
      await editor.getByText('Pricing',{exact:true}).click();
      await editor.locator('label').filter({hasText:'Pro'}).locator('input').fill('325');
      await editor.getByText('Save changes').click();
      const updated=cards.filter({hasText:'Updated test form'});
      await updated.waitFor();
      if(process.env.BUILDER_PREVIEW){await updated.scrollIntoViewIfNeeded();await page.screenshot({path:join(tmpdir(),'service-actions.png')});}
      assert.equal((await request(path,{cookie:admin,body:old,method:'PUT'})).status,409);
      assert.equal((await request(path,{cookie:sales,body:old,method:'DELETE'})).status,403);
      const updatedCase=await submit({...answers,'New answer':'Yes'});
      assert.equal(updatedCase.status,201,updatedCase.data.error);
      assert.equal(updatedCase.data.case.amounts.total,32500);
      assert.equal(updatedCase.data.case.details['Field text'],undefined);
      assert.equal(updatedCase.data.case.details['New answer'],'Yes');
      await updated.getByText('Delete service').click();
      await editor.locator('button.delete-service').click();
      await editor.waitFor({state:'detached'});
      assert.equal((await submit(answers)).status,409);
      assert.equal((await ok('/api/cases/'+extraCase.id,{cookie:sales})).case.amounts.total,22550);
      const active=(await ok('/api/services',{cookie:sales})).services;
      assert.ok(!active.some(s=>s.id===extraCase.service.id));
      const builtIn=active.find(s=>s.slug==='passport');
      const editPath='/api/admin/services/'+builtIn.id;
      const passport=await ok(editPath,{cookie:admin});
      passport.name='Updated Passport';
      for(const v of passport.variants)if(v.forms.Pro)v.forms.Pro=[{label:'Additional notes',type:'text',required:false,choices:''}];
      await ok(editPath,{cookie:admin,method:'PUT',body:passport});
      const revised=(await ok('/api/services',{cookie:sales})).services.find(s=>s.id===builtIn.id);
      assert.equal(revised.name,passport.name);
      assert.deepEqual(revised.variants[0].fields.map(f=>f.label),['Additional notes']);
      await page.setViewportSize({width:1280,height:850});
      await page.reload();
      await page.locator('.nav [data-view=pending]').click();
      const pending=page.locator('tr').filter({hasText:extraCase.ref});
      await pending.getByText('Approve Case',{exact:true}).click();
      const approval=page.locator('#adminPaymentApproval');
      await approval.locator('select').selectOption('paid');
      await approval.locator('input[type=checkbox]').check();
      await approval.locator('textarea').fill('Synthetic payment confirmed in test');
      const confirmed=page.waitForResponse(r=>r.url().endsWith('/payment-exception'));
      await approval.locator('button').click();
      const approved=await confirmed;
      assert.equal(approved.status(),200,await approved.text());
      const {case:paid}=await approved.json();
      assert.equal(paid.status,'Admin Approved Payment Paid');
      assert.equal(paid.payment_state,'paid');
      const {cookie:office}=await login('backoffice01');
      assert.ok((await ok('/api/cases',{cookie:office})).cases.some(c=>c.id===extraCase.id));
      await ok('/api/cases/'+extraCase.id+'/claim',{cookie:office,body:{}});
      await page.reload();
      await page.locator('.nav [data-view=pending]').click();
      await page.locator('tr').filter({hasText:updatedCase.data.case.ref}).getByText('Approve Case',{exact:true}).click();
      await approval.locator('select').selectOption('pending');
      assert.equal(await approval.locator('input[type=checkbox]').isVisible(),false);
      await approval.locator('textarea').fill('Test payment still due');
      const sent=page.waitForResponse(r=>r.url().endsWith('/payment-exception'));
      await approval.locator('button').click();
      const {case:unpaid}=await (await sent).json();
      assert.equal(unpaid.status,'Admin Approved Payment Pending');
      assert.notEqual(unpaid.payment_state,'paid');
      assert.ok((await ok('/api/cases',{cookie:office})).cases.some(c=>c.id===unpaid.id));
      assert.deepEqual(pageErrors,[]);
    }finally{await browser.close();}
  }finally{child.kill();}
});
