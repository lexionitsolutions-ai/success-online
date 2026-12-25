// Synthetic browser fixtures only. No live cases, payments or WhatsApp messages.
import {chromium} from 'playwright';
import {readFileSync,mkdirSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {serviceCatalog} from '../service-catalog.js';

const root='deliverables/public-customer-preview';mkdirSync(root,{recursive:true});
const executable=process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const browser=await chromium.launch({headless:true,...(executable?{executablePath:executable}:{})});
const services=serviceCatalog.map((s,i)=>({...s,id:'svc'+i,variants:[{id:'var'+i,name:'Application',fields:s.fields || [],documents:s.documents || [],amounts:{serviceCharge:100,officialFee:0,tax:0,total:100}}]}));
try {
  for(const width of [320,390,1280]) {
    const context=await browser.newContext({viewport:{width,height:900}});
    const guest={id:'guest_preview',publicCustomer:true,name:'Customer',role:'sales'};
    let user=null,submitted=false,uploads=0;
    const service=services.find(s=>s.slug==='pan'),variant=service.variants[0];
    const doc={id:'final',case_id:'case1',doc_type:'Received Document',file_name:'completed.pdf',mime_type:'application/pdf',state:'uploaded',version:1,download_url:'/api/documents/final/download'};
    const item={id:'case1',ref:'SO-2026-000001',customer:{name:'Asha Patil',mobile:'9876543210'},publicCustomerContact:{number:'919123456789',channel:'device',consentAt:new Date().toISOString()},sales:guest,backoffice:{id:'office',name:'Back Office'},status:'Closed',payment_state:'paid',document_state:'complete',service,variant,details:{},amounts:variant.amounts,received_document:doc,created_at:new Date().toISOString(),updated_at:new Date().toISOString()};
    const intakeItem={...item,status:'Draft',payment_state:'unpaid',received_document:null,downloadCode:'aabbccddeeff112233445566'};
    const payment={id:'payment1',case_id:'case1',status:'PENDING',gateway:'direct_upi',amount:100,payee_name:'Success Online',service_name:'PAN Card',customer_name:'Asha Patil',gateway_order_id:'ORDER-TEST',upi_id:'test@upi',upiIntent:'upi://pay?pa=test@upi&am=1.00',expires_at:new Date(Date.now()+3600000).toISOString(),qrDataUrl:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jM0cAAAAASUVORK5CYII=',attempts:[]};
    await context.addInitScript(()=>{
      navigator.canShare=()=>true;
      navigator.share=async data=>{window.testShare={count:data.files.length,name:data.files[0].name,type:data.files[0].type};};
    });
    await context.route('**/*',route=>{
      const path=new URL(route.request().url()).pathname;
      const json=(body,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
      if(path==='/api/me') return json({user},user?200:401);
      if(path==='/api/public/session') {user=guest;return json({user},201);}
      if(path==='/api/services') return json({services});
      if(path==='/api/cases' && route.request().method()==='POST') {submitted=true;return json({case:intakeItem},201);}
      if(path==='/api/cases') return json({cases:user?.role==='backoffice'?[item]:submitted?[intakeItem]:[]});
      if(path==='/api/cases/case1/documents') return json({documentId:'upload'+(++uploads)});
      if(path==='/api/cases/case1/finish-uploads') return json({case:{...intakeItem,uploads:{complete:true}}});
      if(path==='/api/cases/case1/payment-order') return json(payment);
      if(path==='/api/public/documents') {const b=route.request().postDataJSON();return json(b.mobile==='9876543210'?{message:'Your completed documents are ready to download.',documents:[{ref:item.ref,service:'PAN Card',fileName:'completed.pdf',downloadUrl:'/api/documents/final/download'}]}:{message:'No completed document is available.',documents:[]});}
      if(path==='/api/cases/case1') return json({case:item,documents:[doc],notes:[]});
      if(path==='/api/documents/final/download') return route.fulfill({contentType:'application/pdf',body:'%PDF-1.4\nSynthetic document\n%%EOF'});
      if(path==='/api/notifications') return json({notifications:[]});
      if(path==='/api/announcements') return json({announcements:[]});
      if(path.startsWith('/api/')) return json({});
      const file=join('public',['/','/customer'].includes(path)?'index.html':path.slice(1));
      if(!existsSync(file)) return route.fulfill({status:404,body:'Missing fixture asset'});
      return route.fulfill({contentType:file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':file.endsWith('.png')?'image/png':'text/html',body:readFileSync(file)});
    });
    const page=await context.newPage(),errors=[];page.setDefaultTimeout(8000);page.on('pageerror',error=>errors.push(error.message));
    await page.goto('https://customer-preview.test');
    await page.locator('#login').waitFor();
    await page.screenshot({path:join(root,`login-${width}.png`),fullPage:true});
    assert.equal(await page.locator('.auth-public-entry').count(),0);
    await page.goto('https://customer-preview.test/customer');
    await page.locator('.auth-public-entry').waitFor();
    assert.equal(await page.locator('#login, input[type=password]').count(),0);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.getByRole('button',{name:'Create a Case',exact:true}).click();
    await page.locator('#name').fill('Asha Patil');await page.locator('#mobile').fill('9876543210');
    await page.locator('#whatsapp').fill('9123456789');
    await page.getByRole('button',{name:'Continue',exact:true}).click();
    assert.equal(await page.locator('#name').isVisible(),true,'consent gates progression');
    await page.locator('#whatsappConsent').check();
    await page.screenshot({path:join(root,`intake-${width}.png`),fullPage:true});
    await page.getByRole('button',{name:'Continue',exact:true}).click();
    await page.locator('#service').selectOption(service.id);
    await page.getByRole('button',{name:'Back',exact:true}).click();
    assert.equal(await page.locator('#whatsapp').inputValue(),'9123456789');
    assert.equal(await page.locator('#whatsappConsent').isChecked(),true);
    await page.getByRole('button',{name:'Continue',exact:true}).click();
    await page.locator('#service').selectOption(service.id);
    const count=await page.locator('#wizard .upload-options input[type=file]').count();
    for(let index=0;index<count;index++) {
      await page.locator('#wizard .upload-options input[type=file]').nth(index).setInputFiles({name:'test.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\nSynthetic document\n%%EOF')});
      await page.waitForFunction(()=>!document.querySelector('#drawer')?.hasAttribute('aria-busy'));
    }
    await page.getByRole('button',{name:'Continue',exact:true}).click();
    await page.locator('#consent').check();
    assert.equal(await page.getByRole('button',{name:'Save & create another',exact:true}).count(),0);
    assert.equal(await page.getByRole('button',{name:'Save & pay later',exact:true}).count(),0);
    await page.screenshot({path:join(root,`review-${width}.png`),fullPage:true});
    await page.getByRole('button',{name:'Pay',exact:true}).click();
    await page.locator('.payment-checkout').waitFor();
    await page.locator('.checkout-close').click();
    await page.locator('.public-receipt').waitFor();
    assert.equal(await page.locator('.customer-portal-nav,.nav,.mobile-nav').count(),0);
    await page.screenshot({path:join(root,`receipt-${width}.png`),fullPage:true});
    await page.getByRole('button',{name:'Back to customer services',exact:true}).click();
    await page.getByRole('button',{name:'Download Document',exact:true}).click();
    await page.locator('#publicDownloadForm [name=mobile]').fill('9876543210');
    await page.getByRole('button',{name:'Find Document'}).click();
    await page.getByRole('link',{name:'Download Document',exact:true}).waitFor();
    assert.match(await page.locator('#publicDownloadResults').innerText(),/completed.pdf/);
    await page.screenshot({path:join(root,`download-${width}.png`),fullPage:true});
    await page.locator('#closePublicDownloads').click();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'public page has no horizontal overflow');
    // Operations staff uses the logged-in device share sheet or a prefilled chat.
    user={id:'office',name:'Back Office',role:'backoffice'};
    await page.goto('https://customer-preview.test/');await page.locator('.profile-button').waitFor();
    await page.evaluate(()=>window.openCase('case1'));
    await page.getByRole('button',{name:'Send via WhatsApp',exact:true}).click();
    await page.locator('#whatsappDelivery').waitFor();
    const link=page.getByRole('link',{name:"Open customer's WhatsApp chat"});
    assert.match(await link.getAttribute('href'),/^https:\/\/wa.me\/919123456789\?text=/);
    await page.screenshot({path:join(root,`whatsapp-${width}.png`),fullPage:true});
    await page.getByRole('button',{name:'Share document from this device'}).click();
    assert.deepEqual(await page.evaluate(()=>window.testShare),{count:1,name:'completed.pdf',type:'application/pdf'});
    assert.deepEqual(errors,[]);
    await context.close();
  }
  console.log('Public login, full intake, Pay-only review, receipt, phone document lookup and device WhatsApp sharing passed at 320, 390 and 1280 px.');
} finally {await browser.close();}
