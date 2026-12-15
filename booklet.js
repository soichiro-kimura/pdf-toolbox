const sizes={"A3":[420,297],"A4":[297,210],"B4":[364,257],"B5":[257,182]};
const PT=72/25.4;
function order(n,right=false){
  if(!Number.isInteger(n)||n<1)throw new Error("PDFにページがありません。");
  const total=Math.ceil(n/4)*4;
  return Array.from({length:total/4},(_,i)=>{
    const front=[total-2*i,1+2*i],back=[2+2*i,total-1-2*i];
    return [front,back].map(pair=>(right?pair.slice().reverse():pair).map(p=>p>n?null:p));
  });
}

function pageInfo(page){
  const media=page.getMediaBox(),crop=page.getCropBox();
  const left=Math.max(media.x,crop.x),bottom=Math.max(media.y,crop.y),
    right=Math.min(media.x+media.width,crop.x+crop.width),
    top=Math.min(media.y+media.height,crop.y+crop.height);
  const w=right-left,h=top-bottom;
  if(!Number.isFinite(w)||!Number.isFinite(h)||w<=0||h<=0)throw new Error("不正なページサイズです。");
  const angle=((page.getRotation().angle%360)+360)%360;
  if(![0,90,180,270].includes(angle))throw new Error("非対応のページ回転角です。");
  const unit=page.node.lookupMaybe(PDFLib.PDFName.of("UserUnit"),PDFLib.PDFNumber)?.asNumber()??1;
  if(!Number.isFinite(unit)||unit<=0)throw new Error("不正な UserUnit です。");
  return {box:{left,bottom,right,top},w,h,angle,unit,
    displayW:(angle%180?h:w)*unit,displayH:(angle%180?w:h)*unit};
}

function paperSize(size,first){
  if(size==="AUTO")return [2*first.displayW,first.displayH];
  return sizes[size].map(mm=>mm*PT);
}

function placement(info,W,H,margin,slot,enlarge){
  const half=W/2,m=margin*PT;
  if(!Number.isFinite(m)||m<0||2*m>=Math.min(half,H))throw new Error("追加余白が大きすぎるか、不正です。");
  let scale=Math.min((half-2*m)/info.displayW,(H-2*m)/info.displayH);
  if(!enlarge)scale=Math.min(1,scale);
  const w=info.w*info.unit*scale,h=info.h*info.unit*scale;
  let x=slot*half+(half-info.displayW*scale)/2,y=(H-info.displayH*scale)/2;
  if(info.angle===90)y+=w;
  if(info.angle===180){x+=w;y+=h;}
  if(info.angle===270)x+=h;
  return {x,y,width:w,height:h,angle:-info.angle};
}

async function convert(source,settings,progress=()=>{}){
  const pages=source.getPages(), n=pages.length, layout=order(n,settings.right);
  const infos=pages.map(pageInfo);
  const [W,H]=paperSize(settings.size,infos[0]);
  placement(infos[0],W,H,settings.margin,0,settings.enlarge);
  const out=await PDFLib.PDFDocument.create();
  const printable=[],boxes=[],indices=[];
  for(let i=0;i<n;i++){
    const content=pages[i].node.Contents();
    if(!content||(content instanceof PDFLib.PDFArray&&content.size()===0))continue;
    printable.push(pages[i]);boxes.push(infos[i].box);indices.push(i);
  }
  const embeddings=await out.embedPages(printable,boxes);
  const embedded=new Map(indices.map((idx,i)=>[idx,embeddings[i]]));
  for(let i=0;i<layout.length;i++){
    for(const pair of layout[i]){
      const sheet=out.addPage([W,H]);
      pair.forEach((number,slot)=>{
        if(number===null||!embedded.has(number-1))return;
        const {angle,...p}=placement(infos[number-1],W,H,settings.margin,slot,settings.enlarge);
        sheet.drawPage(embedded.get(number-1),{...p,rotate:PDFLib.degrees(angle)});
      });
    }
    progress(i+1,layout.length);
    if(i%8===0)await new Promise(resolve=>setTimeout(resolve,0));
  }
  return {bytes:await out.save(),sheets:layout.length,pages:n,padded:layout.length*4-n};
}

