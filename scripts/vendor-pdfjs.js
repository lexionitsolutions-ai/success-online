import { cpSync, mkdirSync, copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../',import.meta.url);
const target = new URL('public/vendor/pdfjs/',root);
mkdirSync(target,{recursive:true});
for (const name of ['pdf.mjs','pdf.worker.mjs']) copyFileSync(new URL(`node_modules/pdfjs-dist/build/${name}`,root),new URL(name,target));
for (const name of ['cmaps','standard_fonts','wasm','iccs']) cpSync(fileURLToPath(new URL(`node_modules/pdfjs-dist/${name}`,root)),fileURLToPath(new URL(`${name}/`,target)),{recursive:true});
copyFileSync(new URL('node_modules/pdfjs-dist/LICENSE',root),new URL('LICENSE',target));

// Self-host OCR assets. Only scanned pages need them.
const ocr = new URL('public/vendor/ocr/',root);
mkdirSync(ocr,{recursive:true});
function vendor(source,name) {
  copyFileSync(new URL('node_modules/'+source,root),new URL(name,ocr));
}
for(const name of ['tesseract.esm.min.js','worker.min.js','worker.min.js.LICENSE.txt','tesseract.min.js.LICENSE.txt']) vendor('tesseract.js/dist/'+name,name);
for(const name of ['tesseract-core-lstm.wasm.js','tesseract-core-simd-lstm.wasm.js','LICENSE']) vendor('tesseract.js-core/'+name,name);
for(const lang of ['eng','mar']) vendor('@tesseract.js-data/'+lang+'/4.0.0_best_int/'+lang+'.traineddata.gz',lang+'.traineddata.gz');
