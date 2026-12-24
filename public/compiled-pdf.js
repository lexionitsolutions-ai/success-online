import {eligible,suggest} from './document-patterns.js';

async function startReader() {
  const {default:ocr}=await import('/vendor/ocr/tesseract.esm.min.js');
  const root=location.origin+'/vendor/ocr';
  return ocr.createWorker(['eng','mar'],1,{workerPath:root+'/worker.min.js',corePath:root,langPath:root,workerBlobURL:false,errorHandler:()=>{}});
}

// A failed model download or stalled OCR must still allow manual assignment.
async function bounded(work) {
  let timer;
  try {
    return await Promise.race([work,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('timeout')),45000);
    })]);
  } finally {clearTimeout(timer);}
}

// Render only the selected page, so no other page or hidden PDF attachment
// can travel with it when a staff member downloads one document.
export async function sortPDF(files,documents,mr) {
  const t=(en,marathi)=>mr?marathi:en;
  const docs=documents.filter(eligible);
  if(files.some(f=>!f.size)||files.reduce((sum,f)=>sum+f.size,0)>30000000) throw Error(t('Choose files up to 30 MB in total.','एकूण ३० MB पर्यंतच्या फाइल निवडा.'));
  const modal=document.createElement('dialog');
  modal.className='pdf-sort';
  modal.dataset.languagePreserve='';
  modal.setAttribute('aria-labelledby','sort-title');
  modal.innerHTML='<header><strong id="sort-title"></strong><button type="button" class="quiet"></button></header><p role="status"></p><div class="sort-pages"></div><footer><button class="primary" disabled></button></footer>';
  const find=s=>modal.querySelector(s);
  const pages=[],status=find('p'),apply=find('footer button');
  find('strong').textContent=t('Review pages and photos','पाने आणि फोटो तपासा');
  find('header button').textContent=t('Cancel','रद्द करा');
  apply.textContent=t('Add selected pages','निवडलेली पाने जोडा');
  document.body.append(modal);
  modal.showModal();
  let reader,task,stopped=false,failed=false,finish;
  const done=new Promise(resolve=>{finish=resolve;});
  const cancel=()=>{stopped=true;finish(null);};
  modal.oncancel=cancel;
  find('header button').onclick=cancel;
  const refresh=()=>{
    apply.disabled=pages.some(p=>!p.select.value)||pages.every(p=>p.select.value==='skip');
  };
  async function read() {
    status.textContent=t('Opening files…','फाइल उघडत आहे…');
    const pdfjs=await import('/vendor/pdfjs/pdf.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc='/vendor/pdfjs/pdf.worker.mjs';
    if(files.length>40)throw Error('limit');
    for(const [index,file] of files.entries()){
      if(stopped)return;
      let pdf;
      if(file.type==='application/pdf'||/\.pdf$/i.test(file.name)){
        const data=await file.arrayBuffer();
        if(stopped)return;
        task=pdfjs.getDocument({data,cMapUrl:'/vendor/pdfjs/cmaps/',cMapPacked:true,standardFontDataUrl:'/vendor/pdfjs/standard_fonts/',wasmUrl:'/vendor/pdfjs/wasm/',iccUrl:'/vendor/pdfjs/iccs/',isEvalSupported:false});
        pdf=await task.promise;
      }
      const count=pdf?.numPages || 1;
      if(pages.length+count>40)throw Error('limit');
      for(let i=1;i<=count&&!stopped;i++){
        const label=t('File ','फाइल ')+(index+1)+' / '+files.length+' · '+t('Page ','पान ')+i+' / '+count;
        status.textContent=label;
        const canvas=document.createElement('canvas');
        let text='';
        if(pdf){
          const page=await pdf.getPage(i);
          const base=page.getViewport({scale:1});
          const viewport=page.getViewport({scale:2250/Math.max(base.width,base.height)});
          canvas.width=Math.ceil(viewport.width);
          canvas.height=Math.ceil(viewport.height);
          await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
          text=(await page.getTextContent().catch(()=>({items:[]}))).items.map(item=>item.str).join(' ');
          page.cleanup();
        }else{
          if(!/^image\/(jpeg|png|webp)$/.test(file.type))throw Error('format');
          const bitmap=await createImageBitmap(file);
          const scale=Math.min(1,2250/Math.max(bitmap.width,bitmap.height));
          canvas.width=Math.ceil(bitmap.width*scale);
          canvas.height=Math.ceil(bitmap.height*scale);
          const ctx=canvas.getContext('2d');
          ctx.fillStyle='white';
          ctx.fillRect(0,0,canvas.width,canvas.height);
          ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
          bitmap.close();
        }
        if(stopped)return;
        if(!failed && !suggest(text,docs) && text.replace(/\s/g,'').length<80){
          status.textContent=label+t(' · Reading scan…',' · स्कॅन वाचत आहे…');
          try{
            if(!reader)reader=await bounded(startReader().then(worker=>{
              if(stopped||failed)worker.terminate();
              return worker;
            }));
            if(stopped)return;
            text=(await bounded(reader.recognize(canvas))).data.text;
          }catch{failed=true;reader?.terminate();reader=null;}
        }
        const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.94));
        canvas.width=canvas.height=0;
        if(stopped)return;
        if(!blob)throw Error('render');
        const row=document.createElement('div');
        row.innerHTML='<button class="sort-thumb" type="button"><img></button><label><strong></strong><select required></select></label>';
        const select=row.querySelector('select'),img=row.querySelector('img');
        pages.push({select,blob,url:URL.createObjectURL(blob)});
        img.src=pages.at(-1).url;
        img.alt=t('Enlarge ','मोठे करून पाहा ')+label;
        row.querySelector('button').onclick=()=>row.classList.toggle('enlarged');
        row.querySelector('strong').textContent=label;
        select.add(new Option(t('Choose document…','कागदपत्र निवडा…'),''));
        for(const doc of docs)select.add(new Option((mr&&doc.marathiLabel)||doc.displayLabel||doc.label,doc.label));
        select.add(new Option(t('Skip this page','हे पान वगळा'),'skip'));
        select.value=suggest(text,docs);
        find('.sort-pages').append(row);
      }
      if(task&&!stopped){await task.destroy();task=null;}
    }
    if(stopped)return;
    status.textContent=(failed?t('Scan reader unavailable. ','स्कॅन वाचता आला नाही. '):'')+t('Check each match. Choose a document or skip each unmatched page. Tap a preview to enlarge.','प्रत्येक पान तपासा. कागदपत्र निवडा किंवा पान वगळा. मोठे पाहण्यासाठी पानावर टॅप करा.');
    modal.onchange=refresh;
    refresh();
    apply.onclick=()=>finish(pages.flatMap(({select,blob},i)=>select.value==='skip'?[]:[{label:select.value,file:new File([blob],'page-'+String(i+1).padStart(2,'0')+'.jpg',{type:blob.type})}]));
  }
  try {
    return await Promise.race([done,read().then(()=>done)]);
  } catch(error) {
    throw Error(error.message==='limit'?t('Choose up to 40 pages.','४० पानांपर्यंतची PDF निवडा.'):t('Choose unlocked PDFs, JPG, PNG or WebP images. Check for unreadable files.','पासवर्ड नसलेली PDF किंवा JPG, PNG, WebP फोटो निवडा.'));
  } finally {
    stopped=true;
    modal.close();modal.remove();
    pages.forEach(p=>URL.revokeObjectURL(p.url));
    reader?.terminate();
    task?.destroy().catch(()=>{});
  }
}
