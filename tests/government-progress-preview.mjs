import {chromium} from 'playwright';
import {existsSync,readFileSync,mkdirSync} from 'node:fs';
import assert from 'node:assert/strict';
import {governmentServiceCatalog,governmentService} from '../government-tracking-services.js';

const executablePath=['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{})});
mkdirSync('deliverables/government-progress',{recursive:true});
try {
  for(const role of ['backoffice','admin']) for(const width of [320,390,1280]) {
    const page=await browser.newPage({viewport:{width,height:1000}}),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.setContent('<main id="app"></main>');
    for(const name of ['styles.css','mobile.css','dashboard.css','workspace.css'])await page.addStyleTag({content:readFileSync('public/'+name,'utf8')});
    await page.addScriptTag({content:readFileSync('public/intake-rules.js','utf8')});
    await page.addScriptTag({content:readFileSync('public/app.js','utf8').replace(/boot\(\);\s*$/,'')+`
      me={id:'office',role:'${role}',name:'Office',username:'office'};cases=[];services=[];view='cases';
      const capabilities=${JSON.stringify(governmentServiceCatalog)};
      window.calls=[];window.batches=[];
      const progressRows=Array.from({length:17},(_,index)=>({id:'case'+index,ref:'SO-TEST-'+index,service:'Income Certificate',serviceSlug:'income-certificate',internalStatus:'Under Government Review',capability:capabilities.find(s=>s.slug==='income-certificate'),tracking:{provider:'aaplesarkar',status:'Submitted'},eligibility:{code:'ready',label:'Ready to check',message:'Ready'},portalUrl:'https://aaplesarkar.mahaonline.gov.in/en'}));
      progressRows.push({id:'manual',ref:'SO-MANUAL',service:'Udyam Aadhaar Certificate',internalStatus:'Assigned',capability:capabilities.find(s=>s.slug==='udyam-aadhaar'),eligibility:{code:'manual_required',label:'Manual check',message:'CAPTCHA requires staff assistance'},portalUrl:'https://www.udyamregistration.gov.in/Udyam_Verify.aspx'});
      progressRows.push({id:'missing',ref:'SO-MISSING',service:'Income Certificate',internalStatus:'Assigned',capability:capabilities.find(s=>s.slug==='income-certificate'),eligibility:{code:'missing_details',label:'Add tracking details',message:'Save the receipt details first'}});
      toast=()=>{};setDrawerBusy=message=>{drawerBusy=!!message;};
      api=async(path,options={})=>{
        calls.push({path,body:options.body});
        if(path==='/api/government-tracking')return {cases:progressRows,services:capabilities};
        if(path==='/api/government-tracking/check-all'){
          batches.push(options.body.caseIds);
          return {results:options.body.caseIds.map(id=>{const row=progressRows.find(row=>row.id===id);row.eligibility={code:'rate_limit',label:'Recently checked',message:'Wait one minute'};if(id==='case3')return {id,ok:false,code:'unavailable',label:'Check needs attention',message:'Portal temporarily unavailable',tracking:row.tracking};row.tracking={...row.tracking,status:'Approved'};return {id,ok:true,changed:true,code:'updated',label:'Status updated',message:'Confirmed status saved',tracking:row.tracking};})};
        }
        if(path==='/api/cases')return {cases:[]};if(path==='/api/notifications')return {notifications:[]};if(path==='/api/announcements')return {announcements:[]};
        const current=selectedCase.case;
        if(path.endsWith('/record'))current.governmentTracking={...current.governmentTracking,status:options.body.status,statusSource:'staff',lastVerifiedAt:'2026-11-30T00:00:00Z',revision:'next',history:[{status:options.body.status,source:'staff',actor:'Office',at:'2026-11-30T00:00:00Z'}]};
        else current.governmentTracking={...options.body,provider:current.governmentTrackingCapability.provider,serviceSlug:current.service.slug,revision:'saved',enabled:current.governmentTrackingCapability.mode==='manual'?false:options.body.enabled};
        return {case:current};
      };
      renderSavedCase=result=>{selectedCase.case=result.case;document.querySelector('#app').innerHTML=governmentTrackingPanel(result.case);};
      window.showCase=slug=>{closeDrawer();const capability=capabilities.find(s=>s.slug===slug);selectedCase={case:{id:slug,status:'Under Government Review',service:{slug,name:capability.name},backoffice:{id:'office'},governmentTrackingCapability:capability}};document.querySelector('#app').innerHTML=governmentTrackingPanel(selectedCase.case);};
      document.querySelector('#app').innerHTML=shell('');
    `});
    assert.deepEqual(errors,[],'The back-office header renders without script errors');
    assert.equal(await page.locator('.track-all-progress-button').count(),1,'The back-office header has a common progress button');
    await page.getByRole('button',{name:'Track all progress',exact:true}).click();
    await page.waitForFunction(()=>batches.length===3 && !governmentProgressState.running);
    assert.deepEqual(await page.evaluate(()=>batches.map(batch=>batch.length)),[8,8,1]);
    assert.equal(await page.evaluate(()=>new Set(batches.flat()).size),17);
    assert.ok(!(await page.evaluate(()=>batches.flat())).includes('manual'));
    assert.match(await page.locator('.government-progress-feedback').innerText(),/16 confirmed.*1 need attention/);
    assert.match(await page.locator('[data-progress-case="case3"]').innerText(),/Submitted/);
    assert.match(await page.locator('[data-progress-case="manual"]').innerText(),/Manual check/);
    assert.match(await page.locator('[data-progress-case="missing"]').innerText(),/Add tracking details/);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'No horizontal page overflow');
    await page.locator('.government-progress-support > summary').click();
    assert.equal(await page.locator('.government-progress-support .official-tracker-link').count(),16);
    assert.equal(await page.locator('.government-progress-support article p').count(),0);
    await page.screenshot({path:`deliverables/government-progress/bulk-${role}-${width}.png`,fullPage:true});
    await page.evaluate(()=>showCase('income-certificate'));
    assert.equal(await page.locator('.government-tracking-heading p,.government-tracking-heading small').count(),0);
    assert.match(await page.locator('.government-tracking-heading').innerText(),/Automatic tracking: Available/);
    await page.getByLabel('Application ID',{exact:true}).fill('APP123');
    await page.getByLabel('Application portal').selectOption('manual');
    assert.equal(await page.locator('input[name=applicationId]').isDisabled(),true);
    await page.getByLabel('Application or registration reference',{exact:true}).fill('OTHER123');
    await page.getByLabel('Application portal').selectOption('aaplesarkar');
    assert.equal(await page.locator('input[name=applicationReference]').isDisabled(),true);
    await page.getByRole('button',{name:'Save tracking details',exact:true}).click();
    const incomeSave=await page.evaluate(()=>calls.find(call=>call.path==='/api/cases/income-certificate/government-tracking'));
    assert.equal(incomeSave.body.applicationId,'APP123');assert.equal(incomeSave.body.portalServiceId,'1251');assert.equal(incomeSave.body.applicationReference,undefined);
    await page.evaluate(()=>showCase('udyam-aadhaar'));
    await page.getByLabel('Application or registration reference',{exact:true}).fill('UDYAM-MH-01-1234567');
    await page.getByRole('button',{name:'Save tracking details',exact:true}).click();
    assert.equal(await page.getByRole('button',{name:'Check now',exact:true}).count(),0);
    await page.getByText('Record a manually checked status',{exact:true}).click();
    await page.getByLabel('Status shown on the official portal').fill('Registration verified');
    await page.getByLabel('I checked this status on the official portal').check();
    await page.getByRole('button',{name:'Record checked status',exact:true}).click();
    assert.match(await page.locator('.government-tracking-overview').innerText(),/recorded by staff/);
    await page.screenshot({path:`deliverables/government-progress/manual-${role}-${width}.png`,fullPage:true});
    assert.deepEqual(errors,[]);await page.close();
    console.log(`PASS ${role}: all-case batches, partial failure, manual follow-up, reference forms and layout at ${width}px`);
  }
} finally {await browser.close();}
