const strokes={
  search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0ZM16 16l5 5',
  chevron:'m6 9 6 6 6-6',
  planar:'M3 9h6v6H3zM16 3h5v5h-5zm0 13h5v5h-5zM9 12h3m4-6h-2a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2',
  turn:'M7 4 3 8l4 4M3 8h11a6 6 0 0 1 0 12h-3',
  scope:'M12 2v4m0 12v4M2 12h4m12 0h4M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0Zm-6 0a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  pause:'M8 5v14m8-14v14',
  file:'M5 3h9l5 5v13H5zM14 3v6h5M9 13h6m-6 4h5',
  branch:'M4 5h3a5 5 0 0 1 5 5v4a5 5 0 0 0 5 5h3M4 19h3a5 5 0 0 0 5-5m0-4a5 5 0 0 1 5-5h3',
  flow:'M5 8v8m3-11h4a4 4 0 0 1 4 4v6m0-3 3 3 3-3M2 2h6v6H2zM2 16h6v6H2zM13 16h6v6h-6z',
  list:'M9 6h12M9 12h12M9 18h12M3 5h1v1H3zM3 11h1v1H3zM3 17h1v1H3z',
  check:'m5 12 4 4L19 6',
  review:'M20 13v7H4V4h10M8 11l4 4 9-10',
  cube:'m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10',
  library:'M3 4h4v16H3zm7 0h3v16h-3zm6 1 3-1 3 15-3 1z',
  plus:'M5 12h14M12 5v14',minus:'M5 12h14',
  fit:'M3 9V3h6m6 0h6v6m0 6v6h-6M9 21H3v-6',
  arrow:'M4 12h16m-6-6 6 6-6 6',back:'M20 12H4m6-6-6 6 6 6',
  settings:'M3 6h6m4 0h8M9 4h4v4H9zm-6 14h11m4 0h3m-7-2h4v4h-4zM3 12h2m4 0h12M5 10h4v4H5z',
  command:'M4 6l6 6-6 6m9 0h7',
  route:'M3 20h4V9a4 4 0 0 1 4-4h8m-4-3 4 3-4 3M7 14h11l-3 3m0-6 3 3',
  flag:'M5 22V3c5-4 9 4 15 0v11c-6 4-10-4-15 0',
  folder:'M3 5h7l2 2h9v13H3z',play:'m7 4 13 8-13 8z',
  external:'M13 3h8v8M21 3 10 14M9 4H4v16h16v-5',
  pin:'M19 9c0 5-7 12-7 12S5 14 5 9a7 7 0 1 1 14 0ZM9.5 9a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0',
  grid:'M3 3h7v7H3zm11 0h7v7h-7zM3 14h7v7H3zm11 0h7v7h-7z',
  warn:'M12 4 2 20h20zM12 10v4m0 3h.01',
  clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Zm-9-5v5l4 2',
  close:'m6 6 12 12M6 18 18 6',eye:'M2 12q10-15 20 0-10 15-20 0Zm7 0a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
  merge:'M5 19v-5c0-3 7-3 7-8m7 13v-5c0-3-7-3-7-8m-4 0 4-4 4 4M3 19h4v3H3zm14 0h4v3h-4z',
  spark:'M10 4q0 8 8 8-8 0-8 8 0-8-8-8 8 0 8-8Zm8-3v7m-3-3h6M20 16v5m-2.5-2.5h5'
};
export function icon(name,size=18) {
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  for(const [key,val] of Object.entries({width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':1.7,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':true}))
    svg.setAttribute(key,val);
  const path=document.createElementNS(svg.namespaceURI,'path');
  path.setAttribute('d',strokes[name]);
  svg.append(path);
  return svg;
}

// Compact, low-resolution portraits identify a worker even when the job changes.
export function portrait(role){
  const canvas=document.createElement('canvas');
  canvas.width=20;canvas.height=20;
  canvas.className='portrait';
  canvas.setAttribute('aria-hidden','true');
  const ctx=canvas.getContext('2d');
  const palettes={
    plan:['#fe814a','#fc541d'],work:['#68cbbb','#168f81'],work2:['#8caefa','#4a72d7'],
    merge:['#b69cea','#7f57bf'],qa:['#f6c349','#d78723'],human:['#fc9675','#df5b39']
  };
  const [top,shade]=palettes[role]??palettes.work;
  const ink='#252932';
  function rect(x,y,w,h,c){ctx.fillStyle=c;ctx.fillRect(x,y,w,h)}
  rect(5,17,10,3,shade);rect(7,16,6,3,ink);
  rect(3,5,14,11,shade);rect(4,4,12,12,top);
  rect(5,3,10,2,top);rect(5,15,10,2,shade);
  rect(1,8,2,5,shade);rect(17,8,2,5,shade);
  rect(4,8,12,6,ink);rect(5,7,10,8,ink);
  rect(6,4,6,1,'#ffffff88');
  if(role==='plan'||role==='merge'){rect(9,1,2,3,shade);rect(8,0,4,2,top)}
  if(role==='qa'){rect(2,3,3,4,shade);rect(15,3,3,4,shade)}
  if(role==='work2'){rect(4,1,2,3,shade);rect(13,1,2,3,shade)}
  if(role==='human'){rect(3,3,12,4,ink);rect(3,6,4,2,ink);rect(5,8,10,7,top)}
  for(const x of [7,12]){
    rect(x,9,2,role==='merge'?2:3,role==='human'?ink:'#fff');
  }
  if(role==='qa')rect(5,12,10,1,shade);
  return canvas;
}
