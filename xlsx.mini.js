/* Tiny dependency-free XLSX writer (STORE / no compression ZIP).
   Produces a valid .xlsx that opens in Excel and Google Sheets.
   API: MiniXLSX.build([{name:"Sheet1", rows:[[a,b],[c,d]]}, ...]) -> Uint8Array */
(function (global) {
  var CRC = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(buf) {
    var c = 0xffffffff;
    for (var i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function enc(str) { return new TextEncoder().encode(str); }
  function esc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/\x00/g, "");
  }
  function colName(n) {
    var s = "";
    n += 1;
    while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
    return s;
  }

  function sheetXml(sheet) {
    var rows=sheet.rows || [],spec=global.WalletExportTemplate,isSummary=sheet.layout==='test-Sheet1-v1',styleMap={};
    if(isSummary)spec.cells.forEach(function(c){styleMap[c.ref]=c.style;});
    var out = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'+
      (isSummary?'<sheetViews><sheetView workbookViewId="0" showGridLines="1" zoomScale="64"/></sheetViews><sheetFormatPr defaultColWidth="12.6640625" defaultRowHeight="15.75" customHeight="1"/>':'<sheetViews><sheetView workbookViewId="0" showGridLines="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>')+
      '<cols>'+(isSummary?spec.columns.map(function(c){return '<col min="'+c.min+'" max="'+c.max+'" width="'+c.width+'" customWidth="1"/>';}).join(''):'<col min="1" max="1" width="26" customWidth="1"/><col min="2" max="40" width="22" customWidth="1"/>')+'</cols><sheetData>';
    for (var r = 0; r < rows.length; r++) {
      var height=isSummary?spec.rows[r].height:(r===0?30:26);
      out += '<row r="' + (r + 1) + '" ht="'+height+'" customHeight="1">';
      var row = rows[r] || [];
      for (var c = 0; c < row.length; c++) {
        var v = row[c];
        var ref = colName(c) + (r + 1);
        var style=isSummary?(styleMap[ref] || 0):(r===0?5:typeof v==='number'?3:2);
        if (v === null || v === undefined || v === "") {if(isSummary && ref in styleMap)out+='<c r="'+ref+'" s="'+style+'"/>';continue;}
        if (typeof v === "number" && isFinite(v)) {
          out += '<c r="' + ref + '" s="'+style+'"><v>' + v + '</v></c>';
        } else {
          out += '<c r="' + ref + '" s="'+style+'" t="inlineStr"><is><t xml:space="preserve">' + esc(v) + '</t></is></c>';
        }
      }
      out += '</row>';
    }
    out += '</sheetData>'+(isSummary?'<mergeCells count="'+spec.merges.length+'">'+spec.merges.map(function(m){return '<mergeCell ref="'+m+'"/>';}).join('')+'</mergeCells><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>':'')+'</worksheet>';
    return out;
  }

  function build(sheets) {
    var files = [];
    files.push(["[Content_Types].xml",
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      sheets.map(function (s, i) {
        return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
      }).join("") + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/></Types>']);

    files.push(["_rels/.rels",
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>']);

    files.push(["xl/workbook.xml",
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
      sheets.map(function (s, i) {
        return '<sheet name="' + esc(s.name || ("Sheet" + (i + 1))) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>';
      }).join("") + '</sheets></workbook>']);

    files.push(["xl/_rels/workbook.xml.rels",
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheets.map(function (s, i) {
        return '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>';
      }).join("") + '<Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="theme" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/></Relationships>']);

    sheets.forEach(function (s, i) {
      files.push(["xl/worksheets/sheet" + (i + 1) + ".xml", sheetXml(s)]);
    });
    files.push(['xl/styles.xml',global.WalletExportTemplate.stylesXml]);
    files.push(['xl/theme/theme1.xml',global.WalletExportTemplate.themeXml]);

    // Build ZIP (store only)
    var parts = [];
    var central = [];
    var offset = 0;
    function u16(n) { return [n & 255, (n >> 8) & 255]; }
    function u32(n) { n = n >>> 0; return [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255]; }

    files.forEach(function (f) {
      var nameBytes = enc(f[0]);
      var data = enc(f[1]);
      var crc = crc32(data);
      var local = [].concat(
        u32(0x04034b50), u16(20), u16(0), u16(0), u16(0), u16(33),
        u32(crc), u32(data.length), u32(data.length),
        u16(nameBytes.length), u16(0)
      );
      parts.push(new Uint8Array(local));
      parts.push(nameBytes);
      parts.push(data);
      central.push([].concat(
        u32(0x02014b50), u16(20), u16(20), u16(0), u16(0), u16(0), u16(33),
        u32(crc), u32(data.length), u32(data.length),
        u16(nameBytes.length), u16(0), u16(0), u16(0), u16(0), u32(0),
        u32(offset)
      ));
      central.push(Array.from(nameBytes));
      offset += local.length + nameBytes.length + data.length;
    });

    var cdStart = offset;
    var cdBytes = [];
    central.forEach(function (arr) { cdBytes = cdBytes.concat(arr); });
    parts.push(new Uint8Array(cdBytes));
    var end = [].concat(
      u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length),
      u32(cdBytes.length), u32(cdStart), u16(0)
    );
    parts.push(new Uint8Array(end));

    var total = parts.reduce(function (a, p) { return a + p.length; }, 0);
    var res = new Uint8Array(total);
    var pos = 0;
    parts.forEach(function (p) { res.set(p, pos); pos += p.length; });
    return res;
  }

  global.MiniXLSX = { build: build };
})(window);