function restorePlan(count,s){
  if(!Number.isInteger(count)||count<1)throw Error("PDFにページがありません。");
  const faces=[], pair=(a,b)=>s.right?[b,a]:[a,b];
  const cover=(number,side)=>side==="full"?[number]:side==="left"?[number,null]:[null,number];
  if(s.scan==="sheets"){
    if(count%2!==0)throw Error("用紙の表裏順では偶数面が必要です。スキャン漏れがないか確認してください。");
    faces.push(...order(count*2,s.right).flat());
  }else if(s.scan==="outer"){
    faces.push(pair(count*2,1));
    for(let i=1;i<count;i++)faces.push(pair(2*i,2*i+1));
  }else if(s.scan==="separate"||s.scan==="front"){
    const back=s.scan==="separate";
    if(count<(back?2:1))throw Error("表紙・裏表紙を別々にコピーしたPDFを選んでください。");
    const total=2*count-(back?2:1);
    faces.push(cover(1,s.frontSide));
    for(let i=1;i<count-(back?1:0);i++)faces.push(pair(2*i,2*i+1));
    if(back)faces.push(cover(total,s.backSide));
  }else if(s.scan==="spreads"){
    for(let i=0;i<count;i++)faces.push(pair(2*i+1,2*i+2));
  }else throw Error("コピー方法を選択してください。");
  const items=[];
  faces.forEach((face,index)=>face.forEach((number,slot)=>{
    if(number!==null)items.push({index,side:face.length===1?"full":slot===0?"left":"right",number});
  }));
  items.sort((a,b)=>a.number-b.number);
  if(!Number.isInteger(s.trim)||s.trim<0||s.trim>=items.length)throw Error("末尾の削除ページ数は出力ページ数より小さくしてください。");
  if(!Number.isFinite(s.split)||s.split<5||s.split>95)throw Error("分割位置は5〜95%で指定してください。");
  return {faces,items:items.slice(0,items.length-s.trim),total:items.length};
}

function cropInfo(info,side,split){
  if(side==="full")return info;
  const box={...info.box},f=split/100;
  // Translate the boundary in the displayed coordinate system into PDF user space.
  if(info.angle===0||info.angle===180){
    const cut=box.left+info.w*(info.angle===0?f:1-f);
    if((side==="left")===(info.angle===0))box.right=cut;else box.left=cut;
  }else{
    const cut=box.bottom+info.h*(info.angle===90?f:1-f);
    if((side==="left")===(info.angle===90))box.top=cut;else box.bottom=cut;
  }
  const w=box.right-box.left,h=box.top-box.bottom;
  return {...info,box,w,h,displayW:(info.angle%180?h:w)*info.unit,displayH:(info.angle%180?w:h)*info.unit};
}

async function restore(source,s,progress=()=>{}){
  const pages=source.getPages(),plan=restorePlan(pages.length,s),infos=pages.map(pageInfo);
  const out=await PDFLib.PDFDocument.create();
  const crops=plan.items.map(item=>cropInfo(infos[item.index],item.side,s.split));
  const printable=[],boxes=[],indices=[];
  plan.items.forEach((item,i)=>{
    const page=pages[item.index],content=page.node.Contents();
    if(!content||(content instanceof PDFLib.PDFArray&&content.size()===0))return;
    printable.push(page);boxes.push(crops[i].box);indices.push(i);
  });
  // Embed clipped forms in one operation so source resources can be shared.
  const embeddings=printable.length?await out.embedPages(printable,boxes):[];
  const embedded=new Map(indices.map((idx,i)=>[idx,embeddings[i]]));
  for(let i=0;i<crops.length;i++){
    const info=crops[i],page=out.addPage([info.displayW,info.displayH]);
    if(embedded.has(i)){
      const {angle,...p}=placement(info,info.displayW*2,info.displayH,0,0,false);
      page.drawPage(embedded.get(i),{...p,rotate:PDFLib.degrees(angle)});
    }
    progress(i+1,crops.length);
    if(i%8===0)await tick();
  }
  return {bytes:await out.save(),mode:"restore",pages:pages.length,outputPages:crops.length};
}

