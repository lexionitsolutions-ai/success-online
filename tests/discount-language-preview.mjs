import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync,mkdirSync} from 'node:fs';
import {chromium} from 'playwright';

// Use a real ES module: VM tests do not reproduce inline-handler scope errors.
const fixture = `
const fixtureOpenCase=openCase;
window.prepareDiscount = () => {
  me={id:'branch',role:'sales',discountsAllowed:true,cashPaymentsAllowed:true};
  services=[{id:'pan',name:'PAN Card',slug:'pan',variants:[{id:'variant',fields:[],documents:[],amounts:{serviceCharge:30000,officialFee:0,tax:0,total:30000}}]}];
  draft={step:4,serviceId:'pan',variantId:'variant',customer:{name:'Test Customer',mobile:'9876543210'},details:{},docs:{}};
  runUploadJob=async()=>{};
  refreshCaseUpdates=async()=>{};pay=async()=>{};
  api=async(path,options)=>{window.savedRequest={path,...options};return {case:{id:'saved',ref:'SO-TEST'}};};
  drawWizard();
};
window.prepareLanguage = () => {
  closeDrawer();
  document.body.insertAdjacentHTML('beforeend','<section id="languageFixture"><p>Services</p><p>Under Review</p><p>Requests being checked or processed</p><p>Ready to Assign</p><p>Ready for back office staff</p><p>Do you have any evidence of the new name?</p><p>Enter your full old name as shown on your documents.</p><p>Enter your full new name for the Gazette.</p><p>Accept Case</p><p>Admin Approved Payment Pending</p><input placeholder="Approval reason"><span data-language-preserve>Test Customer</span></section>');
};
window.prepareAdminApproval = () => {
  closeDrawer();me={id:'admin',role:'admin'};view='pending';openCase=fixtureOpenCase;
  const item={id:'pending-case',ref:'SO-PENDING',customer:{name:'Pending Customer',mobile:'9876543210'},service:{name:'PAN Card',slug:'pan'},variant:{name:'Application',documents:[]},sales:{id:'sales'},details:{},status:'Awaiting Payment',payment_state:'PENDING',document_state:'complete',amounts:{total:30000}};
  cases=[item];window.savedApproval=null;
  api=async(path,options)=>{
    if(path.endsWith('/payment-exception')) {window.savedApproval=options.body;item.adminPaymentApproval={by:'admin',reason:options.body.reason};item.status='Admin Approved Payment Pending';}
    return {case:item,documents:[],notes:[]};
  };
  document.querySelector('#app').innerHTML=caseTable(cases);
};
`;
const source=readFileSync('public/app.js','utf8').replace(/boot\(\);\s*$/,'')+fixture;
const server=createServer((req,res)=>{
  res.setHeader('content-type',req.url==='/app.js'||req.url==='/rules.js'?'text/javascript':'text/html');
  res.end(req.url==='/app.js'?source:req.url==='/rules.js'?readFileSync('public/intake-rules.js'): '<div id="app"></div><script src="/rules.js"></script><script type="module" src="/app.js"></script>');
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try {
  browser=await chromium.launch({headless:true,channel:process.env.PLAYWRIGHT_CHANNEL || 'chrome'});
  const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  for(const file of ['styles.css','mobile.css','payments.css','dashboard.css','workspace.css','brand.css']) await page.addStyleTag({content:readFileSync('public/'+file,'utf8')});
  await page.waitForFunction(()=>typeof window.prepareDiscount==='function');
  await page.evaluate(()=>window.prepareDiscount());
  await page.locator('#consent').check();
  await page.locator('#reviewFinalPayment').fill('325');
  assert.match(await page.locator('.intake-review-total').innerText(),/325.00/);
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.querySelector('.panel').scrollWidth<=document.querySelector('.panel').clientWidth),true);
  mkdirSync('deliverables/additional-payment',{recursive:true});
  await page.screenshot({path:'deliverables/additional-payment/review-mobile.png',fullPage:true});
  await page.setViewportSize({width:1280,height:720});
  await page.getByLabel('Choose payment method').selectOption('online');
  await page.locator('#consent').check();
  await page.getByRole('button',{name:'Create & pay',exact:true}).click();
  await page.waitForFunction(()=>window.savedRequest);
  assert.equal(await page.evaluate(()=>window.savedRequest.body.finalPayment),32500);
  assert.equal(await page.evaluate(()=>window.savedRequest.body.collectionMethod),'online');
  await page.evaluate(()=>window.prepareLanguage());
  await page.evaluate(()=>window.setIntakeLanguage('mr'));
  const marathi=await page.locator('#languageFixture').innerText();
  for(const english of ['Services','Under Review','Ready to Assign','Do you have any evidence','Enter your full','Accept Case','Admin Approved']) assert.ok(!marathi.includes(english),english);
  assert.match(marathi,/नवीन नावाचा काही पुरावा आहे का/);
  assert.match(marathi,/Test Customer/);
  assert.equal(await page.locator('#languageFixture input').getAttribute('placeholder'),'मंजुरीचे कारण');
  await page.evaluate(()=>window.setIntakeLanguage('en'));
  assert.match(await page.locator('#languageFixture').innerText(),/Do you have any evidence of the new name/);
  await page.evaluate(()=>window.prepareAdminApproval());
  await page.getByRole('button',{name:'Approve Case',exact:true}).click();
  await page.locator('#adminPaymentApproval textarea').fill('Payment confirmation delayed');
  await page.locator('#adminPaymentApproval').getByRole('button',{name:'Approve Case',exact:true}).click();
  await page.waitForFunction(()=>window.savedApproval);
  assert.equal(await page.evaluate(()=>window.savedApproval.reason),'Payment confirmation delayed');
  await page.locator('#drawer .correction-notice').filter({hasText:'Admin Approved Payment Pending'}).waitFor();
  assert.match(await page.locator('#drawer .case-summary').innerText(),/PENDING/);
  assert.match(await page.locator('#drawer .workflow-box').innerText(),/Move case forward/);
  assert.deepEqual(errors,[]);
  console.log('Passed Final Payment submission, mobile layout, Marathi labels and admin approval.');
} finally {await browser?.close();await new Promise(resolve=>server.close(resolve));}

