import {PDFDocument} from 'pdf-lib';
import {safeFileName} from './archive.js';

export function downloadGroups(documents) {
  const groups=new Map();
  for(const doc of documents){
    // Unclassified pages may represent unrelated documents. Final deliverables
    // retain their own access checks and must never be folded into intake files.
    const key=['Other Documents','Received Document'].includes(doc.doc_type)?doc:doc.doc_type;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(doc);
  }
  return [...groups.values()];
}

export async function combinedDocument(group,readDocument){
  const pdf=await PDFDocument.create();
  for(const doc of group){
    const bytes=await readDocument(doc);
    if(doc.mime_type==='application/pdf'){
      const source=await PDFDocument.load(bytes);
      if(!source.getPageCount())throw Error('Empty PDF');
      const pages=await pdf.copyPages(source,source.getPageIndices());
      for(const page of pages)pdf.addPage(page);
    }else{
      const image=doc.mime_type==='image/png'?await pdf.embedPng(bytes):await pdf.embedJpg(bytes);
      const scale=Math.min(1,842/Math.max(image.width,image.height));
      const {width,height}=image.scale(scale);
      pdf.addPage([width,height]).drawImage(image,{x:0,y:0,width,height});
    }
  }
  return {file_name:safeFileName(group[0].doc_type).slice(0,150)+'.pdf',data:Buffer.from(await pdf.save())};
}
