import {env} from 'cloudflare:workers';

export async function POST(request:Request){
  try{
    const api=env.biteship as {webhook:(request:Request)=>Promise<unknown>}|undefined;
    if(!api)return new Response(null,{status:404});
    await api.webhook(request);
    return new Response(null,{status:204});
  }catch(e){
    const status=e instanceof Error&&'status' in e?Number(e.status):503;
    return new Response(null,{status:[400,403,409,413,502].includes(status)?status:503});
  }
}
