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
export async function sortPDF(file,documents,mr) {
  const t=(en,marathi)=>mr?marathi:en;
  const docs=documents.filter(eligible);
  if(file.size>30000000 || !file.size) throw Error(t('Choose a PDF up to 30 MB.','३० MB पर्यंतची PDF निवडा.'));
  const modal=document.createElement('dialog');
  modal.className='pdf-sort';
  modal.dataset.languagePreserve='';
  modal.setAttribute('aria-labelledby','sort-title');
  modal.innerHTML='<header><strong id="sort-title"></strong><button type="button" class="quiet"></button></header><p role="status"></p><div class="sort-pages"></div><footer><button class="primary" disabled></button></footer>';
  const find=s=>modal.querySelector(s);
  const pages=[],status=find('p'),apply=find('footer button');
  find('strong').textContent=t('Review PDF pages','PDF ची पाने तपासा');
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
    status.textContent=t('Opening PDF…','PDF उघडत आहे…');
    const pdfjs=await import('/vendor/pdfjs/pdf.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc='/vendor/pdfjs/pdf.worker.mjs';
    const data=await file.arrayBuffer();
    if(stopped)return;
    task=pdfjs.getDocument({data,cMapUrl:'/vendor/pdfjs/cmaps/',cMapPacked:true,standardFontDataUrl:'/vendor/pdfjs/standard_fonts/',wasmUrl:'/vendor/pdfjs/wasm/',iccUrl:'/vendor/pdfjs/iccs/',isEvalSupported:false});
    const pdf=await task.promise;
    if(pdf.numPages>40)throw Error('limit');
    for(let i=1;i<=pdf.numPages&&!stopped;i++){
      const label=t('Page ','पान ')+i;
      status.textContent=label+' / '+pdf.numPages;
      const page=await pdf.getPage(i);
      const base=page.getViewport({scale:1});
      const viewport=page.getViewport({scale:2250/Math.max(base.width,base.height)});
      const canvas=document.createElement('canvas');
      canvas.width=Math.ceil(viewport.width);
      canvas.height=Math.ceil(viewport.height);
      await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
      let text=(await page.getTextContent().catch(()=>({items:[]}))).items.map(item=>item.str).join(' ');
      page.cleanup();
      if(stopped)return;
      if(!failed && !suggest(text,docs) && text.replace(/\s/g,'').length<80){
        status.textContent=label+' / '+pdf.numPages+t(' · Reading scan…',' · स्कॅन वाचत आहे…');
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
    if(stopped)return;
    status.textContent=(failed?t('Scan reader unavailable. ','स्कॅन वाचता आला नाही. '):'')+t('Check each match. Choose a document or skip each unmatched page. Tap a preview to enlarge.','प्रत्येक पान तपासा. कागदपत्र निवडा किंवा पान वगळा. मोठे पाहण्यासाठी पानावर टॅप करा.');
    modal.onchange=refresh;
    refresh();
    apply.onclick=()=>finish(pages.flatMap(({select,blob},i)=>select.value==='skip'?[]:[{label:select.value,file:new File([blob],'page-'+String(i+1).padStart(2,'0')+'.jpg',{type:blob.type})}]));
  }
  try {
    return await Promise.race([done,read().then(()=>done)]);
  } catch(error) {
    throw Error(error.message==='limit'?t('Choose up to 40 pages.','४० पानांपर्यंतची PDF निवडा.'):t('Cannot read PDF. Choose an unlocked PDF or upload individually.','PDF वाचता आली नाही. पासवर्ड नसलेली PDF निवडा किंवा कागदपत्रे वेगवेगळी जोडा.'));
  } finally {
    stopped=true;
    modal.close();modal.remove();
    pages.forEach(p=>URL.revokeObjectURL(p.url));
    reader?.terminate();
    task?.destroy().catch(()=>{});
  }
}
