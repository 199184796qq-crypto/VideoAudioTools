import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lineKinds = new Set(["line", "curve", "polyline"]);

// Store the sampled smooth path, so the exported image follows the same curve.
function smoothPoints(points, width=1000, height=1000) {
  if (points.length < 3) return points;
  // Uniform spatial samples remove dependence on mouse event frequency.
  const spacing=Math.max(10,Math.min(width,height)*.025);
  let sampled=[points[0]],carry=0;
  for(let i=1;i<points.length;i++){
    let a=points[i-1],b=points[i];
    let distance=Math.hypot((b[0]-a[0])*width,(b[1]-a[1])*height);
    while(distance+carry>=spacing){
      const t=(spacing-carry)/distance;
      a=[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];sampled.push(a);
      distance=Math.hypot((b[0]-a[0])*width,(b[1]-a[1])*height);carry=0;
    }
    carry+=distance;
  }
  sampled.push(points.at(-1));
  // Broader spatial averaging rounds local bends while keeping both anchors.
  for(let pass=0;pass<3;pass++){
    sampled=sampled.map((p,i,all)=>{
      if(i===0||i===all.length-1)return p;
      const radius=Math.min(3,i,all.length-1-i);
      let x=0,y=0,total=0;
      for(let j=-radius;j<=radius;j++){
        const weight=radius+1-Math.abs(j);
        x+=all[i+j][0]*weight;y+=all[i+j][1]*weight;total+=weight;
      }
      return [x/total,y/total];
    });
  }
  // Corner cutting smooths hand jitter instead of interpolating every wobble.
  for(let pass=0;pass<3;pass++){
    const next=[sampled[0]];
    for(let i=0;i<sampled.length-1;i++){
      const a=sampled[i],b=sampled[i+1];
      next.push(a.map((v,k)=>.75*v+.25*b[k]),a.map((v,k)=>.25*v+.75*b[k]));
    }
    next.push(sampled.at(-1));sampled=next;
  }
  return sampled;
}

