/* ============================================================================
   WalletVoice — turn a spoken sentence into the fields of an expense.

   "بقالة بمية وخمسين كاش"  ->  { amount: 150, category: "Grocery", method: "Cash" }

   Everything here runs on the phone. No network, no key, no cost, and nothing
   about the family's spending leaves the device. The vocabulary is small and
   fixed — the user's own categories, three payment methods, two names — which
   is exactly the case where rules beat a language model.

   This file only READS and GUESSES. It never touches state: app.js takes the
   fields it returns, fills the Add Expense form, and the user confirms. A
   misheard word can therefore never save anything by itself.
   ========================================================================== */
(function (root) {
  "use strict";

  /* ======================= 1. TEXT NORMALISATION ========================= */

  var AR_DIGITS = "٠١٢٣٤٥٦٧٨٩", FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";

  function latinDigits(s) {
    return String(s == null ? "" : s)
      .replace(/[٠-٩]/g, function (c) { return AR_DIGITS.indexOf(c); })
      .replace(/[۰-۹]/g, function (c) { return FA_DIGITS.indexOf(c); });
  }

  /** Fold spelling variants together but KEEP the word boundaries. */
  function norm(s) {
    return latinDigits(s).toLowerCase()
      .replace(/[\u0640\u064B-\u0652]/g, "")        // tatweel + harakat
      .replace(/[أإآٱ]/g, "ا").replace(/ئ/g, "ي").replace(/ؤ/g, "و")
      .replace(/ى/g, "ي").replace(/ة/g, "ه")
      .replace(/[^\p{L}\p{N}.\s]/gu, " ")
      .replace(/\s+/g, " ").trim();
  }

  /** The same folding with no spaces, for comparing one word to another. */
  function key(s) { return norm(s).replace(/\s/g, ""); }

  /* ======================= 2. SPOKEN NUMBERS ============================= */

  var ONES = {
    صفر: 0, واحد: 1, واحده: 1, اتنين: 2, اثنين: 2, تلاته: 3, ثلاثه: 3, تلات: 3, ثلاث: 3,
    اربعه: 4, اربع: 4, خمسه: 5, خمس: 5, سته: 6, ست: 6, سبعه: 7, سبع: 7,
    تمانيه: 8, ثمانيه: 8, تمان: 8, ثمان: 8, تسعه: 9, تسع: 9,
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9
  };
  var TEENS = {
    عشره: 10, عشر: 10, حداشر: 11, احداشر: 11, اتناشر: 12, اطناشر: 12, تلتاشر: 13,
    اربعتاشر: 14, خمستاشر: 15, ستاشر: 16, سبعتاشر: 17, تمنتاشر: 18, تسعتاشر: 19,
    ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
    sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19
  };
  var TENS = {
    عشرين: 20, تلاتين: 30, ثلاثين: 30, اربعين: 40, خمسين: 50, ستين: 60,
    سبعين: 70, تمانين: 80, ثمانين: 80, تسعين: 90,
    twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90
  };
  var HUNDREDS = {
    ميه: 100, مايه: 100, ميتين: 200, تلتميه: 300, ثلاثميه: 300, ربعميه: 400, اربعميه: 400,
    خمسميه: 500, ستميه: 600, سبعميه: 700, تمنميه: 800, ثمانميه: 800, تسعميه: 900
  };
  /** Multiplied by whatever came before: "تلات تلاف" = 3 x 1000. */
  var THOUSAND_WORDS = { الف: 1000, الاف: 1000, تلاف: 1000, thousand: 1000, k: 1000 };
  var HUNDRED_WORD = { hundred: 100 };
  var PAIR_WORDS = { الفين: 2000, ميتين: 200 };
  var SKIP_IN_NUMBER = { و: 1, and: 1 };

  function isBareNumberWord(w) {
    return w in ONES || w in TEENS || w in TENS || w in HUNDREDS ||
           w in THOUSAND_WORDS || w in HUNDRED_WORD || w in PAIR_WORDS;
  }

  /* Arabic glues its conjunction and its "for the price of" onto the next
     word — "بمية وخمسين" is two tokens, not four. Strip those prefixes, but
     only when what is left is itself a number, so "بقالة" survives intact. */
  var NUM_PREFIX = /^(وبـ?|بـ?|و)/;
  function numberWord(w) {
    if (isBareNumberWord(w)) return { word: w, marked: false };
    var m = w.match(NUM_PREFIX);
    if (!m) return null;
    var rest = w.slice(m[0].length);
    if (!rest || !isBareNumberWord(rest)) return null;
    return { word: rest, marked: m[0][0] === "ب" || m[0].indexOf("ب") >= 0 };
  }
  function isNumberWord(w) { return !!numberWord(w); }

  /** Digits, with the same prefixes allowed: "ب300", "و300". */
  function digitWord(w) {
    var m = w.match(/^(?:وبـ?|بـ?|و)?(\d+(?:\.\d{1,2})?)$/);
    return m ? { value: +m[1], marked: /^وب|^ب/.test(w) } : null;
  }

  /**
   * Read a run of number words starting at `i`.
   * Returns { value, end } or null.
   */
  function readNumberWords(words, i) {
    var total = 0, current = 0, used = 0, j = i, sawAny = false;
    while (j < words.length) {
      var raw = words[j];
      if (SKIP_IN_NUMBER[raw] && sawAny) { j++; continue; }     // "خمسة و عشرين"
      var cleaned = numberWord(raw);
      if (!cleaned) break;
      var w = cleaned.word;
      if (w in PAIR_WORDS) { total += PAIR_WORDS[w]; }
      else if (w in THOUSAND_WORDS) { total += (current || 1) * THOUSAND_WORDS[w]; current = 0; }
      else if (w in HUNDRED_WORD) { current = (current || 1) * 100; }
      else if (w in HUNDREDS) { current += HUNDREDS[w]; }
      else if (w in TENS) { current += TENS[w]; }
      else if (w in TEENS) { current += TEENS[w]; }
      else if (w in ONES) { current += ONES[w]; }
      else break;
      sawAny = true; j++; used = j;
    }
    if (!sawAny) return null;
    return { value: total + current, end: used };
  }

  /* ======================= 3. VOCABULARY ================================= */

  var METHOD_WORDS = [
    ["Visa", ["فيزا", "فيزه", "بالفيزا", "كارت", "بطاقه", "visa", "card", "credit"]],
    ["Insta", ["انستا", "انستاباي", "نستا", "بالانستا", "insta", "instapay"]],
    ["Cash", ["كاش", "نقدي", "نقدا", "بالكاش", "فلوس", "cash"]]
  ];

  /* The wallet stores names in Latin but they are spoken, and heard, in
     Arabic — "Layla" against "ليلى". Comparing consonant skeletons bridges the
     two without a table of names this file could never keep up to date. */
  var AR_LETTER = {
    ب:"b", ت:"t", ث:"t", ج:"g", ح:"h", خ:"k", د:"d", ذ:"z", ر:"r", ز:"z",
    س:"s", ش:"sh", ص:"s", ض:"d", ط:"t", ظ:"z", ع:"", غ:"g", ف:"f", ق:"k",
    ك:"k", ل:"l", م:"m", ن:"n", ه:"", و:"", ي:"", ا:"", ء:"", پ:"b", چ:"g", ڤ:"v"
  };
  function skeleton(word) {
    var s = key(word), out = "";
    if (/^[\u0600-\u06FF]/.test(s)) {
      for (var i = 0; i < s.length; i++) out += (AR_LETTER[s[i]] != null ? AR_LETTER[s[i]] : s[i]);
    } else {
      out = s.replace(/[aeiou]/g, "");
    }
    return out.replace(/(.)\1+/g, "$1");
  }

  var HOME_WORDS = ["بيت", "البيت", "المنزل", "منزل", "مشترك", "home", "house"];

  /** Spoken words that mean one of the wallet's own categories. The category
      is only offered when the user actually has it in their list. */
  var CATEGORY_HINTS = {
    Grocery: ["بقاله", "بقالة", "سوبرماركت", "ماركت", "supermarket", "groceries"],
    Food: ["اكل", "طعام", "مطعم", "غدا", "عشا", "فطار", "food", "lunch", "dinner", "breakfast", "restaurant"],
    Vegetables: ["خضار", "خضروات", "vegetables", "veg"],
    Fruits: ["فاكهه", "فواكه", "فركه", "fruit", "fruits"],
    Bakery: ["مخبز", "عيش", "فرن", "خبز", "bakery", "bread"],
    Pharmacy: ["صيدليه", "دوا", "دواء", "ادويه", "pharmacy", "medicine"],
    Transport: ["مواصلات", "تاكسي", "اوبر", "اوبر", "انديرايف", "transport", "taxi", "uber"],
    Fuel: ["بنزين", "سولار", "وقود", "محطه", "fuel", "petrol", "gas station"],
    Gas: ["غاز", "انبوبه", "butagas"],
    Elec: ["كهربا", "كهرباء", "نور", "فاتوره الكهربا", "electricity", "electric"],
    Phone: ["تليفون", "رصيد", "شحن رصيد", "فاتوره التليفون", "phone", "credit top up"],
    Mobiles: ["موبايل", "موبيل", "mobile"],
    Club: ["نادي", "النادي", "club"],
    Padel: ["بادل", "padel"],
    School: ["مدرسه", "مصاريف المدرسه", "school"],
    "School bus": ["باص", "اتوبيس المدرسه", "school bus"],
    Shopping: ["تسوق", "هدوم", "ملابس", "لبس", "جزمه", "شوز", "shopping", "clothes", "shoes"],
    Car: ["عربيه", "عربية", "car"],
    Renault: ["رينو", "renault"],
    Dr: ["دكتور", "طبيب", "كشف", "doctor"],
    Ironing: ["مكوجي", "كوي", "ironing"],
    Carrefour: ["كارفور", "كارفوور", "carrefour"],
    Spinneys: ["سبينيس", "spinneys"],
    Kazyon: ["كازيون", "kazyon"],
    "Hyper One": ["هايبر", "هايبر وان", "hyper one"],
    Gomla: ["جمله", "الجمله", "gomla"],
    "Road Gates": ["بوابات", "الطريق", "road gates", "toll"],
    Alex: ["اسكندريه", "اسكندرية", "alex"],
    Work: ["شغل", "work"],
    Security: ["امن", "حراسه", "security"],
    Home: ["بيت", "البيت", "منزل", "home"],
    Bim: ["بيم", "bim"],
    AI: ["اشتراك", "ai", "subscription"]
  };

  /** Words that only tell us HOW the sentence is built, never what it means. */
  var FILLER = {
    اشتريت: 1, شريت: 1, دفعت: 1, صرفت: 1, خدت: 1, اديت: 1, حطيت: 1, سجل: 1, سجلي: 1,
    ضيف: 1, اضف: 1, زود: 1, اكتب: 1, مصروف: 1, بند: 1, حاجه: 1, حاجات: 1,
    جنيه: 1, جنيها: 1, جنية: 1, ج: 1, egp: 1, pound: 1, pounds: 1, le: 1,
    ب: 1, بـ: 1, بمبلغ: 1, بسعر: 1, تمن: 1, بتمن: 1, على: 1, من: 1, في: 1, ال: 1,
    add: 1, spent: 1, paid: 1, bought: 1, for: 1, on: 1, at: 1, the: 1, a: 1, an: 1
  };

  /* Words that hint the number right after them is the money. */
  var AMOUNT_MARKERS = { ب: 1, بمبلغ: 1, بسعر: 1, تمن: 1, بتمن: 1, جنيه: 1, مبلغ: 1, for: 1, egp: 1 };

  /* ======================= 4. DATES ====================================== */

  function shiftDays(iso, delta) {
    var p = String(iso).split("-");
    var d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
    d.setUTCDate(d.getUTCDate() + delta);
    return d.toISOString().slice(0, 10);
  }

  var DAY_WORDS = [
    [0, ["النهارده", "النهاردة", "اليوم", "today"]],
    [-1, ["امبارح", "البارحه", "yesterday"]],
    [-2, ["اولمبارح", "اول امبارح", "اولامبارح", "day before yesterday"]]
  ];

  /* ======================= 5. THE PARSER ================================= */

  /**
   * parse(text, ctx)
   *   ctx = { categories: [...], pockets: [...], today: "YYYY-MM-DD", month: "YYYY-MM" }
   *
   * Returns { amount, category, pocket, method, date, note, missing, heard, matched }
   * where `missing` lists the fields the user still has to fill in, and
   * `matched` says which words produced each field, so the screen can show its
   * working rather than asking to be trusted.
   */
  function parse(text, ctx) {
    ctx = ctx || {};
    var cats = ctx.categories || [], pockets = ctx.pockets || [];
    var today = ctx.today || new Date().toISOString().slice(0, 10);

    var out = {
      amount: null, category: null, pocket: null, method: null, date: null,
      note: "", heard: String(text || "").trim(), missing: [], matched: {}
    };
    var words = norm(text).split(" ").filter(Boolean);
    if (!words.length) { out.missing = ["amount", "category"]; return out; }

    var taken = new Array(words.length).fill(false);
    function take(from, to, field, as) {
      for (var i = from; i < to; i++) taken[i] = true;
      out.matched[field] = as != null ? as : words.slice(from, to).join(" ");
    }

    /* -- 5a. date, before the amount, so "يوم ١٥" is not read as money ----- */
    (function () {
      for (var i = 0; i < words.length; i++) {
        for (var d = 0; d < DAY_WORDS.length; d++) {
          var delta = DAY_WORDS[d][0], list = DAY_WORDS[d][1];
          for (var w = 0; w < list.length; w++) {
            var parts = norm(list[w]).split(" ");
            if (words.slice(i, i + parts.length).join(" ") === parts.join(" ")) {
              out.date = shiftDays(today, delta);
              take(i, i + parts.length, "date", list[w]);
              return;
            }
          }
        }
      }
      /* "يوم 15" / "يوم 15/12" */
      for (var j = 0; j < words.length - 1; j++) {
        if (words[j] !== "يوم" && words[j] !== "بتاريخ") continue;
        var m = words[j + 1].match(/^(\d{1,2})(?:[./](\d{1,2}))?$/);
        if (!m) continue;
        var ym = (ctx.month || today.slice(0, 7)).split("-");
        var mo = m[2] ? +m[2] : +ym[1];
        out.date = ym[0] + "-" + String(mo).padStart(2, "0") + "-" + String(+m[1]).padStart(2, "0");
        take(j, j + 2, "date");
        return;
      }
    })();

    /* -- 5b. payment method ----------------------------------------------- */
    for (var mi = 0; mi < METHOD_WORDS.length && !out.method; mi++) {
      var name = METHOD_WORDS[mi][0], list = METHOD_WORDS[mi][1];
      for (var k = 0; k < words.length; k++) {
        if (taken[k]) continue;
        if (list.indexOf(words[k]) >= 0) { out.method = name; take(k, k + 1, "method"); break; }
      }
    }

    /* -- 5c. pocket: a real user name, or the shared Home ------------------ */
    (function () {
      for (var i = 0; i < words.length; i++) {
        if (taken[i]) continue;
        var w = words[i], bare = w.replace(/^(لل|ل|علي|على|مع)/, "") || w;
        for (var p = 0; p < pockets.length; p++) {
          var pk = key(pockets[p]);
          if (!pk || pk === "home") continue;          // Home is handled below
          if (w === pk || bare === pk) { out.pocket = pockets[p]; take(i, i + 1, "pocket"); return; }
          var sk = skeleton(pockets[p]);
          if (sk.length >= 2 && (skeleton(w) === sk || skeleton(bare) === sk)) {
            out.pocket = pockets[p]; take(i, i + 1, "pocket"); return;
          }
        }
      }
      /* "للبيت" only means the Home pocket when Home is a pocket. */
      if (pockets.indexOf("Home") < 0) return;
      for (var j = 0; j < words.length; j++) {
        if (taken[j]) continue;
        var b = words[j].replace(/^(لل|ل|لي)/, "") || words[j];
        if (HOME_WORDS.indexOf(words[j]) >= 0 || HOME_WORDS.indexOf(b) >= 0) {
          out.pocket = "Home"; take(j, j + 1, "pocket"); return;
        }
      }
    })();

    /* -- 5d. amount -------------------------------------------------------- */
    (function () {
      var found = [];
      for (var i = 0; i < words.length; i++) {
        if (taken[i]) continue;
        var digits = digitWord(words[i]);
        if (digits) { found.push({ value: digits.value, from: i, to: i + 1, marked: digits.marked }); continue; }
        var nw = numberWord(words[i]);
        if (nw) {
          var run = readNumberWords(words, i);
          if (run && run.value > 0) {
            found.push({ value: run.value, from: i, to: run.end, marked: nw.marked });
            i = run.end - 1;
          }
        }
      }
      if (!found.length) return;

      /* A number right after "بـ" / "بمبلغ" / before "جنيه" is the money. */
      var pick = found.filter(function (f) {
        return f.marked ||
               (f.from > 0 && AMOUNT_MARKERS[words[f.from - 1]]) ||
               (f.to < words.length && AMOUNT_MARKERS[words[f.to]]);
      })[0];
      /* Otherwise the largest number is almost always the price. */
      if (!pick) pick = found.slice().sort(function (a, b) { return b.value - a.value; })[0];
      out.amount = pick.value;
      take(pick.from, pick.to, "amount");
    })();

    /* -- 5e. category ------------------------------------------------------ */
    (function () {
      /* The user's own names first, longest first so "School bus" beats "School". */
      var candidates = [];
      cats.forEach(function (c) { candidates.push({ cat: c, phrase: norm(c) }); });
      Object.keys(CATEGORY_HINTS).forEach(function (c) {
        if (cats.indexOf(c) < 0) return;                 // never offer one they lack
        CATEGORY_HINTS[c].forEach(function (h) { candidates.push({ cat: c, phrase: norm(h) }); });
      });
      candidates.sort(function (a, b) {
        return b.phrase.split(" ").length - a.phrase.split(" ").length ||
               b.phrase.length - a.phrase.length;
      });

      for (var ci = 0; ci < candidates.length; ci++) {
        var parts = candidates[ci].phrase.split(" ").filter(Boolean);
        if (!parts.length) continue;
        for (var i = 0; i + parts.length <= words.length; i++) {
          var free = true;
          for (var k = 0; k < parts.length; k++) if (taken[i + k]) { free = false; break; }
          if (!free) continue;
          var hit = true;
          for (var k2 = 0; k2 < parts.length; k2++) {
            var w = words[i + k2], p = parts[k2];
            /* allow the Arabic article and the "بـ" prefix on the first word */
            if (k2 === 0) w = w.replace(/^(ال|بال|ب|لل|ل)/, "") || w;
            if (w !== p && words[i + k2] !== p) { hit = false; break; }
          }
          if (!hit) continue;
          out.category = candidates[ci].cat;
          take(i, i + parts.length, "category", words.slice(i, i + parts.length).join(" "));
          return;
        }
      }
    })();

    /* -- 5f. whatever is left becomes the note ----------------------------- */
    var rest = [];
    for (var r = 0; r < words.length; r++) {
      if (taken[r]) continue;
      if (FILLER[words[r]]) continue;
      rest.push(words[r]);
    }
    out.note = rest.join(" ").trim();

    ["amount", "category"].forEach(function (f) { if (out[f] == null) out.missing.push(f); });
    return out;
  }

  /** Example sentences for the help card, built from the user's own wallet. */
  function examples(ctx) {
    var cats = ctx.categories || [], pockets = ctx.pockets || [];
    var cat = cats.indexOf("Grocery") >= 0 ? "بقالة" : (cats[0] || "Home");
    var who = pockets[0] || "البيت";
    return [
      cat + " بمية وخمسين كاش",
      "بنزين بـ ٣٠٠ فيزا",
      "أكل بـ ٢٥٠ كاش " + who,
      "مواصلات بعشرين امبارح"
    ];
  }

  var api = { parse: parse, examples: examples, norm: norm, key: key, skeleton: skeleton,
              readNumberWords: readNumberWords, isNumberWord: isNumberWord };
  root.WalletVoice = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
