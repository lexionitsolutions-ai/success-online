import {chromium} from 'playwright';
import {existsSync,readFileSync,mkdirSync} from 'node:fs';
import assert from 'node:assert/strict';

const executablePath=['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{})});
mkdirSync('deliverables/government-tracking',{recursive:true});
try {
  for(const width of [390,1280]) {
    const page=await browser.newPage({viewport:{width,height:1050}}),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.setContent('<div id="drawer"><main id="app" style="max-width:900px;margin:20px auto;padding:16px"></main></div>');
    for(const name of ['styles.css','mobile.css','dashboard.css','workspace.css'])await page.addStyleTag({content:readFileSync('public/'+name,'utf8')});
    await page.addScriptTag({content:readFileSync('public/intake-rules.js','utf8')});
    await page.addScriptTag({content:readFileSync('public/app.js','utf8').replace(/boot\(\);\s*$/,'')+`
      me={id:'office',role:'backoffice'};toast=()=>{};setDrawerBusy=message=>{drawerBusy=!!message;};
      window.requests=[];
      const fixture={id:'case1',status:'Under Government Review',service:{slug:'passport'},backoffice:{id:'office'}};
      const draw=()=>document.querySelector('#app').innerHTML=governmentTrackingPanel(fixture);
      selectedCase={case:fixture};renderSavedCase=result=>{Object.assign(fixture,result.case);draw();};
      api=async(path,options)=>{
        requests.push({path,body:options.body});
        if(path.endsWith('/check'))fixture.governmentTracking={...fixture.governmentTracking,status:'Police verification pending',lastCheckedAt:'2026-11-30T00:00:00Z',history:[{status:'Police verification pending',at:'2026-11-30T00:00:00Z'}],lastError:null};
        else fixture.governmentTracking={...options.body,provider:fixture.service.slug,revision:'revision1',automaticChecksConfigured:true};
        return {case:fixture};
      };
      window.chooseProvider=slug=>{fixture.service.slug=slug;delete fixture.governmentTracking;draw();};
      window.showError=()=>{fixture.governmentTracking={...fixture.governmentTracking,lastError:{code:'unavailable',message:'The official portal could not be reached. The last confirmed status is unchanged.'}};draw();};
      window.asSales=()=>{me={id:'sales',role:'sales'};draw();};draw();
      window.simulateUpdate=()=>{cases=[{id:fixture.id,governmentTracking:{provider:'passport',enabled:true,automaticChecksConfigured:true,status:'Passport printed',lastCheckedAt:'2026-11-30T01:00:00Z',lastError:null,history:[{status:'Passport printed',at:'2026-11-30T01:00:00Z'}]}}];refreshGovernmentTrackingDisplay();};
    `});
    await page.getByLabel('Passport file number').fill('BN1234567890123');
    await page.getByLabel('Applicant date of birth').fill('1990-02-15');
    await page.getByRole('button',{name:'Save tracking details'}).click();
    assert.equal((await page.evaluate(()=>requests[0])).body.fileNumber,'BN1234567890123');
    await page.getByRole('button',{name:'Check now',exact:true}).click();
    await page.getByText('Police verification pending',{exact:true}).first().waitFor();
    await page.evaluate(()=>showError());
    assert.match(await page.locator('.government-tracking').innerText(),/Police verification pending/);
    assert.equal(await page.locator('[role=status]').first().innerText().then(text=>text.includes('Latest check unsuccessful')),true);
    await page.screenshot({path:`deliverables/government-tracking/passport-${width}.png`,fullPage:true});
    await page.getByLabel('Passport file number').fill('BN9876543210123');
    await page.evaluate(()=>simulateUpdate());
    assert.equal(await page.getByLabel('Passport file number').inputValue(),'BN9876543210123','Polling preserves unsaved tracking inputs');
    assert.match(await page.locator('.government-tracking-overview').innerText(),/Passport printed/);
    await page.evaluate(()=>chooseProvider('gazette'));
    await page.getByLabel('Gazette service').selectOption({label:'Change in Name'});
    await page.getByLabel('Applicant ID',{exact:true}).fill('APP123');
    await page.getByLabel('Registration number',{exact:true}).fill('REG456');
    await page.getByRole('button',{name:'Save tracking details'}).click();
    assert.equal((await page.evaluate(()=>requests.at(-1))).body.registrationNumber,'REG456');
    await page.screenshot({path:`deliverables/government-tracking/gazette-${width}.png`,fullPage:true});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'No horizontal overflow');
    await page.evaluate(()=>asSales());
    assert.equal(await page.getByRole('button',{name:'Save tracking details'}).count(),0);
    assert.equal(await page.locator('input[name=applicantId]').count(),0);
    assert.deepEqual(errors,[]);await page.close();
    console.log(`PASS Passport/Gazette forms, save/check/error handling, role restrictions and layout at ${width}px`);
  }
} finally {await browser.close();}