function install(node) {
  if (node._annotationEditor) { node._annotationEditor.reload(); return; }
  const imageWidget = node.widgets?.find(w => w.name === "image");
  const dataWidget = node.widgets?.find(w => w.name === "annotations");
  if (!imageWidget || !dataWidget) return;
  // Only this editor owns its image display. Suppress the native upload thumbnail.
  const clearPreview = () => { node.imgs = null; node.imageIndex = null; node.previewMediaType = null; };
  clearPreview();
  const previousBackground = node.onDrawBackground;
  node.onDrawBackground = function (...args) { clearPreview(); return previousBackground?.apply(this, args); };
  for (const w of node.widgets) {
    w.hidden = true; w.options = { ...w.options, hidden: true };
    if (w._state) w._state.hidden = true;
    if (w.element) w.element.style.display = "none";
    w.computeSize = () => [0, -4]; w.draw = () => {};
  }
  const panel = document.createElement("div");
  panel.tabIndex = 0;
  panel.style.cssText = "box-sizing:border-box;width:100%;min-width:0;overflow:hidden;padding:8px;display:flex;flex-direction:column;gap:8px;background:#111a25;color:#e6edf2;font:12px system-ui;";
  const bar = document.createElement("div");
  bar.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;align-items:center;flex:0 0 auto;";
  const control = (tag, text) => {
    const e = document.createElement(tag);
    e.style.cssText = "box-sizing:border-box;flex:0 0 auto;white-space:nowrap;height:28px;border:1px solid #536477;border-radius:4px;background:#202b38;color:#edf4fa;font:12px system-ui;padding:3px 6px;";
    if (text) e.textContent = text;
    bar.appendChild(e); return e;
  };
  const checkbox = text => {
    const label = control("label"), input = document.createElement("input");
    input.type = "checkbox"; label.append(input, text); return input;
  };
  const upload = control("button", "上传图片");
  const color = control("button", "●"); color.title = "选择标注颜色"; color.style.cssText += "width:42px;font-size:20px;padding:0;color:#ff3333;";
  const palette = document.createElement("div");
  palette.style.cssText="position:fixed;z-index:10000;display:none;flex-direction:column;gap:5px;padding:7px;background:#171b22;border:1px solid #687585;border-radius:5px;box-shadow:0 3px 12px #000b;";
  const colors=["#ff3333","#ffd21f","#ff8c1a","#ff4f81","#9b5cff","#398cff","#ffffff","#35d07f"];
  let selectedColor="#ff3333";
  for(const value of colors){const swatch=document.createElement("button");swatch.textContent="●";swatch.title=value;swatch.style.cssText=`width:30px;height:28px;padding:0;border:0;background:transparent;color:${value};font-size:21px;cursor:pointer;`;swatch.onclick=()=>{selectedColor=value;color.style.color=value;palette.style.display="none";};palette.append(swatch);}
  color.onclick=()=>{const r=color.getBoundingClientRect();palette.style.left=`${r.left}px`;palette.style.top=`${r.bottom+4}px`;palette.style.display=palette.style.display==="flex"?"none":"flex";};
  document.body.appendChild(palette);
  const fill = checkbox("填充"); fill.checked = true;
  const arrow = checkbox("末端箭头");
  const lineStyle = control("select"); lineStyle.title = "线条样式";
  lineStyle.add(new Option("实线", "solid"));
  lineStyle.add(new Option("虚线", "dashed"));
  const tool = control("select");
  const toolEntries=Object.entries({rect:"矩形",square:"正方形",curve:"曲线",line:"直线",polyline:"多点线",label:"标签"});
  for (const [v,t] of toolEntries) tool.add(new Option(t,v));
  tool.style.display="none";
  const toolButtons=document.createElement("span");toolButtons.style.cssText="display:flex;gap:4px;flex:0 0 auto;";
  const refreshTools=()=>toolButtons.querySelectorAll("button").forEach(b=>{const on=b.dataset.tool===tool.value;b.style.background=on?"#19708a":"#202b38";b.style.color=on?"#e9ffff":"#aab6c2";b.style.boxShadow=on?"inset 0 2px 5px #0008":"none";});
  for(const [v,t] of toolEntries){const b=document.createElement("button");b.textContent=t;b.dataset.tool=v;b.style.cssText="box-sizing:border-box;flex:0 0 auto;white-space:nowrap;height:28px;border:1px solid #536477;border-radius:4px;background:#202b38;color:#aab6c2;font:12px system-ui;padding:3px 6px;cursor:pointer;";b.onclick=()=>{tool.value=v;commit();refreshTools();};toolButtons.append(b);}
  bar.append(toolButtons);refreshTools();
  const widthLabel = control("label");
  widthLabel.style.cssText += "display:inline-flex;align-items:center;gap:6px;background:transparent;border:0;padding:3px;";
  const strokeIcon=document.createElementNS("http://www.w3.org/2000/svg","svg");
  strokeIcon.setAttribute("viewBox","0 0 24 24");strokeIcon.setAttribute("width","20");strokeIcon.setAttribute("height","20");strokeIcon.setAttribute("aria-hidden","true");
  const strokePath=document.createElementNS("http://www.w3.org/2000/svg","path");
  strokePath.setAttribute("d","M3 10 C14 -2 17 3 8 12 S4 22 14 12 S22 10 16 19");
  strokePath.setAttribute("fill","none");strokePath.setAttribute("stroke","#e1e5ec");strokePath.setAttribute("stroke-width","1.6");strokePath.setAttribute("stroke-linecap","round");
  strokeIcon.append(strokePath);widthLabel.append(strokeIcon);
  const strokeWidth = document.createElement("input"); strokeWidth.type = "range";
  strokeWidth.min = "1"; strokeWidth.max = "200"; strokeWidth.step="1";
  strokeWidth.value = "4"; strokeWidth.style.cssText = "width:90px;height:18px;margin:0;accent-color:#d8edf7;cursor:pointer;";
  strokeWidth.setAttribute("aria-label","线条粗细");
  strokeWidth.oninput=()=>{widthLabel.title=`线条粗细：${strokeWidth.value} 像素`;strokeWidth.setAttribute("aria-valuetext",`${strokeWidth.value} 像素`);};
  strokeWidth.oninput();
  widthLabel.appendChild(strokeWidth);
  const label = control("input"); label.value = "A"; label.title = "标签文字"; label.style.width = "60px";
  const labelGroup=document.createElement("span");
  labelGroup.style.cssText="display:inline-flex;align-items:center;gap:3px;flex:0 0 auto;";
  const labelTool=toolButtons.querySelector('[data-tool="label"]');
  toolButtons.append(labelGroup);
  labelGroup.append(labelTool,label);
  label.placeholder="输入标签";label.setAttribute("aria-label","标签文字，可自由输入");
  const labelChoices=document.createElement("select");
  labelChoices.title="选择 A–Z";labelChoices.setAttribute("aria-label","选择标签 A–Z");
  labelChoices.style.cssText="height:28px;width:44px;flex:0 0 auto;border:1px solid #536477;border-radius:4px;background:#202b38;color:#edf4fa;font:12px system-ui;";
  labelChoices.add(new Option("—",""));
  for(let code=65;code<=90;code++){const letter=String.fromCharCode(code);labelChoices.add(new Option(letter,letter));}
  labelChoices.value="A";
  labelChoices.onchange=()=>{if(labelChoices.value)label.value=labelChoices.value;};
  label.oninput=()=>{labelChoices.value=/^[A-Z]$/.test(label.value)?label.value:"";};
  labelGroup.append(labelChoices);
  const fontLabel=document.createElement("label");
  fontLabel.textContent="字号 ";fontLabel.style.whiteSpace="nowrap";
  const fontSize=document.createElement("input");
  fontSize.type="number";fontSize.min="1";fontSize.max="512";fontSize.step="1";
  fontSize.value=String(clamp(Math.round(Number(node.properties?.annotationFontSize)||22),1,512));
  fontSize.title="标签字号（原图像素）";fontSize.setAttribute("aria-label","标签字号");
  fontSize.style.cssText="box-sizing:border-box;width:58px;height:28px;border:1px solid #536477;border-radius:4px;background:#202b38;color:#edf4fa;font:12px system-ui;padding:3px;";
  fontSize.onchange=()=>{fontSize.value=String(clamp(Math.round(Number(fontSize.value)||22),1,512));node.properties??={};node.properties.annotationFontSize=Number(fontSize.value);};
  fontLabel.append(fontSize);labelGroup.append(fontLabel);
  const backgroundLabel=document.createElement("label"),backgroundToggle=document.createElement("input");
  backgroundToggle.type="checkbox";backgroundLabel.append(backgroundToggle,"背景");
  const labelThemes=[
    ["黑底白字","#ffffff","#111111"],["白底黑字","#111111","#ffffff"],
    ["红底白字","#ffffff","#c62828"],["蓝底白字","#ffffff","#1565c0"],
    ["绿底白字","#ffffff","#256b39"],["紫底白字","#ffffff","#6a1b9a"],
    ["黄底黑字","#111111","#ffdf32"],["橙底黑字","#111111","#ff9c32"],
    ["粉底黑字","#111111","#ffafce"],["青底黑字","#111111","#62e3e3"]
  ];
  const backgroundTheme=document.createElement("select");
  backgroundTheme.style.cssText="height:28px;border:1px solid #536477;border-radius:4px;font:12px system-ui;";
  labelThemes.forEach(([name,foreground,background],i)=>{
    const option=new Option(name,String(i));
    option.style.color=foreground;
    option.style.backgroundColor=background;
    backgroundTheme.add(option);
  });
  backgroundToggle.checked=node.properties?.annotationLabelBackground===true;
  backgroundTheme.value=String(clamp(Number(node.properties?.annotationLabelTheme)||0,0,9));
  const updateBackground=()=>{
    const theme=labelThemes[Number(backgroundTheme.value)];
    backgroundTheme.disabled=!backgroundToggle.checked;
    backgroundTheme.style.color=theme[1];backgroundTheme.style.background=theme[2];
    node.properties??={};node.properties.annotationLabelBackground=backgroundToggle.checked;
    node.properties.annotationLabelTheme=Number(backgroundTheme.value);
  };
  backgroundToggle.onchange=backgroundTheme.onchange=updateBackground;
  labelGroup.append(backgroundLabel,backgroundTheme);updateBackground();
  const undo = control("button", "撤销");
  const clear = control("button", "清空");
  for(const [button,title,path] of [
    [undo,"撤销","M9 5 4 10l5 5 M4 10h10a6 6 0 0 1 0 12"],
    [clear,"清空","M3 6h18 M9 6V3h6v3 M5 6l1 15h12l1-15 M10 10v7 M14 10v7"]
  ]){
    button.textContent="";button.title=title;button.setAttribute("aria-label",title);
    button.style.cssText+="width:30px;padding:4px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;";
    const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
    svg.setAttribute("viewBox","0 0 24 24");svg.setAttribute("width","19");svg.setAttribute("height","19");svg.setAttribute("aria-hidden","true");
    const shape=document.createElementNS("http://www.w3.org/2000/svg","path");
    shape.setAttribute("d",path);shape.setAttribute("fill","none");shape.setAttribute("stroke","currentColor");shape.setAttribute("stroke-width","1.8");shape.setAttribute("stroke-linecap","round");shape.setAttribute("stroke-linejoin","round");
    svg.append(shape);button.append(svg);
  }
  const fit = control("button", "适合画布");
  const picker = document.createElement("input"); picker.type = "file"; picker.accept = "image/*"; picker.hidden = true;
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "display:block;width:100%;min-width:0;height:420px;flex:0 0 420px;background:#050a10;cursor:crosshair;touch-action:none;";
  const status = document.createElement("div"); status.style.cssText = "flex:0 0 auto;line-height:18px;overflow-wrap:anywhere;color:#aebdcd;";
  status.textContent = "左键绘制 · 多点线双击左键结束 · 滚轮缩放 · 中键平移 · Esc 取消";
  const viewport=document.createElement("div");
  viewport.style.cssText="position:relative;min-width:0;height:420px;flex:0 0 420px;overflow:hidden;";
  const navigator=document.createElement("div");
  navigator.style.cssText="position:absolute;right:8px;bottom:8px;padding:4px;background:#111a25e8;border:1px solid #63788d;border-radius:5px;";
  const toggle=document.createElement("button");
  toggle.style.cssText="display:block;margin-left:auto;background:#202b38;color:#edf4fa;border:0;border-radius:3px;padding:4px 8px;cursor:pointer;font:12px system-ui;";
  const mini=document.createElement("canvas");mini.width=180;mini.height=110;
  mini.style.cssText="display:block;width:180px;height:110px;margin-top:4px;cursor:grab;touch-action:none;";
  let folded=!!node.properties?.annotationNavigatorFolded;
  const foldIcon=document.createElementNS("http://www.w3.org/2000/svg","svg");
  foldIcon.setAttribute("viewBox","0 0 24 24");foldIcon.setAttribute("width","18");foldIcon.setAttribute("height","18");foldIcon.setAttribute("aria-hidden","true");
  const foldPath=document.createElementNS("http://www.w3.org/2000/svg","path");
  foldPath.setAttribute("fill","none");foldPath.setAttribute("stroke","currentColor");foldPath.setAttribute("stroke-width","1.8");foldPath.setAttribute("stroke-linecap","round");foldPath.setAttribute("stroke-linejoin","round");
  foldIcon.append(foldPath);toggle.append(foldIcon);
  toggle.style.cssText+="width:28px;height:28px;padding:5px;";
  const fold=()=>{
    mini.style.display=folded?"none":"block";
    const title=folded?"展开漫游图":"收起漫游图";
    toggle.title=title;toggle.setAttribute("aria-label",title);toggle.setAttribute("aria-expanded",String(!folded));
    foldPath.setAttribute("d",folded?"M9 3H3v6 M3 3l7 7 M15 21h6v-6 M21 21l-7-7":"M3 9h6V3 M9 9 3 3 M21 15h-6v6 M15 15l6 6");
  };
  toggle.onclick=()=>{folded=!folded;node.properties??={};node.properties.annotationNavigatorFolded=folded;fold();draw();};
  fold();navigator.append(toggle,mini);viewport.append(canvas,navigator);
  panel.append(bar, viewport, status, picker);
  for (const event of ["pointerdown","pointermove","pointerup","wheel","keydown"]) panel.addEventListener(event,e=>e.stopPropagation());
  let image = null, items = [], active = null, pointer = null, hover = null, pan = null;
  let zoom = 1, offsetX = 0, offsetY = 0, disposed = false, loadId = 0, height = 520;
  const widget = node.addDOMWidget("图片标注画布","IMAGE_ANNOTATION_BOARD",panel,{
    serialize:false, margin:10, getMinHeight:()=>height, getMaxHeight:()=>height, getHeight:()=>height,
  });
  widget.serialize = false;
  const geometry = () => {
    const w=canvas.clientWidth, h=canvas.clientHeight;
    const scale=image ? Math.min(w/image.naturalWidth,h/image.naturalHeight)*zoom : 1;
    return {w,h,scale,x:(w-(image?.naturalWidth||0)*scale)/2+offsetX,y:(h-(image?.naturalHeight||0)*scale)/2+offsetY};
  };
  const localPoint = e => {
    const r=canvas.getBoundingClientRect();
    return [(e.clientX-r.left)/r.width*canvas.clientWidth,(e.clientY-r.top)/r.height*canvas.clientHeight];
  };
  const point = (e, bounded=true) => {
    const [x,y]=localPoint(e), g=geometry();
    const p=[(x-g.x)/(image.naturalWidth*g.scale),(y-g.y)/(image.naturalHeight*g.scale)];
    return bounded?p.map(v=>clamp(v,0,1)):p;
  };
  const draw = () => {
    const g=geometry();if(!g.w||!g.h)return;
    const dpr=window.devicePixelRatio||1;
    canvas.width=Math.round(g.w*dpr);canvas.height=Math.round(g.h*dpr);
    const c=canvas.getContext("2d");c.scale(dpr,dpr);
    if(!image){drawNavigator();return;}
    c.save();c.translate(g.x,g.y);c.scale(g.scale,g.scale);
    c.drawImage(image,0,0);c.beginPath();c.rect(0,0,image.naturalWidth,image.naturalHeight);c.clip();
    for(const a of [...items,...(active?[active]:[])]){
      let points=a.points;
      if(a===active&&a.kind==="polyline"&&hover)points=[...points,hover];
      const pts=points.map(([x,y])=>[x*image.naturalWidth,y*image.naturalHeight]);if(!pts.length)continue;
      c.save();c.strokeStyle=a.color;c.fillStyle=a.color;c.lineWidth=a.width;c.lineCap="round";c.lineJoin="round";
      if(a===active)c.setLineDash([6/g.scale,4/g.scale]);
      else if(a.line_style==="dashed")c.setLineDash([a.width*4,a.width*3]);
      if(a.kind==="label"){
        const size=a.font_size||22;
        c.font=`${size}px sans-serif`;c.textBaseline="top";
        if(a.background_color){
          const padding=Math.max(3,Math.round(size*.2)),[x,y]=pts[0];
          c.fillStyle=a.background_color;
          c.fillRect(x-padding,y-padding,c.measureText(a.text).width+padding*2,size+padding*2);
          c.fillStyle=a.color;
        }
        c.fillText(a.text,...pts[0]);
      }else if(["rect","square"].includes(a.kind)&&pts.length>1){
        const [x,y]=pts[0],[x2,y2]=pts.at(-1);
        if(a.fill){c.save();if(a===active)c.globalAlpha=.3;c.fillRect(x,y,x2-x,y2-y);c.restore();}
        if(!a.fill||a===active)c.strokeRect(x,y,x2-x,y2-y);
      }else if(pts.length>1){
        c.beginPath();c.moveTo(...pts[0]);for(const p of pts.slice(1))c.lineTo(...p);c.stroke();
        if(a.arrow){
          const end=pts.at(-1),size=Math.max(16,a.width*5);
          const prev=pts.slice(0,-1).reverse().find(p=>Math.hypot(end[0]-p[0],end[1]-p[1])>=size)||pts[0];
          if(Math.hypot(end[0]-prev[0],end[1]-prev[1])>.01){const angle=Math.atan2(end[1]-prev[1],end[0]-prev[0]);
            c.setLineDash([]);c.beginPath();c.moveTo(...end);
            for(const sign of [-1,1])c.lineTo(end[0]-size*Math.cos(angle+sign*.45),end[1]-size*Math.sin(angle+sign*.45));
            c.closePath();c.fill();}
        }
      }
      c.restore();
    }
    c.restore();
    drawNavigator();
  };
  const miniGeometry=()=>{
    const scale=image?Math.min(mini.width/image.naturalWidth,mini.height/image.naturalHeight):1;
    return {scale,x:(mini.width-(image?.naturalWidth||0)*scale)/2,y:(mini.height-(image?.naturalHeight||0)*scale)/2};
  };
  const drawNavigator=()=>{
    if(folded)return;
    const c=mini.getContext("2d");c.clearRect(0,0,mini.width,mini.height);
    c.fillStyle="#050a10";c.fillRect(0,0,mini.width,mini.height);if(!image)return;
    const m=miniGeometry(),g=geometry();
    c.drawImage(image,m.x,m.y,image.naturalWidth*m.scale,image.naturalHeight*m.scale);
    const left=clamp(-g.x/g.scale,0,image.naturalWidth),top=clamp(-g.y/g.scale,0,image.naturalHeight);
    const right=clamp((g.w-g.x)/g.scale,0,image.naturalWidth),bottom=clamp((g.h-g.y)/g.scale,0,image.naturalHeight);
    c.fillStyle="#44ccff33";c.strokeStyle="#ffffff";c.lineWidth=1.5;
    c.fillRect(m.x+left*m.scale,m.y+top*m.scale,(right-left)*m.scale,(bottom-top)*m.scale);
    c.strokeRect(m.x+left*m.scale,m.y+top*m.scale,(right-left)*m.scale,(bottom-top)*m.scale);
  };
  let roaming=null;
  const roam=e=>{
    if(!image)return;const r=mini.getBoundingClientRect(),m=miniGeometry(),g=geometry();
    const x=clamp(((e.clientX-r.left)/r.width*mini.width-m.x)/m.scale,0,image.naturalWidth);
    const y=clamp(((e.clientY-r.top)/r.height*mini.height-m.y)/m.scale,0,image.naturalHeight);
    offsetX=(image.naturalWidth/2-x)*g.scale;offsetY=(image.naturalHeight/2-y)*g.scale;draw();
  };
  mini.onpointerdown=e=>{if(e.button!==0||!image)return;e.preventDefault();roaming=e.pointerId;mini.setPointerCapture(roaming);mini.style.cursor="grabbing";roam(e);};
  mini.onpointermove=e=>{if(roaming===e.pointerId)roam(e);};
  mini.onpointerup=mini.onpointercancel=e=>{if(roaming!==e.pointerId)return;roaming=null;if(mini.hasPointerCapture(e.pointerId))mini.releasePointerCapture(e.pointerId);mini.style.cursor="grab";};
  const sync = () => {dataWidget.value=JSON.stringify(items);dataWidget.callback?.(dataWidget.value);clearPreview();node.graph?.setDirtyCanvas?.(true,true);draw();};
  const commit = () => {
    if(active&&(active.kind==="label"||active.points.length>1)){
      if(active.kind==="curve"){active.points=smoothPoints(active.points,image.naturalWidth,image.naturalHeight);active.smoothed=true;}
      items.push(active);
    }
    active=null;hover=null;sync();
  };
  const endPoint = p => {
    if(active.kind!=="square")return p;
    const [x,y]=active.points[0],w=image.naturalWidth,h=image.naturalHeight,sx=p[0]<x?-1:1,sy=p[1]<y?-1:1;
    const d=Math.min(Math.max(Math.abs(p[0]-x)*w,Math.abs(p[1]-y)*h),(sx>0?1-x:x)*w,(sy>0?1-y:y)*h);
    return [x+sx*d/w,y+sy*d/h];
  };
  canvas.onpointerdown = e => {
    if(!image)return;panel.focus({preventScroll:true});
    if(e.button===1){e.preventDefault();pan={id:e.pointerId,p:localPoint(e),x:offsetX,y:offsetY};canvas.setPointerCapture(e.pointerId);canvas.style.cursor="grabbing";return;}
    if(e.button!==0)return;e.preventDefault();
    const raw=point(e,false);if(raw.some(v=>v<0||v>1))return;const p=point(e);
    if(tool.value==="polyline"&&active){
      // The first click already added the endpoint; skip the second down.
      if(e.detail<2)active.points.push(p);
      hover=null;draw();return;
    }
    active={kind:tool.value,color:selectedColor,fill:fill.checked,arrow:arrow.checked&&lineKinds.has(tool.value),line_style:lineKinds.has(tool.value)?lineStyle.value:"solid",width:clamp(Number(strokeWidth.value)||4,1,200),font_size:clamp(Math.round(Number(fontSize.value)||22),1,512),text:label.value||"A",points:[p]};
    if(active.kind==="label"){
      if(backgroundToggle.checked){const theme=labelThemes[Number(backgroundTheme.value)];active.color=theme[1];active.background_color=theme[2];}
      commit();return;
    }
    if(active.kind!=="polyline"){pointer=e.pointerId;canvas.setPointerCapture(pointer);}
    draw();
  };
  canvas.onpointermove = e => {
    if(pan&&pan.id===e.pointerId){const p=localPoint(e);offsetX=pan.x+p[0]-pan.p[0];offsetY=pan.y+p[1]-pan.p[1];draw();return;}
    if(!active)return;
    if(active.kind==="polyline"){hover=point(e);draw();return;}
    if(pointer!==e.pointerId)return;
    const p=endPoint(point(e));
    if(active.kind==="curve"){
      const last=active.points.at(-1);if(Math.hypot((p[0]-last[0])*image.naturalWidth,(p[1]-last[1])*image.naturalHeight)>2)active.points.push(p);
    }else active.points=[active.points[0],p];
    draw();
  };
  canvas.onpointerup = e => {
    if(pan?.id===e.pointerId){pan=null;canvas.releasePointerCapture(e.pointerId);canvas.style.cursor="crosshair";return;}
    if(pointer!==e.pointerId||!active)return;
    const p=endPoint(point(e));if(active.kind==="curve")active.points.push(p);else active.points=[active.points[0],p];
    pointer=null;canvas.releasePointerCapture(e.pointerId);commit();
  };
  canvas.onpointercancel=()=>{pointer=null;pan=null;active=null;hover=null;canvas.style.cursor="crosshair";draw();};
  canvas.ondblclick=e=>{
    e.preventDefault();e.stopPropagation();
    if(e.button===0&&active?.kind==="polyline")commit();
  };
  canvas.onauxclick=e=>{if(e.button===1)e.preventDefault();};
  canvas.addEventListener("wheel",e=>{
    e.preventDefault();if(!image||pointer!==null||pan)return;
    const [mx,my]=localPoint(e),g=geometry(),nx=(mx-g.x)/g.scale,ny=(my-g.y)/g.scale;
    zoom=clamp(zoom*Math.exp(-e.deltaY*.0015),.2,12);
    const next=geometry();offsetX=mx-nx*next.scale-(next.w-image.naturalWidth*next.scale)/2;offsetY=my-ny*next.scale-(next.h-image.naturalHeight*next.scale)/2;draw();
  },{passive:false});
  panel.onkeydown=e=>{if(e.key==="Escape"){active=null;hover=null;pointer=null;draw();}else if(e.key==="Enter"&&e.target===panel)commit();};
  tool.onchange=()=>{commit();refreshTools();};
  undo.onclick=()=>{if(active)active=null;else items.pop();hover=null;sync();};
  clear.onclick=()=>{items=[];active=null;hover=null;sync();};
  fit.onclick=()=>{zoom=1;offsetX=0;offsetY=0;draw();};
  const reload = () => {
    const id=++loadId;
    try{const value=JSON.parse(dataWidget.value||"[]");items=Array.isArray(value)?value:[];}catch{items=[];}
    active=null;image=null;clearPreview();draw();if(!imageWidget.value)return;
    const value=String(imageWidget.value).replaceAll("\\","/"),i=value.lastIndexOf("/");
    const next=new Image();
    next.onload=()=>{if(!disposed&&id===loadId){image=next;zoom=1;offsetX=0;offsetY=0;draw();}};
    next.onerror=()=>{if(id===loadId)status.textContent="图片加载失败，请重新上传。";};
    next.src=api.apiURL(`/view?${new URLSearchParams({filename:value.slice(i+1),subfolder:i<0?"":value.slice(0,i),type:"input",t:String(Date.now())})}`);
  };
  // Replace the native upload callback, which otherwise adds another thumbnail.
  imageWidget.callback=reload;
  upload.onclick=()=>picker.click();
  const uploadOverlay=document.createElement("div");
  uploadOverlay.style.cssText="position:absolute;inset:0;z-index:30;display:none;align-items:center;justify-content:center;background:#050a10aa;";
  const progressBox=document.createElement("div");
  progressBox.style.cssText="width:65%;max-width:360px;padding:20px;border-radius:8px;background:#172433;color:#edf4fa;text-align:center;";
  const progressText=document.createElement("div"),progressBar=document.createElement("progress");
  progressText.style.cssText="margin-bottom:12px;overflow-wrap:anywhere;";
  progressBar.max=100;progressBar.style.cssText="width:100%;height:16px;accent-color:#45c6ee;";
  progressBox.append(progressText,progressBar);uploadOverlay.append(progressBox);viewport.append(uploadOverlay);
  let uploadRequest=null;
  const uploadFile=async(file)=>{
    if(!file||upload.disabled||disposed)return;
    if(!file.type.startsWith("image/")&&!/\.(png|jpe?g|webp|gif|bmp|tiff?|avif)$/i.test(file.name)){status.textContent="请拖入图片文件。";return;}
    upload.disabled=true;progressBar.value=0;progressText.textContent="正在上传图片：0%";
    uploadOverlay.style.display="flex";status.textContent=`正在上传：${file.name}`;
    try{
      const form=new FormData();form.append("image",file,file.name);form.append("type","input");
      const saved=await new Promise((resolve,reject)=>{
        const request=new XMLHttpRequest();uploadRequest=request;
        request.open("POST",api.apiURL("/upload/image"));request.responseType="json";
        request.upload.onprogress=e=>{
          if(e.lengthComputable){const percent=Math.round(e.loaded/e.total*100);progressBar.value=percent;progressText.textContent=percent===100?"上传完成，正在处理…":`正在上传图片：${percent}%`;}
          else{progressBar.removeAttribute("value");progressText.textContent="正在上传图片…";}
        };
        request.onload=()=>request.status>=200&&request.status<300&&request.response?.name?resolve(request.response):reject(new Error(`上传失败 (${request.status})`));
        request.onerror=()=>reject(new Error("上传失败，请检查连接后重试。"));
        request.onabort=()=>reject(new Error("上传已取消。"));request.send(form);
      });
      if(disposed)return;
      const value=saved.subfolder?`${saved.subfolder}/${saved.name}`:saved.name;
      if(Array.isArray(imageWidget.options?.values)&&!imageWidget.options.values.includes(value))imageWidget.options.values.push(value);
      imageWidget.value=value;items=[];sync();reload();status.textContent=`已载入：${saved.name} · 滚轮缩放，中键平移`;
    }catch(error){if(!disposed)status.textContent=error.message;}finally{uploadRequest=null;uploadOverlay.style.display="none";upload.disabled=false;picker.value="";}
  };
  picker.onchange=()=>uploadFile(picker.files?.[0]);
  for(const type of ["dragenter","dragover","drop"]){
    panel.addEventListener(type,e=>{
      if(!Array.from(e.dataTransfer?.types||[]).includes("Files"))return;
      e.preventDefault();e.stopPropagation();
      if(type==="drop")uploadFile(e.dataTransfer.files?.[0]);
      else e.dataTransfer.dropEffect=upload.disabled?"none":"copy";
    });
  }
  let pending=false;
  const layout=()=>{
    if(pending||disposed)return;pending=true;
    requestAnimationFrame(()=>{pending=false;if(disposed||!panel.isConnected)return;
      height=16+16+bar.offsetHeight+420+status.offsetHeight+20;
      clearPreview();const width=Math.max(620,node.size[0]),h=node.computeSize()[1];
      if(node.size[0]!==width||node.size[1]!==h)node.setSize([width,h]);draw();
    });
  };
  const observer=new ResizeObserver(layout);observer.observe(bar);observer.observe(canvas);observer.observe(status);
  const previousRemoved=node.onRemoved;
  node.onRemoved=function(...args){disposed=true;uploadRequest?.abort();palette.remove();observer.disconnect();return previousRemoved?.apply(this,args);};
  node._annotationEditor={reload};node.min_width=620;node.setSize([Math.max(620,node.size[0]),600]);reload();layout();
}

app.registerExtension({name:"VideoAudioTools.ImageAnnotationBoard",async beforeRegisterNodeDef(Type,data){
  if(data.name!=="ImageAnnotationBoard")return;
  for(const hook of ["onNodeCreated","onConfigure"]){
    const previous=Type.prototype[hook];
    Type.prototype[hook]=function(...args){const result=previous?.apply(this,args);requestAnimationFrame(()=>install(this));return result;};
  }
}});
