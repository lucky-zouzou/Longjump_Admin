export const encodeWorkspace=s=>s?encodeURIComponent(JSON.stringify({site:s.site,channel:s.channel})):'';
let pageWorkspace=null;
export function setPageWorkspace(scope){pageWorkspace=scope;}
export function workspaceResourceUrl(url){
 if(typeof window==='undefined'||!pageWorkspace||!url)return url;
 const result=new URL(url,window.location.origin);
 if(result.origin!==window.location.origin||!result.pathname.startsWith('/api/'))return url;
 result.searchParams.set('_workspace',encodeWorkspace(pageWorkspace));
 return result.pathname+result.search;
}
// Capture the workspace for this page, never read a shared cookie at send time.
export function workspaceFetch(original,origin,selection){
 const encoded=encodeWorkspace(selection);
 return (input,init)=>{
  const url=new URL(input instanceof Request?input.url:String(input),origin);
  if(url.origin!==origin||!url.pathname.startsWith('/api/'))return original(input,init);
  const headers=new Headers(init?.headers??(input instanceof Request?input.headers:undefined));
  headers.delete('x-loongjump-workspace');if(encoded)headers.set('x-loongjump-workspace',encoded);
  return original(input,{...init,headers});
 };
}
