import {chromium} from 'playwright';
import {readFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
const executablePath=['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const browser=await chromium.launch({headless:true,executablePath});
try{
  const fixture=await browser.newPage();
  await fixture.setContent('<style>section{break-after:page;font:32px Arial;padding:50px}</style><section>Aadhaar Card</section><section>Permanent Account Number</section><section><canvas width="580" height="320"></canvas></section><section>Additional supporting information for a customer application without any matching document heading</section>');
  await fixture.evaluate(()=>{
    const ctx=document.querySelector('canvas').getContext('2d');
    ctx.font='bold 44px Arial';ctx.fillText('PASSPORT',30,80);ctx.fillText('REPUBLIC OF INDIA',30,160);
  });
  const pdf={name:'bundle.pdf',mimeType:'application/pdf',buffer:await fixture.pdf()};
  const photo={name:'scan.png',mimeType:'image/png',buffer:await fixture.locator('canvas').screenshot()};
  await fixture.close();
  for(const width of [390,1280]){
    const page=await browser.newPage({viewport:{width,height:900}});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      assert.equal(url.origin,'https://test.local');
      const path=url.pathname;
      if(path==='/')return route.fulfill({contentType:'text/html',body:readFileSync('public/index.html','utf8').replace(/<script[\s\S]*?<\/script>/g,'')});
      const local=join('public',path.slice(1));
      if(!existsSync(local))return route.fulfill({status:404});
      return route.fulfill({contentType:path.endsWith('.css')?'text/css':path.endsWith('.gz')?'application/octet-stream':'text/javascript',body:readFileSync(local)});
    });
    await page.goto('https://test.local/');
    await page.addScriptTag({path:'public/intake-rules.js'});
    await page.addScriptTag({content:readFileSync('public/app.js','utf8').replace(/boot\(\);\s*$/,'')+
      "cloudUploads=true;services=[{name:'Test',id:'service',variants:[{id:'variant',fields:[],documents:['Aadhaar Card','PAN Card','Old Passport','Live Photo'].map(label=>({label,required:true}))}]}];draft={step:2,serviceId:'service',variantId:'variant',details:{},customer:{},docs:{}};drawWizard();window.files=()=>Object.fromEntries(Object.entries(draft.docs).map(([label,g])=>[label,g.pages.map(p=>p.file.name)]))"});
    if(process.env.PDF_PREVIEW)await page.screenshot({path:'deliverables/compiled-upload-'+width+'.png'});
    assert.equal(await page.locator('.steps .step').count(),3);
    assert.equal(await page.locator('.separate-uploads').getAttribute('open'),null);
    await page.locator('#compiledPDF').setInputFiles([pdf,photo]);
    await page.waitForFunction(()=>draft.docs['Other Documents']?.pages.length===5);
    const values=await page.evaluate(async()=>{
      const {backgroundReader}=await import('/compiled-pdf.js');
      const reader=backgroundReader(services[0].variants[0].documents);
      const result=[];
      for(const p of draft.docs['Other Documents'].pages)result.push(p.suggestion || (p.scan?await reader.identify(p.file):''));
      reader.close();
      return result;
    });
    assert.deepEqual(values,['Aadhaar Card','PAN Card','Old Passport','','Old Passport']);
    assert(await page.locator('[onclick="saveStep2()"]').isDisabled());
    await page.evaluate(()=>window.setIntakeLanguage('mr'));
    assert.match(await page.locator('.compiled-intake').innerText(),/फाइल निवडा/);
    await page.evaluate(()=>removeDraftPage('Other%20Documents',0));
    assert.equal((await page.evaluate(()=>window.files()))['Other Documents'].length,4);
    await page.evaluate(()=>{draft.intakeVersion='beginner';rerenderWizard()});
    assert.equal(await page.locator('#compiledPDF,.separate-uploads').count(),0);
    assert.equal(await page.locator('.upload-list .doc:visible').count(),4);
    assert.deepEqual(errors,[]);
    await page.close();
    console.log('Compiled PDF, OCR, background sorting, removal and Marathi passed',width);
  }
}finally{await browser.close();}
