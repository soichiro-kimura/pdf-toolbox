const CACHE="pdf-toolbox-v7";
const CDN="https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js";
const ASSETS=["./","./index.html","./restore.html","./style.css","./booklet.js","./manifest.webmanifest","./icon.svg"];
self.addEventListener("install",event=>{
  event.waitUntil((async()=>{
    const cache=await caches.open(CACHE);
    await cache.addAll([...ASSETS.map(path=>new Request(new URL(path,self.registration.scope),{cache:"reload"})),new Request(CDN,{mode:"cors",credentials:"omit"})]);
    await self.skipWaiting();
  })());
});
self.addEventListener("activate",event=>{
  event.waitUntil((async()=>{
    for(const key of await caches.keys())if(key.startsWith("pdf-toolbox-")&&key!==CACHE)await caches.delete(key);
    await self.clients.claim();
  })());
});
self.addEventListener("fetch",event=>{
  const req=event.request;
  if(req.method!=="GET")return;
  const url=new URL(req.url);
  if(url.href!==CDN&&(url.origin!==self.location.origin||!url.href.startsWith(self.registration.scope)))return;
  event.respondWith((async()=>{
    const cache=await caches.open(CACHE);
    if(req.mode==="navigate"){
      const scope=new URL(self.registration.scope);
      const pages=new Map([[scope.pathname,"./index.html"],[new URL("./index.html",scope).pathname,"./index.html"],[new URL("./restore.html",scope).pathname,"./restore.html"]]);
      const path=pages.get(url.pathname);
      if(!path)return fetch(req);
      const cached=await cache.match(new URL(path,scope).href);
      return cached||fetch(req);
    }
    const cached=await cache.match(req);
    return cached||fetch(req);
  })());
});
