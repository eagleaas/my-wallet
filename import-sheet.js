/* ============================================================================
   WalletImport — read an .xlsx or .csv file and turn its rows into entries
   for the month the user currently has open in MA7FAZTY.

   This file only PARSES and VALIDATES. It never touches state; app.js takes
   the plain items it returns and writes them, so a bad file can never leave
   the wallet half-updated.

   Sign rule (chosen by the user):
     amount > 0            -> an expense
     amount < 0 + Visa     -> a VISA refund / cashback (frees the limit)
     amount < 0 + Cash     -> money in, added to the budget and to that pocket
     amount < 0 + Insta    -> same as Cash
   ========================================================================== */
(function (root) {
  "use strict";

  /* ======================= 1. SMALL HELPERS ============================== */

  var AR_DIGITS = "٠١٢٣٤٥٦٧٨٩", FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";

  function latinDigits(s) {
    return String(s == null ? "" : s)
      .replace(/[٠-٩]/g, function (c) { return AR_DIGITS.indexOf(c); })
      .replace(/[۰-۹]/g, function (c) { return FA_DIGITS.indexOf(c); });
  }

  /** Fold a header or a keyword down to something comparable across
      languages, spellings and stray spaces. */
  function norm(s) {
    return latinDigits(s).trim().toLowerCase()
      .replace(/[\u0640\u064B-\u0652]/g, "")      // tatweel + harakat
      .replace(/[أإآٱ]/g, "ا")
      .replace(/ى/g, "ي")
      .replace(/ة/g, "ه")
      .replace(/[\s_\-./\\:()]/g, "");
  }

  function iso(y, m, d) {
    return y + "-" + String(m).padStart(2, "0") + "-" + String(d).padStart(2, "0");
  }

  /* ======================= 2. ZIP READER (.xlsx is a zip) ================ */

  function u16(b, o) { return b[o] | (b[o + 1] << 8); }
  function u32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

  function unzip(buf) {
    var b = new Uint8Array(buf), end = -1;
    var floor = Math.max(0, b.length - 22 - 65535);
    for (var i = b.length - 22; i >= floor; i--) { if (u32(b, i) === 0x06054b50) { end = i; break; } }
    if (end < 0) throw new Error("This is not a readable .xlsx file");

    var count = u16(b, end + 10), off = u32(b, end + 16), files = {};
    for (var n = 0; n < count && off + 46 <= b.length; n++) {
      if (u32(b, off) !== 0x02014b50) break;
      var method = u16(b, off + 10), csize = u32(b, off + 20);
      var nameLen = u16(b, off + 28), extraLen = u16(b, off + 30), cmtLen = u16(b, off + 32);
      var lho = u32(b, off + 42);
      var name = new TextDecoder().decode(b.subarray(off + 46, off + 46 + nameLen));
      var start = lho + 30 + u16(b, lho + 26) + u16(b, lho + 28);
      files[name] = { method: method, data: b.subarray(start, start + csize) };
      off += 46 + nameLen + extraLen + cmtLen;
    }
    return files;
  }

  function inflate(entry) {
    if (entry.method === 0) return Promise.resolve(new TextDecoder().decode(entry.data));
    if (entry.method !== 8) return Promise.reject(new Error("Unsupported compression in the .xlsx — save it again from Excel, or use CSV"));
    if (typeof DecompressionStream !== "function") {
      return Promise.reject(new Error("This phone's browser engine cannot open a compressed .xlsx. Save the sheet as CSV and import that."));
    }
    var stream = new Blob([entry.data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Response(stream).text();
  }

  /* ======================= 3. XLSX SHEET -> ROWS ========================= */

  function parseXml(text) {
    var doc = new DOMParser().parseFromString(text, "application/xml");
    if (doc.getElementsByTagName("parsererror").length) throw new Error("The spreadsheet file is damaged");
    return doc;
  }

  /** "BC7" -> 54 (zero-based column) */
  function colIndex(ref) {
    var n = 0;
    for (var i = 0; i < ref.length; i++) {
      var ch = ref.charCodeAt(i);
      if (ch < 65 || ch > 90) break;
      n = n * 26 + (ch - 64);
    }
    return n - 1;
  }

  function readXlsx(buf) {
    var files = unzip(buf), shared = [];
    var sheetName = Object.keys(files)
      .filter(function (k) { return /^xl\/worksheets\/sheet\d+\.xml$/.test(k); })
      .sort()[0];
    if (!sheetName) throw new Error("No sheet found inside the file");

    var step = files["xl/sharedStrings.xml"]
      ? inflate(files["xl/sharedStrings.xml"]).then(function (text) {
          var sis = parseXml(text).getElementsByTagName("si");
          for (var i = 0; i < sis.length; i++) {
            var ts = sis[i].getElementsByTagName("t"), s = "";
            for (var j = 0; j < ts.length; j++) s += ts[j].textContent;
            shared.push(s);
          }
        })
      : Promise.resolve();

    return step.then(function () { return inflate(files[sheetName]); }).then(function (text) {
      var rowEls = parseXml(text).getElementsByTagName("row"), rows = [];
      for (var r = 0; r < rowEls.length; r++) {
        var cells = rowEls[r].getElementsByTagName("c"), row = [];
        for (var c = 0; c < cells.length; c++) {
          var cell = cells[c], ref = cell.getAttribute("r") || "", t = cell.getAttribute("t");
          var idx = ref ? colIndex(ref) : c, val = "";
          if (t === "inlineStr") {
            var is = cell.getElementsByTagName("is")[0];
            val = is ? is.textContent : "";
          } else {
            var v = cell.getElementsByTagName("v")[0];
            if (v) val = t === "s" ? (shared[+v.textContent] || "") : v.textContent;
          }
          while (row.length < idx) row.push("");
          row[idx] = val;
        }
        rows.push(row);
      }
      return rows;
    });
  }

  /* ======================= 4. CSV -> ROWS ================================ */

  function readCsv(text) {
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    var head = text.split(/\r?\n/)[0] || "";
    function hits(ch) { return head.split(ch).length - 1; }
    var delim = ",";
    if (hits(";") > hits(",")) delim = ";";
    if (hits("\t") > hits(delim)) delim = "\t";

    var rows = [], row = [], cell = "", quoted = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (quoted) {
        if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
        else cell += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === delim) { row.push(cell); cell = ""; }
      else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
      else if (ch !== "\r") cell += ch;
    }
    if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  /* ======================= 5. FILE -> ROWS =============================== */

  function parseFile(file) {
    var name = (file.name || "").toLowerCase();
    if (/\.(csv|txt|tsv)$/.test(name)) return file.text().then(readCsv);
    if (/\.xls$/.test(name)) return Promise.reject(new Error("Old .xls is not supported — in Excel use Save As → .xlsx or .csv"));
    return file.arrayBuffer().then(function (buf) {
      var b = new Uint8Array(buf);
      if (b[0] === 0x50 && b[1] === 0x4b) return readXlsx(buf);          // "PK" — a zip
      return readCsv(new TextDecoder().decode(b));
    });
  }

  /* ======================= 6. COLUMN RECOGNITION ========================= */

  var HEADERS = {
    date:     ["date", "التاريخ", "تاريخ", "اليوم", "day"],
    amount:   ["amount", "المبلغ", "مبلغ", "القيمة", "قيمة", "value", "total", "الاجمالي", "سعر", "السعر"],
    category: ["category", "الصنف", "صنف", "التصنيف", "تصنيف", "البند", "بند", "النوع", "نوع", "item", "البيان"],
    pocket:   ["pocket", "الجيب", "جيب", "user", "المستخدم", "مستخدم", "لمين", "who", "owner", "الاسم", "اسم", "name", "person"],
    method:   ["method", "طريقةالدفع", "طريقه الدفع", "الدفع", "دفع", "payment", "paymentmethod", "وسيلةالدفع", "way", "type", "النوع2"],
    note:     ["note", "notes", "ملاحظة", "ملاحظات", "بيان", "تفاصيل", "التفاصيل", "comment", "description", "الوصف", "وصف"]
  };

  var HOME_WORDS = ["home", "house", "بيت", "البيت", "منزل", "المنزل", "مشترك", "المشترك", "عام"].map(norm);

  function matchHeaders(row) {
    var cols = {};
    for (var i = 0; i < row.length; i++) {
      var n = norm(row[i]);
      if (!n) continue;
      Object.keys(HEADERS).forEach(function (field) {
        if (cols[field] != null) return;
        if (HEADERS[field].some(function (w) { return norm(w) === n; })) cols[field] = i;
      });
    }
    return cols;
  }

  /* ======================= 7. VALUE RECOGNITION ========================== */

  function readMethod(v) {
    var n = norm(v);
    if (!n) return "";
    if (/visa|فيزا|فيزه|كارت|بطاقه|card|credit/.test(n)) return "Visa";
    if (/insta|انستا|نستا/.test(n)) return "Insta";
    if (/cash|كاش|نقد|نقدي|نقدا|فلوس/.test(n)) return "Cash";
    return "";
  }

  function readPocket(v, pockets) {
    var n = norm(v);
    if (!n) return "";
    for (var i = 0; i < pockets.length; i++) if (norm(pockets[i]) === n) return pockets[i];
    if (HOME_WORDS.indexOf(n) >= 0) return "Home";
    for (var j = 0; j < pockets.length; j++) {
      var p = norm(pockets[j]);
      if (p && (p.indexOf(n) === 0 || n.indexOf(p) === 0)) return pockets[j];
    }
    return "";
  }

  /** Returns YYYY-MM-DD, or "" when the cell holds nothing usable.
      Numeric cells are Excel day serials. Slashed dates are read DAY first,
      the way they are written in Egypt. */
  function readDate(v) {
    var s = latinDigits(v).trim();
    if (!s) return "";
    if (/^\d+(\.\d+)?$/.test(s)) {
      var serial = Number(s);
      if (serial < 20000 || serial > 80000) return "";
      var d = new Date(Math.round((serial - 25569) * 86400000));
      return iso(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    }
    var m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (m) return iso(+m[1], +m[2], +m[3]);
    m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})/);
    if (m) { var y = +m[3]; return iso(y < 100 ? 2000 + y : y, +m[2], +m[1]); }
    var t = Date.parse(s);
    if (isNaN(t)) return "";
    var dd = new Date(t);
    return iso(dd.getFullYear(), dd.getMonth() + 1, dd.getDate());
  }

  /** Amount in cents, or null. Accepts 1,234.50 · ١٢٣٤ · (500) · -500 · 500 EGP */
  function readCents(v) {
    var s = latinDigits(v).trim().replace(/٫/g, ".").replace(/[−–—]/g, "-");
    if (!s) return null;
    var negative = false;
    var paren = s.match(/^\((.*)\)$/);
    if (paren) { negative = true; s = paren[1]; }
    s = s.replace(/[,\u066C\u00A0\s]/g, "").replace(/[^\d.+-]/g, "");
    if (!/\d/.test(s)) return null;
    if (s[0] === "-") { negative = !negative; s = s.slice(1); }
    else if (s[0] === "+") s = s.slice(1);
    if (s.indexOf("-") >= 0 || s.indexOf("+") >= 0) return null;
    var num = Number(s);
    if (!isFinite(num)) return null;
    var cents = Math.round(num * 100);
    if (!Number.isSafeInteger(cents) || cents > 100000000000) return null;
    return negative ? -cents : cents;
  }

  /* ======================= 8. ROWS -> ITEMS ============================== */

  /**
   * ctx = { pockets:[...], categories:[...], month:"YYYY-MM" }
   * Returns { ok, headerRow, columns, items, errors, warnings, movedCategories }
   * Each item: { line, kind, cents, category, pocket, method, date, note, movedFrom }
   *
   * The import never edits the category list. An expense whose category is not
   * already in it is filed under Home instead, with the name written at the
   * front of its note, so a typo in the file cannot silently become a category.
   */
  function mapRows(rows, ctx) {
    var out = { ok: false, headerRow: -1, columns: null, items: [], errors: [], warnings: [], movedCategories: [] };
    var known = {}, list = ctx.categories || [];
    list.forEach(function (c) { known[norm(c)] = c; });
    var HOME = known[norm("Home")] || list[0] || "Home";

    for (var r = 0; r < Math.min(rows.length, 15); r++) {
      var cols = matchHeaders(rows[r] || []);
      if (cols.amount != null && (cols.category != null || cols.pocket != null)) {
        out.headerRow = r; out.columns = cols; break;
      }
    }
    if (out.headerRow < 0) {
      out.errors.push({ line: 0, message: "No header row found. The first row must name the columns — at least Amount and Category." });
      return out;
    }

    var cols2 = out.columns;
    ["date", "pocket", "method"].forEach(function (f) {
      if (cols2[f] == null) out.warnings.push("No \"" + f + "\" column found — every row must then be complete without it.");
    });

    var seenMoved = {};
    for (var i = out.headerRow + 1; i < rows.length; i++) {
      var row = rows[i] || [], line = i + 1;
      var get = function (f) { return cols2[f] == null ? "" : String(row[cols2[f]] == null ? "" : row[cols2[f]]).trim(); };
      if (!row.some(function (c) { return String(c == null ? "" : c).trim() !== ""; })) continue;   // blank line

      var cents = readCents(get("amount"));
      if (cents === null) { out.errors.push({ line: line, message: "Amount is missing or not a number (\"" + get("amount") + "\")" }); continue; }
      if (cents === 0) { out.errors.push({ line: line, message: "Amount is zero" }); continue; }

      var method = readMethod(get("method"));
      if (!method) { out.errors.push({ line: line, message: "Payment method must be Visa, Cash or Insta (\"" + get("method") + "\")" }); continue; }

      var kind = cents > 0 ? "expense" : (method === "Visa" ? "visa-refund" : "money-in");

      var pocket = readPocket(get("pocket"), ctx.pockets);
      if (!pocket && kind !== "visa-refund") {
        out.errors.push({ line: line, message: "Pocket must be " + ctx.pockets.join(", ") + " (\"" + get("pocket") + "\")" });
        continue;
      }

      /* For money-in and VISA refunds the category cell is only a label — it
         is not a category at all — so it is carried through untouched. */
      var rawCat = get("category"), category = "", movedFrom = "", note = get("note");
      if (kind !== "expense") {
        category = rawCat;
      } else if (!rawCat) {
        out.errors.push({ line: line, message: "Category is empty" });
        continue;
      } else {
        var hit = known[norm(rawCat)];
        if (hit) category = hit;
        else {
          category = HOME;
          movedFrom = rawCat;
          note = rawCat + (note ? " \u00b7 " + note : "");
          if (!seenMoved[norm(rawCat)]) { seenMoved[norm(rawCat)] = true; out.movedCategories.push(rawCat); }
        }
      }

      var date = readDate(get("date"));
      if (!date) {
        date = ctx.month + "-01";
        out.warnings.push("Line " + line + ": no readable date — used " + date);
      } else if (date.slice(0, 7) !== ctx.month) {
        out.warnings.push("Line " + line + ": the date " + date + " is outside " + ctx.month + ", but the entry goes into " + ctx.month);
      }

      out.items.push({
        line: line, kind: kind, cents: cents, category: category, pocket: pocket,
        method: method, date: date, note: note, movedFrom: movedFrom
      });
    }

    out.ok = out.items.length > 0;
    if (!out.ok && !out.errors.length) out.errors.push({ line: 0, message: "The file has a header but no data rows." });
    return out;
  }

  /* ======================= 9. THE TEMPLATE =============================== */

  /** Rows for the blank template the app hands the user. */
  function templateRows(ctx) {
    var pockets = ctx.pockets || ["Home"];
    var me = pockets[0] || "Home";
    var other = pockets[1] || pockets[0] || "Home";
    var cat = (ctx.categories || ["Grocery"]);
    var m = ctx.month || "2026-01";
    return [
      ["Date", "Amount", "Category", "Pocket", "Method", "Note"],
      [m + "-03", 250, cat[0] || "Grocery", me, "Cash", "example — delete this row"],
      [m + "-05", 1300, cat[1] || "Shopping", other, "Visa", "example — delete this row"],
      [m + "-07", 400, cat[2] || "Home", "Home", "Insta", "example — delete this row"],
      [m + "-09", -300, cat[1] || "Shopping", other, "Visa", "example — a refund, frees the VISA limit"],
      [m + "-11", -2000, "Salary", me, "Cash", "example — money in; here the Category column is just a label"]
    ];
  }

  function helpRows(ctx) {
    var pockets = (ctx.pockets || ["Home"]).join(" / ");
    return [
      ["MA7FAZTY — how to fill the Entries sheet"],
      [""],
      ["Column", "Required", "What to write"],
      ["Date", "yes", "YYYY-MM-DD is safest, e.g. 2026-12-05. A slashed date is read DAY first (05/12/2026 = 5 December)."],
      ["Amount", "yes", "A positive number is money spent. A negative number is money coming back — see the sign rule below."],
      ["Category", "yes", "It must already be one of your categories. A name the app does not know is filed under Home, and the name you wrote is kept at the start of the Note. The import never changes your category list."],
      ["Pocket", "yes", "One of: " + pockets],
      ["Method", "yes", "Visa, Cash or Insta (Arabic: فيزا / كاش / انستا)"],
      ["Note", "no", "Free text."],
      [""],
      ["The sign rule"],
      ["+ positive", "", "An expense, exactly as if you had typed it into Add Expense."],
      ["- negative + Visa", "", "A VISA refund or cashback. It frees that much of your VISA limit."],
      ["- negative + Cash", "", "Money in. It is added to the month's budget and to that pocket."],
      ["- negative + Insta", "", "Same as Cash — money in."],
      [""],
      ["Notes"],
      ["", "", "Everything is added to the month you have open in the app, whatever the dates say."],
      ["", "", "An Insta expense still behaves like an ATM withdrawal: it is added back to the budget and the pocket."],
      ["", "", "Headers may be in Arabic: التاريخ، المبلغ، الصنف، الجيب، طريقة الدفع، ملاحظات"],
      ["", "", "You can also import a .csv file saved from Excel or Google Sheets."],
      ["", "", "Review the summary before you press Add — nothing is saved until then."]
    ];
  }

  var api = {
    parseFile: parseFile, mapRows: mapRows, templateRows: templateRows, helpRows: helpRows,
    readCsv: readCsv, readCents: readCents, readDate: readDate,
    readMethod: readMethod, readPocket: readPocket, matchHeaders: matchHeaders, norm: norm
  };
  root.WalletImport = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
