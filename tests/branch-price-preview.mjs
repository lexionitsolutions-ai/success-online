import {chromium} from 'playwright';
import {existsSync} from 'node:fs';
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


test('Branch passport checkout with no default price',{timeout:180000},async()=>{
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
    const {cookie:admin}=await login('admin01');
    await confirmTestReceiver(request,admin);
    const {cookie}=await login('sales02');
    const services=(await ok('/api/services',{cookie})).services;
    const executablePath=['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
    const browser=await chromium.launch({executablePath});
    try{
      for(const width of [360,1280]){
        const context=await browser.newContext({viewport:{width,height:850},hasTouch:width===360});
        await context.addCookies([{url:origin,name:'so_session',value:cookie.slice(cookie.indexOf('=')+1)}]);
        const page=await context.newPage(),errors=[];
        page.on('pageerror',e=>errors.push(e.message));
        page.on('dialog',d=>{if(d.message().includes('Resume the last saved application'))errors.push(d.message());return d.accept();});
        page.setDefaultTimeout(6000);
        await page.goto(origin);
        await page.locator('.profile-button').waitFor();
        const start=async()=>{await page.locator('.new-case-button').first().click();await page.locator('#name').waitFor();};
        await start();
        await page.fill('#name','Sample Applicant');
        await page.fill('#mobile','9876543210');
        const select=slug=>page.selectOption('#service',services.find(s=>s.slug===slug).id);
        const field=page.locator('#serviceFields select');

        await select('passport');
        await field.selectOption('Above 60');
        const price=page.locator('#reviewFinalPayment');
        await price.fill('2700');
        await page.locator('.cash-review-panel select').first().selectOption('other_qr');
        await page.locator('#compiledPDF').setInputFiles('public/downloads/passport-information.pdf');
        await page.locator('.scan-name').first().waitFor({timeout:15000});
        await page.check('#consent');
        assert.equal(await price.inputValue(),'2700');
        assert.equal(await page.inputValue('#paidNow'),'2700.00');
        assert.equal(await page.locator('#inlineReview .intake-review-actions .primary').isEnabled(),true);
        const outgoing=page.waitForResponse(r=>r.url()===origin+'/api/cases'&&r.request().method()==='POST',{timeout:10000});
        await page.locator('#inlineReview .intake-review-actions .primary').click();
        const response=await outgoing;
        assert.equal(response.status(),201);
        const requestBody=response.request().postDataJSON();
        assert.equal(requestBody.finalPayment,270000);
        assert.equal(requestBody.collectionMethod,'other_qr');
        assert.equal(requestBody.paidNow,270000);
        assert.deepEqual(errors,[]);
        await context.close();
      }
    }finally{await browser.close();}
  }finally{child.kill();}
});