const $=id=>document.getElementById(id);
const state={files:[],meta:[],sheet:0,token:0,loading:false,busy:false,urls:[]};
const binding=()=>document.querySelector('input[name="binding"]:checked').value==="R";
const PAGE_META={"impose":{"path":"./","url":"https://soichiro-kimura.github.io/pdf-toolbox/","title":"PDFを冊子印刷用に変換・面付け【無料】 | PDF Toolbox","heading":"PDF冊子印刷・面付け","description":"PDFを中綴じ冊子印刷用に無料で変換。A3・A4・B4・B5、左開き・右開き、白紙追加、余白調整に対応。登録不要、iPhone・PCのブラウザ内で処理します。","intro":"PDFを二つ折りの冊子印刷用に面付けします。無料・登録不要。ファイルはブラウザ内で処理されます。","name":"PDF冊子印刷・面付け"},"restore":{"path":"./restore.html","url":"https://soichiro-kimura.github.io/pdf-toolbox/restore.html","title":"見開きPDFを分割・冊子のページ順を復元【無料】 | PDF Toolbox","heading":"見開きPDF分割・冊子の復元","description":"スキャンした冊子や見開きPDFを左右に分割し、読む順番に並べ替える無料ツール。中綴じ冊子の逆面付け、右開き、分割位置調整に対応。登録・アップロード不要。","intro":"コピー・スキャンした冊子の見開きPDFを左右に分割し、1ページずつ読む順番に戻します。無料・登録不要。","name":"見開きPDF分割・冊子の復元"}};
let currentMode=document.querySelector('#mode-select a[aria-current="page"]').dataset.mode;
const settings=()=>({mode:currentMode,size:$("paper").value,right:binding(),margin:$("margin").valueAsNumber,enlarge:$("enlarge").checked,scan:document.querySelector('input[name="scan-order"]:checked').value,frontSide:$("front-side").value,backSide:$("back-side").value,split:$("split").valueAsNumber,trim:$("trim").valueAsNumber});
const readableError=e=>{
  if(e?.name==="EncryptedPDFError"||/encrypted/i.test(e?.message||""))return "パスワード・暗号化付きPDFには対応していません。";
  return e?.message||String(e);
};
const fmtSize=n=>n>=1048576?(n/1048576).toFixed(1)+" MB":Math.max(1,Math.round(n/1024))+" KB";
const fmtMM=n=>Number((n/PT).toFixed(1));
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
function element(tag,cls,text){
  const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;
}
function clearResults(){
  for(const url of state.urls)URL.revokeObjectURL(url);
  state.urls=[];$("results").replaceChildren();$("result-section").hidden=true;
}
function controls(){
  $("files").disabled=state.busy||!window.PDFLib;
  $("settings").disabled=state.busy;
  $("mode-select").querySelectorAll("a").forEach(link=>{
    if(state.busy)link.setAttribute("aria-disabled","true");else link.removeAttribute("aria-disabled");
  });
  $("preview-file").disabled=state.busy||!state.files.length;
  $("generate").disabled=state.busy||state.loading||!window.PDFLib||!state.meta.some(m=>m&&!m.error);
  $("drop").classList.toggle("disabled",$("files").disabled);
}
function renderFiles(){
  const list=$("file-list");list.replaceChildren();
  state.files.forEach((f,i)=>{
    const li=element("li"),name=element("span","filename",f.name),m=state.meta[i];
    const desc=element("span",m?.error?"error":"file-meta",m?.error?m.error:m?m.count+"ページ · "+fmtSize(f.size):"読み込み中… · "+fmtSize(f.size));
    const remove=element("button","remove","×");remove.type="button";remove.setAttribute("aria-label",f.name+" を削除");remove.disabled=state.busy;remove.onclick=()=>selectFiles(state.files.filter((_,j)=>i!==j));
    const detail=element("div","file-detail");detail.append(name,desc);li.append(detail,remove);list.append(li);
  });
}
async function selectFiles(files){
  if(state.busy||!window.PDFLib)return;
  const token=++state.token;
  state.files=Array.from(files).filter(f=>/\.pdf$/i.test(f.name)||f.type==="application/pdf");
  state.meta=[];state.sheet=0;state.loading=!!state.files.length;clearResults();
  $("status").textContent=state.files.length?"PDFを確認しています…":"";
  const select=$("preview-file");select.replaceChildren();
  if(!state.files.length)select.append(new Option("PDF未選択",""));
  else state.files.forEach((f,i)=>select.append(new Option(f.name,String(i))));
  renderFiles();renderPreview();controls();
  for(let i=0;i<state.files.length;i++){
    const f=state.files[i];
    try{
      const doc=await PDFLib.PDFDocument.load(await f.arrayBuffer());
      const pages=doc.getPages();
      if(!pages.length)throw Error("PDFにページがありません。");
      const infos=pages.map(pageInfo),info=infos[0];
      if(token!==state.token)return;
      state.meta[i]={count:pages.length,first:info,infos};
    }catch(e){
      if(token!==state.token)return;
      state.meta[i]={error:readableError(e)};
    }
    renderFiles();renderPreview();await tick();
    if(token!==state.token)return;
  }
  state.loading=false;$("status").textContent="";controls();
}
function scanExample(scan,s){
  const counts={sheets:4,separate:5,front:4,outer:4,spreads:3};
  const {faces}=restorePlan(counts[scan],{...s,scan,trim:0,split:50});
  // The spread-only example skips original pages 1 and 8.
  return scan==="spreads"?faces.map(face=>face.map(n=>n===null?null:n+1)):faces;
}
let scanExampleKey="";
function renderScanExamples(s){
  const key=JSON.stringify([s.right,s.frontSide,s.backSide]);
  if(key===scanExampleKey)return;
  scanExampleKey=key;
  document.querySelectorAll("[data-scan-example]").forEach(diagram=>{
    const scan=diagram.dataset.scanExample;
    const faces=scanExample(scan,s);
    diagram.replaceChildren();
    faces.forEach((face,i)=>{
      const sample=element("span","scan-sample");
      const paper=element("span",face.length===1?"scan-paper single":"scan-paper");
      face.forEach(number=>{
        paper.append(element("span",number===null?"scan-half empty":"scan-half",number===null?"—":String(number)));
      });
      sample.append(paper);
      if(scan==="sheets")sample.append(element("span","scan-face-label",(Math.floor(i/2)+1)+"枚目 "+(i%2===0?"表":"裏")));
      else sample.append(element("span","scan-face-label",(i+1)+"面目"));
      diagram.append(sample);
    });
    const description=faces.map(face=>face.map(n=>n===null?"空白":String(n)).join("・")).join("、次に ");
    document.querySelector('[data-scan-text="'+scan+'"]').textContent="コピー順： "+description+"。";
  });
}
function syncPageMetadata(mode){
  const m=PAGE_META[mode];
  document.title=m.title;
  $("page-title").textContent=m.heading;
  $("intro").textContent=m.intro;
  document.querySelector('meta[name="description"]').content=m.description;
  document.querySelector('link[rel="canonical"]').href=m.url;
  for(const [property,value] of [["og:title",m.title],["og:description",m.description],["og:url",m.url]]){
    document.querySelector('meta[property="'+property+'"]').content=value;
  }
  document.querySelector('meta[name="twitter:title"]').content=m.title;
  document.querySelector('meta[name="twitter:description"]').content=m.description;
  $("app-schema").textContent=JSON.stringify({"@context":"https://schema.org","@type":"WebApplication",name:m.name,url:m.url,description:m.description,inLanguage:"ja",applicationCategory:"UtilitiesApplication",operatingSystem:"Web browser",browserRequirements:"JavaScript required",isAccessibleForFree:true,offers:{"@type":"Offer",price:"0",priceCurrency:"JPY"}});
  $("mode-select").querySelectorAll("a").forEach(link=>{
    if(link.dataset.mode===mode)link.setAttribute("aria-current","page");else link.removeAttribute("aria-current");
  });
}
function syncMode(){
  const s=settings(),restoreMode=s.mode==="restore";
  $("impose-paper").hidden=restoreMode;
  $("impose-options").hidden=restoreMode;
  $("restore-options").hidden=!restoreMode;
  $("front-options").hidden=!(s.scan==="separate"||s.scan==="front");
  $("back-options").hidden=s.scan!=="separate";
  if(restoreMode)renderScanExamples(s);
  syncPageMetadata(s.mode);
  $("section-name").textContent=restoreMode?"冊子の復元":"冊子印刷";
  $("preview-heading").textContent=restoreMode?"復元プレビュー":"面付けプレビュー";
  $("print-guide").hidden=restoreMode;
  $("restore-guide").hidden=!restoreMode;
}
function renderRestorePreview(m,s){
  const plan=restorePlan(m.count,s),n=plan.faces.length;
  state.sheet=Math.max(0,Math.min(state.sheet,n-1));
  const info=m.infos[state.sheet],face=plan.faces[state.sheet];
  $("summary").textContent=m.count+"面のコピー → "+plan.items.length+"ページ（1ページずつ）"+(s.trim?" ／ 末尾"+s.trim+"ページを除外":"");
  $("sheet-counter").textContent=(state.sheet+1)+" / "+n+" 面";
  $("previous").disabled=state.sheet===0;$("next").disabled=state.sheet===n-1;
  const faces=$("faces");faces.replaceChildren();
  const wrap=element("div","face"),label=element("div","face-label","元PDF "+(state.sheet+1));
  const paper=element("div","paper");
  paper.style.aspectRatio=info.displayW+" / "+info.displayH;
  face.forEach((p,i)=>{
    const omit=p===null||p>plan.items.length;
    const slot=element("div",omit?"slot blank":"slot");
    if(face.length===2)slot.style.flex="0 0 "+(i===0?s.split:100-s.split)+"%";
    const page=element("div","slot-page");
    page.append(element("strong","page-number",omit?"除外":String(p)));
    if(!omit)page.append(element("small","","出力ページ"));
    slot.append(page);paper.append(slot);
  });
  wrap.append(label,paper);faces.append(wrap);
  $("sheets").hidden=false;
}

