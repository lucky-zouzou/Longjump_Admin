import {strToU8, zipSync} from 'fflate';

// A single printable sheet. Browser exports provide JPEGs, the WhatsApp service also accepts PNG.
// No internal data sources, links, external image formulas or server credentials.
const sheetNS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const relNS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageNS = 'http://schemas.openxmlformats.org/package/2006';
const drawingNS = 'http://schemas.openxmlformats.org/drawingml/2006';
const xml = value => strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + value);
const rels = entries => xml(`<Relationships xmlns="${packageNS}/relationships">${entries.map(([type,target],i) =>
    `<Relationship Id="rId${i+1}" Type="${relNS}/${type}" Target="${target}"/>`).join('')}</Relationships>`);

function textCell(ref, style, value) {
    // inlineStr keeps SKU leading zeros and strings starting with "=" literal.
    const text = String(value ?? '').replace(/[^\t\n\r\x20-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
        .replace(/_(?=x[\da-f]{4}_)/gi, '_x005F_')
        .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`;
}

function styles() {
    const font = (size, color, bold=false) => `<font>${bold?'<b/>':''}<sz val="${size}"/><color rgb="FF${color}"/><name val="Calibri"/></font>`;
    const fill = color => `<fill><patternFill patternType="solid"><fgColor rgb="FF${color}"/><bgColor indexed="64"/></patternFill></fill>`;
    const style = (fontId,fillId,borderId,horizontal,numFmtId=0) =>
        `<xf xfId="0" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" numFmtId="${numFmtId}" applyFont="1" applyFill="1" applyBorder="1" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="${horizontal}" vertical="center" wrapText="1"/></xf>`;
    return xml(`<styleSheet xmlns="${sheetNS}">
      <fonts count="5">${font(11,'213A34')}${font(16,'FFFFFF',true)}${font(11,'FFFFFF')}${font(11,'17493E',true)}${font(10,'627974')}</fonts>
      <fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fill('183D36')}${fill('E6F2EE')}</fills>
      <borders count="2"><border/><border><bottom style="thin"><color rgb="FFDAE6E1"/></bottom></border></borders>
      <cellStyleXfs count="1"><xf fontId="0" fillId="0" borderId="0" numFmtId="0"/></cellStyleXfs>
      <cellXfs count="8"><xf xfId="0" fontId="0" fillId="0" borderId="0" numFmtId="0"/>
        ${style(1,2,0,'left')}${style(2,2,0,'center')}${style(3,3,0,'center')}
        ${style(4,0,1,'center')}${style(0,0,1,'left')}${style(3,0,1,'right',3)}${style(0,0,1,'center')}
      </cellXfs>
      <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
    </styleSheet>`);
}

function picture(row, id) {
    // Drawing indices start at zero. An 87 pt row fits a 100 px photo plus 8 px margins.
    const emu = 9525, offset = 8*emu, size = 100*emu;
    return `<xdr:oneCellAnchor>
        <xdr:from><xdr:col>0</xdr:col><xdr:colOff>${offset}</xdr:colOff><xdr:row>${row-1}</xdr:row><xdr:rowOff>${offset}</xdr:rowOff></xdr:from>
        <xdr:ext cx="${size}" cy="${size}"/>
        <xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${id}" name="Photo ${id}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>
          <xdr:blipFill><a:blip r:embed="rId${id}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>
          <xdr:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr>
        </xdr:pic><xdr:clientData/>
    </xdr:oneCellAnchor>`;
}

export function quoteWorkbook(rows, {language, date}) {
    if (!rows.length) throw Error('Empty quotation');
    const id = language === 'id', title = id ? 'Penawaran Harga' : '客户报价单';
    const headings = id ? ['Foto','SKU','Nama produk','Harga satuan (IDR)','Berlaku hingga'] :
        ['商品图片','SKU','商品名称','单价 (IDR)','报价有效期'];
    const parts = {}, pictures = [], images = [];
    const data = rows.map(({sku,name,standardPrice,validUntil,photo,photoType}, i) => {
        if (!Number.isSafeInteger(standardPrice) || standardPrice <= 0 || standardPrice > 1e12) throw Error('Invalid IDR price');
        const row = i+3;
        if (photo) {
            const n = images.length+1;
            const file = 'photo'+n+(photoType==='image/png'?'.png':'.jpg');
            parts['xl/media/'+file] = [photo,{level:0}];
            images.push(['image','../media/'+file]);
            pictures.push(picture(row,n));
        }
        return `<row r="${row}" ht="87" customHeight="1">
            ${textCell('A'+row,4,photo ? '' : id ? 'Foto belum tersedia' : '暂无图片')}
            ${textCell('B'+row,5,sku)}${textCell('C'+row,5,name)}
            <c r="D${row}" s="6" t="n"><v>${standardPrice}</v></c>
            ${textCell('E'+row,7,validUntil ?? (id ? 'Tanpa batas waktu' : '长期有效'))}
        </row>`;
    });
    const hasPhotos = pictures.length > 0;
    if (hasPhotos) {
        parts['xl/worksheets/_rels/sheet1.xml.rels'] = rels([['drawing','../drawings/drawing1.xml']]);
        parts['xl/drawings/drawing1.xml'] = xml(`<xdr:wsDr xmlns:xdr="${drawingNS}/spreadsheetDrawing" xmlns:a="${drawingNS}/main" xmlns:r="${relNS}">${pictures.join('')}</xdr:wsDr>`);
        parts['xl/drawings/_rels/drawing1.xml.rels'] = rels(images);
    }
    parts['[Content_Types].xml'] = xml(`<Types xmlns="${packageNS}/content-types">
        <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
        <Default Extension="xml" ContentType="application/xml"/>
        <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
        <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
        <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
        ${rows.some(r=>r.photoType==='image/png')?'<Default Extension="png" ContentType="image/png"/>':''}
        ${hasPhotos ? '<Default Extension="jpg" ContentType="image/jpeg"/><Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>' : ''}
    </Types>`);
    parts['_rels/.rels'] = rels([['officeDocument','xl/workbook.xml']]);
    parts['xl/_rels/workbook.xml.rels'] = rels([['worksheet','worksheets/sheet1.xml'],['styles','styles.xml']]);
    parts['xl/workbook.xml'] = xml(`<workbook xmlns="${sheetNS}" xmlns:r="${relNS}">
        <sheets><sheet name="${title}" sheetId="1" r:id="rId1"/></sheets>
        <definedNames><definedName name="_xlnm.Print_Titles" localSheetId="0">'${title}'!$1:$2</definedName></definedNames>
    </workbook>`);
    parts['xl/styles.xml'] = styles();
    parts['xl/worksheets/sheet1.xml'] = xml(`<worksheet xmlns="${sheetNS}" xmlns:r="${relNS}">
        <sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
        <dimension ref="A1:E${rows.length+2}"/>
        <sheetViews><sheetView workbookViewId="0" showGridLines="0"><pane ySplit="2" topLeftCell="A3" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
        <cols>${[20,26,30,22,20].map((w,i)=>`<col min="${i+1}" max="${i+1}" width="${w}" customWidth="1"/>`).join('')}</cols>
        <sheetData>
            <row r="1" ht="38" customHeight="1">${textCell('A1',1,'  LOONG JUMP   ·   '+title)}${textCell('D1',2,(id?'Tanggal  ':'报价日期  ')+date)}</row>
            <row r="2" ht="27" customHeight="1">${headings.map((label,i)=>textCell('ABCDE'[i]+2,3,label)).join('')}</row>
            ${data.join('')}
        </sheetData>
        <mergeCells count="2"><mergeCell ref="A1:C1"/><mergeCell ref="D1:E1"/></mergeCells>
        <printOptions horizontalCentered="1"/>
        <pageMargins left="0.3" right="0.3" top="0.4" bottom="0.5" header="0.2" footer="0.2"/>
        <pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"/>
        <headerFooter><oddFooter>&amp;C&amp;P / &amp;N</oddFooter></headerFooter>
        ${hasPhotos ? '<drawing r:id="rId1"/>' : ''}
    </worksheet>`);
    return zipSync(parts,{level:4});
}
