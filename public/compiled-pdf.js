import {eligible,suggest,panLabel} from './document-patterns.js';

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
export async function sortPDF(files,documents,mr,onProgress=()=>{}) {
  const t=(en,marathi)=>mr?marathi:en;
  const docs=documents.filter(eligible);
  if(files.some(f=>!f.size)||files.reduce((sum,f)=>sum+f.size,0)>30000000) throw Error(t('Choose files up to 30 MB in total.','एकूण ३० MB पर्यंतच्या फाइल निवडा.'));
  const pages=[];
  let task;
  async function read() {
    const pdfjs=await import('/vendor/pdfjs/pdf.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc='/vendor/pdfjs/pdf.worker.mjs';
    if(files.length>40)throw Error('limit');
    for(const file of files){
      let pdf;
      if(file.type==='application/pdf'||/\.pdf$/i.test(file.name)){
        const data=await file.arrayBuffer();
        task=pdfjs.getDocument({data,cMapUrl:'/vendor/pdfjs/cmaps/',cMapPacked:true,standardFontDataUrl:'/vendor/pdfjs/standard_fonts/',wasmUrl:'/vendor/pdfjs/wasm/',iccUrl:'/vendor/pdfjs/iccs/',isEvalSupported:false});
        pdf=await task.promise;
      }
      const count=pdf?.numPages || 1;
      if(pages.length+count>40)throw Error('limit');
      for(let i=1;i<=count;i++){
        onProgress(pages.length+1);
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
        const blob=!pdf&&file.type==='image/jpeg'&&file.size<500000?file:await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.94));
        canvas.width=canvas.height=0;
        if(!blob)throw Error('render');
        const suggestion=suggest(text,docs);
        pages.push({label:'Other Documents',suggestion,scan:!suggestion,
          file:new File([blob],'page.jpg',{type:blob.type})});
      }
      if(task){await task.destroy();task=null;}
    }
    return pages;
  }
  try {
    return await read();
  } catch(error) {
    throw Error(error.message==='limit'?t('Choose up to 40 pages.','४० पानांपर्यंतची PDF निवडा.'):t('Choose unlocked PDFs, JPG, PNG or WebP images. Check for unreadable files.','पासवर्ड नसलेली PDF किंवा JPG, PNG, WebP फोटो निवडा.'));
  } finally {
    task?.destroy().catch(()=>{});
  }
}

export function backgroundReader(docs) {
  let reader,closed=false;
  function close(){closed=true;reader?.terminate();}
  async function identify(file){
    if(closed)return '';
    try {
      reader ||= await bounded(startReader().then(worker=>{
        if(closed)worker.terminate();
        return worker;
      }));
      const text=(await bounded(reader.recognize(file))).data.text;
      const match=suggest(text,docs);
      if(match || /form\s*16|income tax return|salary slip|pay slip/i.test(text))return match;
      // A portrait and a dense QR code can disrupt full-page segmentation.
      // Retry only the heading of landscape scans, with the blue cast removed.
      const image=await createImageBitmap(file);
      try {
        if(image.width<image.height)return '';
        const canvas=document.createElement('canvas');
        canvas.width=Math.min(1500,image.width*2);
        canvas.height=Math.round(canvas.width*image.height/image.width*.41);
        const ctx=canvas.getContext('2d');
        ctx.filter='grayscale(1) contrast(150%)';
        ctx.drawImage(image,0,0,canvas.width,canvas.width*image.height/image.width);
        const header=(await bounded(reader.recognize(canvas))).data.text;
        const label=suggest(header,docs);
        return panLabel.test(label)?label:'';
      } finally {image.close();}

    } catch {close();return '';}
  }
  return {identify,close};
}
