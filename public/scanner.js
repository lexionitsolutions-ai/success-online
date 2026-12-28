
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
// Fit the first light paper edge seen from each side of a small preview.
export function pageCorners(data,w,h){
  const gray=new Uint8Array(w*h);
  for(let i=0;i<gray.length;i++)gray[i]=(data[i*4]+2*data[i*4+1]+data[i*4+2])/4;
  function edge(vertical,reverse){
    const length=vertical?h:w,depth=vertical?w:h,points=[];
    for(let t=0;t<length;t+=3){
      const at=d=>{
        const p=reverse?depth-1-d:d;
        return gray[vertical?t*w+p:p*w+t];
      };
      for(let d=2;d<depth*.68;d++){
        if(at(d)>115&&at(d)-at(d-2)>28&&at(d+2)-at(d-2)>22){
          points.push([t,reverse?depth-1-d:d]);break;
        }
      }
    }
    let best=null,count=length*.11;
    for(let i=0;i<points.length;i+=3){
      const [x,y]=points[i];
      for(let j=i+1;j<points.length;j+=3){
        const [u,v]=points[j];
        if(u-x<length*.23)continue;
        const m=(v-y)/(u-x),b=y-m*x;
        if(Math.abs(m)>.55)continue;
        let hits=0;
        for(const [a,c] of points)if(Math.abs(m*a+b-c)<2)hits++;
        if(hits>count){count=hits;best={m,b};}
      }
    }
    return best;
  }
  const l=edge(true,false),r=edge(true,true),t=edge(false,false),b=edge(false,true);
  if(!l||!r||!t||!b)return null;
  function cross(a,c){
    const x=(a.b+a.m*c.b)/(1-a.m*c.m);
    return [x,c.m*x+c.b];
  }
  const corners=[cross(l,t),cross(r,t),cross(r,b),cross(l,b)];
  if(corners.some(([x,y])=>x<2||x>w-3||y<2||y>h-3))return null;
  const [tl,tr,br,bl]=corners;
  if(Math.min(tr[0]-tl[0],br[0]-bl[0])<w*.34||
     Math.min(bl[1]-tl[1],br[1]-tr[1])<h*.34)return null;
  return corners;
}

const fullPage=()=>[[0,0],[1,0],[1,1],[0,1]];

// Map the output rectangle back into the source quadrilateral, sampling
// between adjacent pixels to preserve small type on slanted pages.
async function straighten(source,points,name){
  const src=source.getContext('2d'),W=source.width,H=source.height;
  const [a,b,c,d]=points.map(([x,y])=>[x*(W-1),y*(H-1)]);
  const distance=(p,q)=>Math.hypot(p[0]-q[0],p[1]-q[1]);
  const out=document.createElement('canvas'),ctx=out.getContext('2d');
  const w=out.width=Math.round(Math.max(distance(a,b),distance(c,d)))+1;
  const h=out.height=Math.round(Math.max(distance(a,d),distance(b,c)))+1;
  const dx=b[0]-c[0],dy=b[1]-c[1],ex=d[0]-c[0],ey=d[1]-c[1];
  const sx=a[0]-b[0]+c[0]-d[0],sy=a[1]-b[1]+c[1]-d[1];
  const det=dx*ey-ex*dy;
  if(Math.abs(det)<1||w<2||h<2)throw Error('Move the corners farther apart.');
  const g=(sx*ey-ex*sy)/det,k=(dx*sy-sx*dy)/det;
  const input=src.getImageData(0,0,W,H).data,result=ctx.createImageData(w,h),pixels=result.data;
  let index=0;
  for(let j=0;j<h;j++){
    const v=j/(h-1);
    for(let i=0;i<w;i++){
      const u=i/(w-1),z=1+g*u+k*v;
      const x=Math.max(0,Math.min(W-1,((1-u-v)*a[0]+u*(1+g)*b[0]+v*(1+k)*d[0])/z));
      const y=Math.max(0,Math.min(H-1,((1-u-v)*a[1]+u*(1+g)*b[1]+v*(1+k)*d[1])/z));
      const X=Math.min(W-2,Math.floor(x)),Y=Math.min(H-2,Math.floor(y)),fx=x-X,fy=y-Y;
      for(let p=(Y*W+X)*4,end=p+3;p<end;p++){
        const q=p+4*W;
        pixels[index++]=(1-fy)*((1-fx)*input[p]+fx*input[p+4])+fy*((1-fx)*input[q]+fx*input[q+4]);
      }
      pixels[index++]=255;
    }
  }
  ctx.putImageData(result,0,0);
  return new File([await jpeg(out,.96)],name.replace(/\.[^.]+$/,'.jpg'),{type:'image/jpeg'});
}

