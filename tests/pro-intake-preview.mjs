import {chromium} from 'playwright';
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

test('Pro and Regular bilingual intake in Chromium',{timeout:180000},async()=>{
  const root=mkdtempSync(join(tmpdir(),'service-lifecycle-')),port=await testPort(),origin=`http://localhost:${port}`;
  const child=spawn(process.execPath,['server.js'],{env:{...process.env,NODE_ENV:'test',VERCEL:'',DATABASE_URL:'',SUPABASE_URL:'',SUPABASE_SECRET_KEY:'',PORT:String(port),DATABASE_PATH:join(root,'test.sqlite'),STORAGE_PATH:join(root,'files'),SHEETS_MODE:'demo',TEST_PRICING_MODE:'true',SESSION_SECRET:'isolated-full-lifecycle-secret-32-characters',APP_ORIGIN:origin},stdio:['ignore','pipe','pipe']});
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
    for(const service of services)for(const [i,v] of service.variants.entries()){
      if(['passport','domicile-certificate','food-license','gazette','income-certificate'].includes(service.slug))
        await ok('/api/admin/pricing',{cookie:admin,body:{salesUserId:salesUser.id,variantId:v.id,price:50000+i*10000,...(service.slug==='income-certificate'?{noReportPrice:75000}:{})}});
    }
    const executablePath=['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
    const evidence=join('deliverables','pro-intake-qa');
    mkdirSync(evidence,{recursive:true});
    const browser=await chromium.launch({executablePath});
    try{
      for(const width of [360,1280])for(const role of ['pro','branch','admin','regular']){
        const regular=role==='regular';
        await ok('/api/admin/pricing',{cookie:admin,body:{salesUserId:salesUser.id,intakeVersion:regular?'beginner':'pro'}});
        const context=await browser.newContext({viewport:{width,height:850},hasTouch:width===360});
        const cookie=role==='admin'?admin:role==='branch'?branch:sales;
        await context.addCookies([{url:origin,name:'so_session',value:cookie.slice(cookie.indexOf('=')+1)}]);
        await context.addInitScript(()=>{window.print=()=>{window.printRequested=true;};});
        const page=await context.newPage(),errors=[];
        page.on('pageerror',e=>errors.push(e.message));
        page.on('dialog',d=>{if(d.message().includes('Resume the last saved application'))errors.push(d.message());return d.accept();});
        page.setDefaultTimeout(6000);
        await page.goto(origin);
        await page.locator('.profile-button').waitFor();
        console.log(width,role);
        if(role==='admin'){
          await page.evaluate(()=>window.setView('pricing'));
          await page.locator('#pricingSalesperson').selectOption(salesUser.id);
          const pending=context.waitForEvent('page');
          await page.locator('[onclick="printRates()"]').click();
          const popup=await pending;
          await popup.locator('tbody tr').first().waitFor();
          assert.equal(await popup.locator('tbody tr').count(),27);
          assert.match(await popup.locator('body').innerText(),/पासपोर्ट/);

          await popup.pdf({path:join(root,'rates.pdf')});
          await popup.screenshot({path:join(evidence,'rates-'+width+'.png'),fullPage:true});
          await context.close();continue;
        }
        const start=async()=>{await page.locator('.new-case-button').first().click();await page.locator('#name').waitFor();};
        await start();
        assert.equal(await page.locator('.steps .step').count(),regular?3:2);
        assert.equal(await page.locator('#address').count(),regular?1:0);
        await page.fill('#name','Sample Applicant');
        await page.fill('#mobile','9876543210');
        if(regular)await page.locator('#wizard .form-actions .primary').click();
        const select=slug=>page.selectOption('#service',services.find(s=>s.slug===slug).id);
        const field=page.locator('#serviceFields select');
        if(regular){
          await select('food-license');assert.ok(await page.locator('#serviceFields input').count()>1);
          await select('udyam-aadhaar');assert.doesNotMatch(await page.locator('#serviceFields').innerText(),/Business turnover/);
          await context.close();continue;
        }
        for(const service of services){
          await select(service.slug);
          if(role==='pro'){
            await page.click('#drawer [data-intake-language="mr"]');
            assert.equal(await page.locator('#service option:checked').innerText(),IntakeRules.names[service.slug]);
            if(service.slug==='passport')await page.screenshot({path:join(evidence,'passport-mr-'+width+'.png')});
            await page.click('#drawer [data-intake-language="en"]');
          }
          if(['gazette','domicile-certificate'].includes(service.slug)){
            await field.selectOption('No');assert.equal(await page.locator('#svcInfo .correction-notice').count(),1);
            await field.selectOption('Yes');assert.equal(await page.locator('#svcInfo .correction-notice').count(),0);
          }
          if(service.slug==='passport')for(const age of IntakeRules.bands)await field.selectOption(age);
          if(service.slug==='pf-assistance'){
            const password=page.locator('#serviceFields input[type=password]');
            await password.fill('SyntheticOnly');
            await page.locator('#serviceFields button[aria-pressed]').click();
            assert.equal(await password.count(),0);
            await page.locator('#serviceFields button[aria-pressed]').click();
            assert.equal(await password.inputValue(),'SyntheticOnly');
          }
        }
        await select('food-license');
        const variant=page.locator('#requestVariant select');
        for(const index of [0,4,1])await variant.selectOption({index});
        if(role==='pro'){
          await page.locator('#compiledPDF').setInputFiles('public/assets/brand/app-512.png');
          const image=page.locator('.photo-frame img');
          await image.waitFor();
          await image.scrollIntoViewIfNeeded();
          const box=await image.boundingBox();
          await page.mouse.move(box.x+box.width*.1,box.y+box.height*.1);
          await page.mouse.down();
          await page.mouse.move(box.x+box.width*.9,box.y+box.height*.9,{steps:5});
          await page.mouse.up();
          const corner=page.locator('[data-crop-corner="0"]');
          await corner.waitFor();
          assert.ok(parseFloat(await corner.evaluate(el=>el.style.left))>5);
          await page.click('[data-crop="save"]');
          await page.locator('.scanner:not([inert])').waitFor();
          await page.getByRole('button',{name:'Cancel',exact:true}).last().click();
        }
        await page.locator('#compiledPDF').setInputFiles('public/downloads/food-license-information.pdf');
        await page.locator('.scan-name').first().waitFor({timeout:15000});

        await page.locator('#consent').waitFor();
        if(role==='branch'){
          await page.fill('#reviewFinalPayment','500');
          for(const method of ['cash','other_qr']){
            await page.selectOption('.cash-review-panel select:first-of-type >> nth=0',method);
            await page.selectOption('#collectionSize','partial');
            await page.fill('#paidNow','200');
            assert.match(await page.locator('#pendingNow').innerText(),/300/);
          }
          await page.locator('#pendingNow').scrollIntoViewIfNeeded();
          await page.screenshot({path:join(evidence,'branch-'+width+'.png')});
          await page.locator('.cash-review-panel select').first().selectOption('online');
          assert.equal(await page.locator('#paidNow').count(),0);
          await page.locator('.cash-review-panel select').first().selectOption('cash');
          await page.selectOption('#collectionSize','partial');
          await page.fill('#paidNow','200');
          await page.check('#consent');
          const created=page.waitForResponse(r=>r.url()===origin+'/api/cases' && r.request().method()==='POST');
          await page.locator('.intake-review-actions .primary').click();
          const record=(await (await created).json()).case;
          assert.equal(record.cashPayment.amountToPay,30000);
          await page.locator('.cash-balance-form').first().waitFor();
          await page.selectOption('.cash-balance-form [name=gateway]','other_qr');
          const balance=page.waitForResponse(r=>r.url().endsWith('/cash-payment'));
          await page.locator('.cash-balance-form button').first().click();
          const paid=await (await balance).json();
          assert.equal(paid.case.cashPayment.releaseAllowed,false);
          assert.equal(paid.case.cashReceipts.filter(p=>p.status==='PAID').length,1);
          const pendingQR=paid.case.cashReceipts.find(p=>p.status==='AWAITING_VERIFICATION');
          await ok('/api/payments/'+pendingQR.id+'/verify',{cookie:admin,body:{}});
          assert.equal((await ok('/api/cases/'+record.id,{cookie:branch})).case.cashPayment.releaseAllowed,true);
          const pdf=await fetch(origin+'/api/payments/'+pendingQR.id+'/receipt?format=pdf',{headers:{cookie:branch}});
          assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0,4).toString(),'%PDF');
        }else{
          assert.match(await page.locator('#reviewTotalPayable').innerText(),/600/);
          await page.locator('.section-links button').first().click();
          assert.equal(await page.inputValue('#name'),'Sample Applicant');
          await page.locator('#requestDocuments').scrollIntoViewIfNeeded();
          const before=await page.evaluate(()=>window.scrollY);
          await page.locator('#compiledPDF').setInputFiles('public/downloads/food-license-information.pdf');
          await page.locator('#requestDocuments .scan-name').nth(1).waitFor({timeout:15000});
          assert.ok(Math.abs(await page.evaluate(()=>window.scrollY)-before)<5);
          if(width===1280){
            await page.check('#consent');
            let attempts=0,key;
            await page.route('**/api/cases',async route=>{
              if(route.request().method()!=='POST')return route.continue();
              const id=route.request().postDataJSON().clientRequestId;
              if(!attempts++){key=id;return route.fulfill({status:503,json:{error:'Test interruption'}});}
              assert.equal(id,key);
              await new Promise(r=>setTimeout(r,1400));await route.continue();
            });
            await page.locator('.intake-review-actions .primary').click();
            await page.locator('#submissionStatus button').first().click();
            assert.equal(await page.locator('#wizard').count(),0);
            await page.locator('.checkout-cancel').waitFor({timeout:16000});
            await page.route('**/cancel?compact=1',async route=>{
              await new Promise(r=>setTimeout(r,1400));await route.continue();
            });
            const cancelled=page.waitForResponse(r=>r.url().endsWith('/cancel?compact=1'));
            await page.locator('.checkout-cancel').click();
            assert.equal(await page.locator('.payment-overlay').count(),0);
            const cancelledData=await (await cancelled).json();
            assert.equal(cancelledData.payment.status,'CANCELLED');
            const saved=(await ok('/api/cases',{cookie})).cases.filter(c=>c.id==='case_'+key);
            assert.equal(saved.length,1);
            await page.evaluate(id=>window.showPayment(id),cancelledData.payment.id);
            await page.locator('.payment-checkout').waitFor();
            await page.evaluate(()=>window.closeDrawer());
            console.log('Delayed submission retry, checkout cancellation and reopening passed');
          }
          await page.reload();await start();
          for(const field of ['#name','#mobile','#service'])assert.equal(await page.inputValue(field),'');
          assert.equal(await page.locator('#requestDocuments .scan-name').count(),0);
        }
        assert.deepEqual(errors,[]);
        await context.close();
      }
    }finally{await browser.close();}
  }finally{child.kill();}
});