function renderPreview(){
  const i=Number($("preview-file").value),m=state.meta[i],s=settings();
  $("sheets").hidden=true;$("preview-error").textContent="";
  if(!state.files.length){$("summary").textContent="PDFを選択してください。";return;}
  if(!m){$("summary").textContent="読み込み中…";return;}
  if(m.error){$("summary").textContent="プレビューできません。";$("preview-error").textContent=m.error;return;}
  try{
    if(s.mode==="restore"){renderRestorePreview(m,s);return;}
    const layout=order(m.count,s.right),[W,H]=paperSize(s.size,m.first);
    placement(m.first,W,H,s.margin,0,s.enlarge);
    state.sheet=Math.max(0,Math.min(state.sheet,layout.length-1));
    $("summary").textContent=m.count+"ページ ＋ 白紙"+(layout.length*4-m.count)+"ページ → "+layout.length+"枚・"+layout.length*2+"面（"+fmtMM(W)+" × "+fmtMM(H)+" mm）";
    $("sheet-counter").textContent=(state.sheet+1)+" / "+layout.length+" 枚";
    $("previous").disabled=state.sheet===0;$("next").disabled=state.sheet===layout.length-1;
    const faces=$("faces");faces.replaceChildren();
    layout[state.sheet].forEach((pair,i)=>{
      const wrap=element("div","face"),label=element("div","face-label",i===0?"表":"裏");
      const paper=element("div","paper");paper.style.aspectRatio=W+" / "+H;
      pair.forEach(p=>{
        const slot=element("div",p===null?"slot blank":"slot");const page=element("div","slot-page");
        page.style.inset=Math.min(45,s.margin*PT/H*100)+"% "+Math.min(45,s.margin*PT/(W/2)*100)+"%";
        page.append(element("strong","page-number",p===null?"白紙":String(p)));
        if(p!==null)page.append(element("small","","ページ"));
        slot.append(page);paper.append(slot);
      });
      wrap.append(label,paper);faces.append(wrap);
    });
    $("sheets").hidden=false;
  }catch(e){$("summary").textContent="設定を確認してください。";$("preview-error").textContent=readableError(e);}
}
function resultRow(f,out){
  const row=element("div","result"),detail=element("div","result-detail");
  const name=f.name.replace(/\.pdf$/i,"")+(out.mode==="restore"?"_restored.pdf":"_booklet.pdf");
  detail.append(element("strong","filename",name),element("small","",(out.mode==="restore"?out.pages+"面 → "+out.outputPages+"ページ":out.pages+"ページ → "+out.sheets+"枚・"+out.sheets*2+"面")+" ／ "+fmtSize(out.bytes.length)));
  const blob=new Blob([out.bytes],{type:"application/pdf"}),url=URL.createObjectURL(blob);state.urls.push(url);
  const actions=element("div","actions"),open=element("a","button","開く"),save=element("a","button","ダウンロード");
  open.href=url;open.target="_blank";open.rel="noopener";save.href=url;save.download=name;actions.append(open,save);
  if(navigator.share&&navigator.canShare){
    const file=new File([blob],name,{type:"application/pdf"});
    if(navigator.canShare({files:[file]})){
      const share=element("button","primary small","共有・印刷");share.type="button";
      share.onclick=async()=>{try{await navigator.share({files:[file],title:name});}catch(e){if(e.name!=="AbortError")$("status").textContent="共有できませんでした。PDFを開くか保存して印刷してください。";}};
      actions.append(share);
    }
  }
  row.append(detail,actions);$("results").append(row);
  return save;
}
async function generate(){
  if(state.busy||state.loading)return;
  const s=settings();if(s.mode==="impose"&&(!Number.isFinite(s.margin)||s.margin<0||s.margin>100)){$("status").textContent="余白は0〜100 mmで入力してください。";return;}
  state.busy=true;clearResults();renderFiles();controls();
  $("generate").textContent="変換中…";
  $("result-section").hidden=false;$("progress").hidden=false;$("progress").max=state.files.length;$("progress").value=0;
  let success=0;
  for(let i=0;i<state.files.length;i++){
    const f=state.files[i];$("status").textContent="変換中 "+(i+1)+" / "+state.files.length+"："+f.name;
    await tick();
    try{
      if(state.meta[i]?.error)throw Error(state.meta[i].error);
      const source=await PDFLib.PDFDocument.load(await f.arrayBuffer());
      const out=await (s.mode==="restore"?restore:convert)(source,s,(done,total)=>{$("progress").value=i+done/total;});
      const downloadLink=resultRow(f,out);success++;
      // Request each PDF separately; keep the visible link if automatic downloads are blocked.
      try{downloadLink.click();}catch(e){console.warn("Automatic download unavailable:",e);}
    }catch(e){
      const row=element("div","result");row.append(element("strong","filename",f.name),element("p","error",readableError(e)));$("results").append(row);
    }
    $("progress").value=i+1;await tick();
  }
  $("progress").hidden=true;
  $("status").textContent=success+" / "+state.files.length+"件の変換が完了しました。"+(success?" 自動でダウンロードされない場合は、生成結果から保存してください。":"");
  $("generate").textContent="変換してダウンロード";
  state.busy=false;renderFiles();controls();
}
$("files").addEventListener("change",e=>{const files=Array.from(e.target.files);e.target.value="";if(files.length)selectFiles(files);});
const drop=$("drop");
drop.addEventListener("dragover",e=>{e.preventDefault();if(!state.busy)drop.classList.add("dragging");});
drop.addEventListener("dragleave",()=>drop.classList.remove("dragging"));
drop.addEventListener("drop",e=>{e.preventDefault();drop.classList.remove("dragging");if(!state.busy&&e.dataTransfer.files.length)selectFiles(e.dataTransfer.files);});
$("settings").addEventListener("input",()=>{syncMode();renderPreview();if(state.urls.length)$("status").textContent="設定が変更されました。再生成すると反映されます。";});
function switchMode(mode){
  if(mode===currentMode)return;
  currentMode=mode;state.sheet=0;
  if(!state.busy){clearResults();$("status").textContent="";}
  syncMode();renderPreview();controls();
}
$("mode-select").addEventListener("click",e=>{
  const link=e.target.closest("a[data-mode]");
  if(!link)return;
  if(state.busy){e.preventDefault();return;}
  if(e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
  e.preventDefault();
  const mode=link.dataset.mode;
  if(mode===currentMode)return;
  try{history.pushState(null,"",link.href);}
  catch(err){location.assign(link.href);return;}
  switchMode(mode);
});
window.addEventListener("popstate",()=>{
  const mode=location.pathname.endsWith("/restore.html")?"restore":"impose";
  switchMode(mode);
});
$("preview-file").onchange=()=>{state.sheet=0;renderPreview();};
$("previous").onclick=()=>{state.sheet--;renderPreview();};$("next").onclick=()=>{state.sheet++;renderPreview();};
$("generate").onclick=generate;
syncMode();controls();
if(!window.PDFLib)$("status").textContent="PDF処理ライブラリを読み込めませんでした。通信環境を確認して再読み込みしてください。";
if("serviceWorker" in navigator){
  navigator.serviceWorker.register("./sw.js").then(async reg=>{
    if(reg.active){$("offline").textContent="オフライン対応";return;}
    const worker=reg.installing||reg.waiting;
    if(worker)worker.addEventListener("statechange",()=>{if(worker.state==="redundant"&&!reg.active)$("offline").textContent="オフライン準備失敗";});
    await navigator.serviceWorker.ready;$("offline").textContent="オフライン対応";
  }).catch(()=>$("offline").textContent="オフライン未準備");
}else $("offline").textContent="オフライン非対応";
