import {PDFDocument} from 'pdf-lib';
import {chromium} from 'playwright';
import {mkdtempSync,existsSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {testPort} from './test-port.js';
import assert from 'node:assert/strict';

const root=mkdtempSync(join(tmpdir(),'customer-sorting-')),port=await testPort(),origin='http://localhost:'+port;
const child=spawn(process.execPath,['server.js'],{env:{...process.env,NODE_ENV:'test',VERCEL:'',DATABASE_URL:'',SUPABASE_URL:'',SUPABASE_SECRET_KEY:'',PORT:String(port),DATABASE_PATH:join(root,'test.sqlite'),STORAGE_PATH:join(root,'files'),SHEETS_MODE:'demo',TEST_PRICING_MODE:'true',SESSION_SECRET:'isolated-sort-test-secret',APP_ORIGIN:origin},stdio:['ignore','pipe','inherit']});
let browser;
try{
  await new Promise((resolve,reject)=>{child.stdout.on('data',d=>{if(String(d).includes('running'))resolve()});child.on('exit',()=>reject(Error('Server stopped')))});
  browser=await chromium.launch({executablePath:['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync)});
  for(const width of [390,1280]){
    const page=await browser.newPage({viewport:{width,height:900}});
    await page.route('**/script.js',route=>route.fulfill({contentType:'text/javascript',body:readFileSync('public/script.js','utf8').replace(/boot\(\);\s*$/,'')+`
      window.demo=async(width)=>{
        me=(await api('/api/public/session',{method:'POST',body:{}})).user;
        await load();
        const service=services.find(s=>s.slug==='gazette');
        const variant=service.variants.find(v=>v.name==='With affidavit charges');
        const details={'Gazette language':'English','Reason for name change':'Other name change','Old full name (English)':'Demo Applicant','New full name (English)':'Demo Member','Do you have any evidence of the new name?':'No'};
        draft={serviceId:service.id,variantId:variant.id,details,docs:{},step:2,intakeVersion:'pro',customer:{name:'Demo Applicant',mobile:'9876543210',whatsapp:'9876543210',whatsappConsent:true}};
        drawWizard();
        const files=[];
        for(const line of (width===390?['PERMANENT ACCOUNT NUMBER','AADHAAR CARD','UIDAI','SAMPLE ONE','SAMPLE TWO']:['SAMPLE ONE','SAMPLE TWO'])){
          const canvas=document.createElement('canvas');canvas.width=1200;canvas.height=500;
          const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,1200,500);ctx.fillStyle='black';ctx.font='bold 50px Arial';ctx.fillText(line,50,120);
          if(line==='PERMANENT ACCOUNT NUMBER'){
            ctx.fillStyle='#40b2f8';ctx.fillRect(0,0,1200,500);
            ctx.fillStyle='#111e38';ctx.font='bold 34px Arial';
            ctx.fillText('INCOME TAX DEPARTMENT',35,65);ctx.fillText('GOVT. OF INDIA',830,65);
            ctx.fillText('Permanent Account Number Card',240,136);
            ctx.fillText('TEST FIXTURE',56,325);
            for(let i=0;i<800;i++)ctx.fillRect(900+(i*31%225),165+(i*i%230),5,6);
          }
          files.push(new File([await new Promise(r=>canvas.toBlob(r))],'scan.png',{type:'image/png'}));
        }
        const start=performance.now();
        await addCompiledPDF({files});
        const prepared=performance.now();
        await pickDocs('Photo',[files.at(-1)]);
        if(draftMissing().length)throw Error(JSON.stringify(draftMissing()));
        const pages=[...draft.docs['Other Documents'].pages,...draft.docs.Photo.pages];
        const uploadManifest=pages.map((p,i)=>({key:'file'+i,docType:i===pages.length-1?'Photo':'Other Documents',fileName:p.fileName,mimeType:p.mimeType,size:p.size}));
        const c=(await api('/api/cases',{method:'POST',body:{customer:draft.customer,variantId:variant.id,details,consent:true,clientRequestId:crypto.randomUUID(),uploadManifest}})).case;
        const job={id:c.id,ref:c.ref,ownerId:me.id,checklist:applicableDocuments(variant.documents,details),cloud:false,files:pages.map((document,i)=>({...uploadManifest[i],document}))};
        await saveUploadJob(job);uploadJobs.set(c.id,job);
        const queued=performance.now();
        await runUploadJob(c.id);
        if(job.error)throw Error(job.error);
        const finished=performance.now();
        const result=await api('/api/cases/'+c.id);
        return {url:result.documents.find(d=>d.doc_type==='Aadhaar Card')?.download_url,width,ref:c.ref,status:result.case.status,names:result.documents.filter(d=>d.doc_type!=='Photo').map(d=>d.file_name).sort(),prepareMs:Math.round(prepared-start),queueMs:Math.round(queued-prepared),backgroundMs:Math.round(finished-queued),lastUploadMs:Math.round(Math.max(...performance.getEntriesByType('resource').filter(r=>r.name.endsWith('/documents')).map(r=>r.responseEnd))-queued)};
      };`}));
    await page.goto(origin+'/customer');
    const result=await page.evaluate(w=>window.demo(w),width);
    const {url,...metrics}=result;
    console.log(metrics);
    if(width===390){
      const download=await page.request.get(origin+url+'?combined=1');
      assert.equal(download.status(),200);
      const pdf=await PDFDocument.load(await download.body());
      assert.equal(pdf.getPageCount(),2);
      console.log('Combined Aadhaar PDF contains both image pages');
    }
    assert.equal(result.status,'Awaiting Payment');
    assert.deepEqual(result.names,width===390?['Aadhaar Card 1.jpg','Aadhaar Card 2.jpg','Other Documents 1.jpg','Other Documents 2.jpg','PAN Card 1.jpg']:['Other Documents 1.jpg','Other Documents 2.jpg']);
    await page.close();
  }
}finally{await browser?.close();child.kill()}
