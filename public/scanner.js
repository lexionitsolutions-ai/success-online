
function jpeg(canvas,quality){
  return new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('Image encoding failed')),'image/jpeg',quality));
}
async function photo(file,rotation=0,final=true){
  const image=await createImageBitmap(file);
  try{
    for(const limit of final?[2300,1900,1550,1250]:[3000]){
      const scale=Math.min(1,limit/Math.max(image.width,image.height));
      const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
      const w=Math.round(image.width*scale),h=Math.round(image.height*scale);
      canvas.width=rotation?h:w;canvas.height=rotation?w:h;
      ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.translate(canvas.width/2,canvas.height/2);ctx.rotate(rotation*Math.PI/2);
      ctx.drawImage(image,-w/2,-h/2,w,h);
      for(const quality of final?[.9,.8,.7]:[.96]){
        const blob=await jpeg(canvas,quality);
        if(!final||blob.size<500000)return new File([blob],file.name.replace(/\.[^.]*$/,'')+'.jpg',{type:'image/jpeg'});
      }
    }
    throw Error('Cannot keep this page readable under 500 KB. Crop it, retake in good light or use a PDF.');
  }finally{image.close();}
}
export function review(files,crop,multiple=true,camera=false){
  return new Promise(resolve=>{
    const dialog=document.createElement('dialog');
    dialog.className='plan-modal scanner';
    dialog.innerHTML='<h2>Review pages</h2><video muted playsinline hidden></video><div class="scan-controls"></div><p role="alert"></p><div class="scan-pages"></div>';
    document.body.append(dialog);dialog.showModal();
    const video=dialog.querySelector('video'),controls=dialog.querySelector('.scan-controls'),list=dialog.querySelector('.scan-pages'),status=dialog.querySelector('p');
    let stream,busy=false,urls=[];
    const pages=files.map(file=>({file,original:file}));
    function stop(){stream?.getTracks().forEach(t=>t.stop());stream=null;video.srcObject=null;video.hidden=true;}
    function clear(){urls.forEach(url=>URL.revokeObjectURL(url));urls=[];}
    function finish(result){stop();clear();dialog.close();dialog.remove();resolve(result);}
    dialog.oncancel=e=>{e.preventDefault();if(!busy)finish(null);};
    const icons={
      'Rotate left':'M3 10a9 9 0 1 1 2 8M3 4v6h6',
      'Rotate right':'M21 10a9 9 0 1 0-2 8M21 4v6h-6',
      Crop:'M6 3v13a2 2 0 0 0 2 2h13M3 6h13a2 2 0 0 1 2 2v13',
      Reset:'M4 8a9 9 0 1 1 0 8M4 3v5h5M12 7v5l3 2',
      Up:'M12 20V4m-7 7 7-7 7 7',Down:'M12 4v16m-7-7 7 7 7-7',
      Replace:'M3 7h17l-4-4m4 14H3l4 4',
      Remove:'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
      Zoom:'M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0M6 10h8m-4-4v8'
    };
    function button(parent,text,fn){
      const b=document.createElement('button');b.type='button';parent.append(b);
      if(icons[text]){
        b.title=text;b.setAttribute('aria-label',text);
        b.innerHTML='<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons[text]+'"/></svg>';
      }else b.textContent=text;
      b.onclick=async()=>{
        if(busy)return;
        busy=true;dialog.inert=true;status.textContent='';
        try{await fn();}catch(e){status.textContent=e.message;}finally{busy=false;dialog.inert=false;}
      };
    }
    function pick(index){
      const input=document.createElement('input');input.type='file';input.accept='image/png,image/jpeg,application/pdf';input.multiple=multiple&&index==null;
      input.onchange=()=>{
        for(const file of input.files){
          if(!file.size||file.size>10000000||!['image/png','image/jpeg','application/pdf'].includes(file.type)){status.textContent='Choose JPG, PNG or PDF up to 10 MB';continue;}
          pages[index??pages.length]={file,original:file};
        }
        draw();
      };
      input.click();
    }
    async function start(){
      try{
        stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:2400},height:{ideal:1800}}});
        video.srcObject=stream;video.hidden=false;await video.play();
      }catch{stop();status.textContent='Camera unavailable. Allow camera access or choose files.';}
      draw();
    }
    function draw(){
      clear();controls.replaceChildren();list.replaceChildren();
      button(controls,'Cancel',()=>finish(null));
      if(stream){
        button(controls,'Capture ('+pages.length+')',async()=>{
          const c=document.createElement('canvas');c.width=video.videoWidth;c.height=video.videoHeight;
          c.getContext('2d').drawImage(video,0,0);
          const file=new File([await jpeg(c,.94)],'scan-'+Date.now()+'.jpg',{type:'image/jpeg'});
          pages.push({file,original:file});if(!multiple)stop();draw();
        });
        button(controls,'Review',()=>{stop();draw();});
      }else{
        if(multiple||!pages.length){button(controls,'Camera',start);button(controls,'Add files',()=>pick());}
        if(pages.length)button(controls,'Done ('+pages.length+')',async()=>{
          const result=[];
          for(const {file} of pages){
            status.textContent='Preparing page '+(result.length+1);
            result.push(file.type==='application/pdf'?file:await photo(file));
          }
          finish(result);
        });
      }
      pages.forEach((page,i)=>{
        const row=document.createElement('section');list.append(row);
        const {file}=page;
        row.textContent=(i+1)+'. '+file.name+' · '+Math.ceil(file.size/1000)+' KB ';
        const tools=document.createElement('div');tools.className='photo-tools';row.append(tools);
        if(file.type!=='application/pdf'){
          const img=new Image();img.src=URL.createObjectURL(file);urls.push(img.src);img.alt='Page '+(i+1);row.prepend(img);
          img.title='Tap to crop';img.alt+=' · Tap to crop';
          button(tools,'Zoom',()=>img.classList.toggle('zoom'));
          const frame=document.createElement('div'),outline=document.createElement('span');
          frame.className='photo-frame';frame.append(img,outline);row.prepend(frame);
          let start,selection;
          img.draggable=false;
          const coords=e=>{
            const r=img.getBoundingClientRect();
            return [Math.min(1,Math.max(0,(e.clientX-r.left)/r.width)),Math.min(1,Math.max(0,(e.clientY-r.top)/r.height))];
          };
          img.onpointerdown=e=>{
            if(busy||!e.isPrimary||e.button!==0)return;
            start=coords(e);img.setPointerCapture(e.pointerId);
          };
          img.onpointermove=e=>{
            if(!start||!e.isPrimary)return;
            const [x,y]=coords(e),[a,b]=start;
            selection=[Math.min(a,x),Math.min(b,y),Math.max(a,x),Math.max(b,y)];
            outline.style.cssText='display:block;left:'+selection[0]*100+'%;top:'+selection[1]*100+'%;width:'+Math.abs(a-x)*100+'%;height:'+Math.abs(b-y)*100+'%';
          };
          img.onpointercancel=()=>{start=selection=null;outline.style.display='none';};
          img.onpointerup=e=>{
            if(!start||!e.isPrimary)return;
            start=null;outline.style.display='none';
            tools.querySelector('[aria-label=Crop]').click();
          };
          for(const dir of [-1,1])button(tools,dir===1?'Rotate right':'Rotate left',async()=>{page.file=await photo(file,dir,false);draw();});
          button(tools,'Crop',async()=>{const box=selection&&selection[2]-selection[0]>.04&&selection[3]-selection[1]>.04?selection.map(n=>n*1000):null;
            selection=null;page.file=await crop(file,box)||file;draw();});
          button(tools,'Reset',()=>{page.file=page.original;draw();});
        }
        for(const dir of [-1,1])if(pages[i+dir])button(tools,dir===1?'Down':'Up',()=>{pages.splice(i,1);pages.splice(i+dir,0,page);draw();});
        button(tools,'Replace',()=>pick(i));button(tools,'Remove',()=>{pages.splice(i,1);draw();});
      });
    }
    draw();if(camera)controls.children[1].click();
  });
}
