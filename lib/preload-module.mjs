// Share only immutable JavaScript module loads. Business requests stay fresh.
export function preloadModule(load){
 let pending;
 return ()=>pending??=(Promise.resolve().then(load).catch(error=>{pending=undefined;throw error;}));
}
