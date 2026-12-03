import {readFile,writeFile} from 'node:fs/promises';
const root=new URL('./',import.meta.url);
const [html,css,...js]=await Promise.all(['index.html','styles.css','model.mjs','demo-data.mjs','app.mjs'].map(f=>readFile(new URL(f,root),'utf8')));
const script=js.map(s=>s.replace(/^import .*?;\s*$/gm,'').replace(/\bexport (?=(const|function)\b)/g,'')).join('\n');
const bundle=html.replace('<link rel="stylesheet" href="styles.css">',()=>`<style>${css}</style>`).replace('<script type="module" src="app.mjs"></script>',()=>`<script type="module">${script.replaceAll('</script','<\\/script')}</script>`);
if(bundle.includes('src="app.mjs"')||bundle.includes('href="styles.css"'))throw new Error('Standalone assets were not inlined');
await writeFile(new URL('preview.html',root),bundle);
console.log('Built standalone preview.html; all data is synthetic.');