async function editCorners(page){
  const source=document.createElement('canvas'),bitmap=await createImageBitmap(page.base||page.original);
  const scale=Math.min(1,3000/Math.max(bitmap.width,bitmap.height));
  source.width=Math.round(bitmap.width*scale);source.height=Math.round(bitmap.height*scale);
  const ctx=source.getContext('2d');
  ctx.fillStyle='white';ctx.fillRect(0,0,source.width,source.height);
  ctx.drawImage(bitmap,0,0,source.width,source.height);bitmap.close();
  const editor=document.createElement('dialog');
  editor.className='plan-modal scan-editor';
  editor.innerHTML='<h2>Adjust edges</h2><p>Drag each corner to the edge of the page.</p><div class="scan-sheet"><canvas></canvas></div><p role="alert"></p><footer><button type="button">Cancel</button><button type="button">Full image</button><button type="button">Apply crop</button></footer>';
  const sheet=editor.querySelector('.scan-sheet'),mask=sheet.firstChild;
  sheet.prepend(source);
  const [cancel,reset,apply]=editor.querySelectorAll('button');
  let points=structuredClone(page.points||fullPage());
  const handles=['Top left','Top right','Bottom right','Bottom left'].map((label,i)=>{
    const handle=document.createElement('button');
    handle.type='button';handle.setAttribute('aria-label',label+' corner');sheet.append(handle);
    function move(x,y){
      const next=points.slice();
      next[i]=[x,y].map(n=>Math.max(0,Math.min(1,n)));
      if(next.every(([a,b],j)=>{
        const [c,d]=next[(j+1)%4],[e,f]=next[(j+2)%4];
        return (c-a)*(f-b)-(d-b)*(e-a)>.008;
      })){points=next;paint();}
    }
    handle.onpointerdown=e=>handle.setPointerCapture(e.pointerId);
    handle.onpointermove=e=>{
      if(!handle.hasPointerCapture(e.pointerId))return;
      const r=sheet.getBoundingClientRect();
      move((e.clientX-r.left)/r.width,(e.clientY-r.top)/r.height);
    };
    handle.onkeydown=e=>{
      const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
      if(delta){e.preventDefault();move(points[i][0]+delta[0]/500,points[i][1]+delta[1]/500);}
    };
    return handle;
  });
  function paint(){
    const w=mask.width=sheet.clientWidth*2,h=mask.height=sheet.clientHeight*2;
    const pen=mask.getContext('2d');
    pen.beginPath();
    points.forEach(([x,y],i)=>{
      handles[i].style.left=x*100+'%';handles[i].style.top=y*100+'%';
      pen.lineTo(x*w,y*h);
    });
    pen.closePath();pen.strokeStyle='#40f3cf';pen.lineWidth=4;pen.stroke();
    pen.rect(0,0,w,h);pen.fillStyle='#020c1baa';pen.fill('evenodd');
  }
  document.body.append(editor);editor.showModal();
  const observer=new ResizeObserver(paint);observer.observe(sheet);paint();
  return new Promise(resolve=>{
    editor.onclose=()=>{observer.disconnect();editor.remove();resolve();};
    cancel.onclick=()=>editor.close();
    reset.onclick=()=>{points=fullPage();paint();};
    editor.oncancel=e=>{if(editor.inert)e.preventDefault();};
    apply.onclick=async()=>{
      editor.inert=true;
      try{
        page.file=await straighten(source,points,page.original.name);
        page.points=points;editor.close();
      }catch(e){editor.querySelector('[role=alert]').textContent=e.message;}
      finally{editor.inert=false;}
    };
  });
}

