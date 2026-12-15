import test from 'node:test';
import assert from 'node:assert/strict';
import {strFromU8, unzipSync} from 'fflate';
import * as XLSX from 'xlsx';
import {quoteWorkbook} from '../lib/wholesale-quote-workbook.mjs';

const date = '2026-12-15';
const product = {sku:'1175-001',name:'双肩背包 & Tas <M>',standardPrice:149900,validUntil:'2027-01-13',
    minimumPrice:143900,cost:'internal-only',imageUrl:'/api/product-information/files?id=private'};
const photo = n => Uint8Array.of(255,216,255,n,255,217);

test('客户报价单嵌入所选主图，缺图行和跨页行不挤占或错配后续图片', () => {
    const rows = Array.from({length:111},(_,i)=>({...product,sku:'SKU-'+i,photo:null}));
    rows[0].photo=photo(1);
    rows[40].photo=photo(2);
    rows[110].photo=photo(3);
    const bytes = quoteWorkbook(rows,{language:'zh',date});
    const book = XLSX.read(bytes,{type:'array',cellStyles:true});
    assert.deepEqual(book.SheetNames,['客户报价单']);
    const s = book.Sheets['客户报价单'];
    assert.equal(s['!ref'],'A1:E113');
    assert.match(s.A1.v,/LOONG JUMP/);
    assert.match(s.D1.v,/2026-12-15/);
    assert.equal(s.A4.v,'暂无图片');
    assert.equal(s.B43.v,'SKU-40');
    assert.equal(s.C43.v,product.name);
    assert.equal(s.D43.t,'n');
    assert.equal(s.D43.w,'149,900');
    assert.equal(s.E43.v,product.validUntil);
    assert.ok(s['!rows'][42].hpt >= 87 && s['!cols'][0].wpx >= 116);
    const files = unzipSync(bytes);
    const doc = path => strFromU8(files[path]);
    assert.match(doc('xl/worksheets/_rels/sheet1.xml.rels'), /Target="\.\.\/drawings\/drawing1.xml"/);
    const drawing = doc('xl/drawings/drawing1.xml');
    const refs = doc('xl/drawings/_rels/drawing1.xml.rels');
    const anchors = [...drawing.matchAll(/<xdr:row>(\d+)<\/xdr:row>.*?r:embed="rId(\d+)"/gs)].map(m=>m.slice(1));
    assert.deepEqual(anchors,[['2','1'],['42','2'],['112','3']]);
    for (const n of [1,2,3]) {
        assert.ok(refs.includes(`Id="rId${n}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/photo${n}.jpg"`));
        assert.deepEqual(files[`xl/media/photo${n}.jpg`],photo(n));
    }
    const allXml = Object.keys(files).filter(path=>!path.endsWith('.jpg')).map(doc).join('');
    assert.doesNotMatch(allXml,/143900|internal-only|\/api\/|TargetMode="External"|<f>/);
});

test('印尼语报价保留原始 SKU 和品名，标注长期有效，没有主图时无悬空引用', () => {
    const rows = [{...product,sku:'00012',name:'=1+2 <&> 👜',validUntil:null,photo:null}];
    const bytes = quoteWorkbook(rows,{language:'id',date});
    const book = XLSX.read(bytes,{type:'array'});
    const s=book.Sheets['Penawaran Harga'];
    assert.equal(s.D2.v,'Harga satuan (IDR)');
    assert.equal(s.A3.v,'Foto belum tersedia');
    assert.equal(s.B3.v,'00012');
    assert.equal(s.C3.v,rows[0].name);
    assert.equal(s.C3.f,undefined);
    assert.equal(s.E3.v,'Tanpa batas waktu');
    const files=unzipSync(bytes);
    assert.ok(!Object.keys(files).some(path=>/drawing|media/.test(path)));
    assert.doesNotMatch(strFromU8(files['xl/worksheets/sheet1.xml']),/<drawing|<f>/);
});

test('拒绝空报价单和无效 IDR 数值，单价不能注入 XML', () => {
    assert.throws(()=>quoteWorkbook([],{date}));
    for (const standardPrice of [null,0,-1,0.5,NaN,Infinity,1e13,'1</v><f>1+2</f>'])
        assert.throws(()=>quoteWorkbook([{...product,standardPrice}],{date}),/IDR/);
});
