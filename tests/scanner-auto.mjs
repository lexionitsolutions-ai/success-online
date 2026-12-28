import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const browser=await chromium.launch({channel:'chrome'});
try{
 const page=await browser.newPage({viewport:{width:375,height:740}});
 await page.setContent('<!doctype html><body></body>');
 for(const name of ['styles','mobile','payments','dashboard','login','workspace','brand','plan'])
   await page.addStyleTag({path:'public/'+name+'.css'});
 page.on('pageerror',console.error);
 await page.addScriptTag({type:'module',content:await readFile('public/scanner.js','utf8')+'\nwindow.review=review;'});
 await page.evaluate(()=>{
   const canvas=document.createElement('canvas');
   window.canvasForTest=canvas;canvas.width=640;canvas.height=480;
   const ctx=canvas.getContext('2d');
   window.paint=visible=>{
     ctx.fillStyle='#333';ctx.fillRect(0,0,640,480);
     if(visible){
       ctx.fillStyle='#eee';ctx.beginPath();
       ctx.moveTo(150,40);ctx.lineTo(490,65);ctx.lineTo(520,440);ctx.lineTo(120,420);ctx.fill();
       ctx.fillStyle='#111';ctx.fillText('Document',200,100);
     }
   };
   paint(false);
   window.feed=canvas.captureStream(20);
   Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>feed}});
   window.result=review([],null,true,true);
 });
 const button=name=>page.getByRole('button',{name,exact:true});
 const wait=name=>button(name).waitFor({timeout:4500});
 await wait('Capture (0)');
 assert.ok(await page.locator('.scanner').evaluate(el=>el.scrollWidth<=el.clientWidth&&el.scrollHeight<=el.clientHeight));
 await page.waitForTimeout(1200);
 await wait('Capture (0)');
 await page.evaluate(()=>paint(true));
 await wait('Capture (1)');
 await page.waitForTimeout(1600);
 await wait('Capture (1)');
 await page.evaluate(()=>paint(false));
 await page.getByText(/Fit all four/).waitFor({timeout:3000});
 await page.evaluate(()=>paint(true));
 await wait('Capture (2)');
 await button('Review').click();
 assert.equal(await page.evaluate(()=>feed.getTracks()[0].readyState),'ended');
 const first=page.locator('.scan-pages img').first();
 await first.evaluate(img=>img.decode());
 const width=await first.evaluate(img=>img.naturalWidth);
 assert.ok(width>380&&width<420);
 await button('Crop').first().click();
 const corner=await button('Top left corner').boundingBox();
 await page.mouse.move(corner.x+22,corner.y+22);
 await page.mouse.down();
 await page.mouse.move(corner.x+55,corner.y+55,{steps:5});
 await page.mouse.up();
 assert.ok((await button('Top left corner').boundingBox()).x>corner.x+25);
 await button('Apply crop').click();
 await page.locator('.scanner:not([inert])').waitFor();
 await button('Crop').first().click();
 assert.ok((await button('Top left corner').boundingBox()).x>corner.x+25);
 await button('Full image').click();
 await button('Apply crop').click();
 await page.locator('.scanner:not([inert])').waitFor();
 await first.evaluate(img=>img.decode());
 assert.equal(await first.evaluate(img=>img.naturalWidth),640);
 await button('Done (2)').click();
 assert.equal(await page.evaluate(async()=> (await result).length),2);
 await page.evaluate(()=>{
   const canvas=window.canvasForTest;
   window.feed=canvas.captureStream(20);
   paint(true);
   window.result=review([],null,false,true);
 });
 await button('Auto scan on').click();
 await button('Capture (0)').click();
 await button('Done (1)').click();
 assert.ok(await page.evaluate(async()=> (await createImageBitmap((await result)[0])).width<420));
 console.log('Auto capture, duplicate suppression, second page, review and export passed');
}finally{await browser.close();}