export function review(files,crop,multiple=true,camera=false){
  return new Promise(resolve=>{
    const dialog=document.createElement('dialog');
    dialog.className='plan-modal scanner';
    dialog.innerHTML='<h2>Review pages</h2><video muted playsinline hidden></video><div class="scan-controls"></div><p role="alert"></p><div class="scan-pages"></div>';
    document.body.append(dialog);dialog.showModal();
    const video=dialog.querySelector('video'),controls=dialog.querySelector('.scan-controls'),list=dialog.querySelector('.scan-pages'),status=dialog.querySelector('p');
    const overlay=document.createElement('canvas'),sample=document.createElement('canvas');
    const pen=overlay.getContext('2d'),ctx=sample.getContext('2d',{willReadFrequently:true});
    const frame=document.createElement('div'),hint=document.createElement('div');
    frame.style.cssText='position:relative;background:#111;border-radius:12px;overflow:hidden';
    overlay.style.cssText='position:absolute;inset:0;width:100%;height:100%;object-fit:contain;pointer-events:none';
    hint.style.cssText='text-align:center;font-weight:600;padding:8px';
    hint.setAttribute('role','status');
    video.before(frame);frame.append(video,overlay);frame.after(hint);
    const top=document.createElement('div');
    top.className='scan-top';frame.before(top);
    top.append(dialog.querySelector('h2'));hint.className='scan-hint';
    frame.className='scan-view';
    let stream,busy=false,urls=[],timer,automatic=true,anchor,since,last,locked=false,missing=0;
    const pages=files.map(file=>({file,original:file}));
    function stop(){
      clearInterval(timer);anchor=null;locked=false;missing=0;
      hint.hidden=frame.hidden=true;
      stream?.getTracks().forEach(t=>t.stop());stream=null;video.srcObject=null;video.hidden=true;
    }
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
    async function capture(corners){
      const c=document.createElement('canvas'),w=video.videoWidth,h=video.videoHeight;

      c.width=w;c.height=h;
      c.getContext('2d').drawImage(video,0,0);
      if(!corners){
        ctx.drawImage(c,0,0,sample.width,sample.height);
        corners=pageCorners(ctx.getImageData(0,0,sample.width,sample.height).data,sample.width,sample.height);
      }
      const original=new File([await jpeg(c,.96)],'scan-'+Date.now()+'.jpg',{type:'image/jpeg'});
      // Inset one preview pixel to exclude the blended paper/background seam.
      const points=corners?.map(([x,y],i)=>[
        (x+.5+([0,3].includes(i)?1:-1))/sample.width,
        (y+.5+(i<2?1:-1))/sample.height
      ]);
      const file=points?await straighten(c,points,original.name):original;
      pages.push({file,original,points});locked=true;missing=0;anchor=null;
      if(!multiple)stop();
      draw();
    }
    function guide(message){if(hint.textContent!==message)hint.textContent=message;}
    async function inspect(){
      if(!automatic||busy||document.hidden||video.readyState<2||!stream)return;
      const now=performance.now(),w=sample.width,h=sample.height;
      if(now-last>350)anchor=null;
      last=now;
      ctx.drawImage(video,0,0,w,h);
      const corners=pageCorners(ctx.getImageData(0,0,w,h).data,w,h);
      pen.clearRect(0,0,w,h);
      if(locked){
        missing=corners?0:missing+1;
        if(missing<5)return guide('Page saved. Move it out of view for the next scan.');
        locked=false;
      }
      if(!corners){anchor=null;return guide('Fit all four edges in view on a darker surface');}
      if(!anchor||corners.some(([x,y],i)=>Math.hypot(x-anchor[i][0],y-anchor[i][1])>3)){
        anchor=corners;since=now;
      }
      const elapsed=now-since;
      pen.beginPath();corners.forEach(([x,y])=>pen.lineTo(x,y));pen.closePath();
      pen.strokeStyle=elapsed>400?'#37efac':'#ffcf51';pen.stroke();
      guide('Hold steady…');
      if(elapsed<900)return;
      busy=true;guide('Scanning…');
      try{await capture(corners);}
      catch{automatic=false;draw();status.textContent='Auto scan failed. Try Capture.';}
      finally{busy=false;}
    }
    async function start(){
      try{
        stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:2400},height:{ideal:1800}}});
        video.srcObject=stream;video.hidden=frame.hidden=false;video.style.display='block';await video.play();
        const scale=224/Math.max(video.videoWidth,video.videoHeight);
        overlay.width=sample.width=Math.round(video.videoWidth*scale);
        overlay.height=sample.height=Math.round(video.videoHeight*scale);
        timer=setInterval(inspect,125);
      }catch{stop();status.textContent='Camera unavailable. Allow camera access or choose files.';}
      draw();
    }
    function draw(){
      dialog.classList.toggle('shooting',!!stream);
      top.querySelector('button')?.remove();
      top.firstChild.textContent=stream?'Scan document':'Review pages';
      hint.hidden=frame.hidden=!stream;list.hidden=!!stream;
      clear();controls.replaceChildren();list.replaceChildren();
      button(controls,'Cancel',()=>finish(null));
      if(stream){
        hint.hidden=false;
        guide(automatic?(locked?'Page saved. Move it out of view for the next scan.':'Looking for a page…'):'Tap Capture when ready');
        button(top,'Auto scan '+(automatic?'on':'off'),()=>{
          automatic=!automatic;anchor=null;
          pen.clearRect(0,0,sample.width,sample.height);draw();
        });
        top.querySelector('button').setAttribute('aria-pressed',String(automatic));
        button(controls,'Capture ('+pages.length+')',()=>capture());
        button(controls,'Review',()=>{stop();draw();});
        const [cancel,shutter,review]=controls.children;
        cancel.innerHTML='<span aria-hidden="true">&times;</span>Cancel';
        shutter.setAttribute('aria-label','Capture ('+pages.length+')');
        shutter.innerHTML='<span aria-hidden="true"></span>Capture';
        review.setAttribute('aria-label','Review');
        review.innerHTML='<span aria-hidden="true">'+pages.length+'</span>Review';
        if(pages.length&&pages.at(-1).file.type.startsWith('image/')){
          const url=URL.createObjectURL(pages.at(-1).file);urls.push(url);
          review.firstChild.style.backgroundImage='linear-gradient(#0006,#0006),url('+url+')';
        }
        return;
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
          img.title='Adjust edges';img.alt+=' · Adjust edges';
          const edit=async()=>{await editCorners(page);draw();};
          button(tools,'Crop',edit);
          img.onclick=()=>tools.firstChild.click();
          button(tools,'Zoom',()=>img.classList.toggle('zoom'));
          for(const dir of [-1,1])button(tools,dir===1?'Rotate right':'Rotate left',async()=>{
            const base=await photo(page.base||page.original,dir,false);
            const rotated=page.points?await photo(file,dir,false):base;
            if(page.points){
              const points=page.points.map(([x,y])=>dir===1?[1-y,x]:[y,1-x]);
              if(dir===1)points.unshift(points.pop());else points.push(points.shift());
              page.points=points;
            }
            page.base=base;page.file=rotated;draw();
          });
          button(tools,'Reset',()=>{page.file=page.original;delete page.base;delete page.points;draw();});
        }
        for(const dir of [-1,1])if(pages[i+dir])button(tools,dir===1?'Down':'Up',()=>{pages.splice(i,1);pages.splice(i+dir,0,page);draw();});
        button(tools,'Replace',()=>pick(i));button(tools,'Remove',()=>{pages.splice(i,1);draw();});
      });
    }
    draw();if(camera)controls.children[1].click();
  });
}
