/* ============================================================================
   MA7FAZTY — offline-first household budget tracker
   ----------------------------------------------------------------------------
   MODEL IN ONE PARAGRAPH (existing v2 accounting retained)
   Cash and VISA are tracked separately. Cash + INSTAPAY expenses come out of the
   pockets (one per person + "Home"). VISA is a credit line with its own manual
   limit and never touches a pocket. An INSTAPAY expense behaves like an ATM
   withdrawal: the amount is added to the budget AND to the pocket it was charged
   to, so it nets to zero. Local data is backed up on the phone; Firebase listeners synchronize records.
   Signed allocation movements accumulate by stable record ID.
   ========================================================================== */
(function () {
  "use strict";

  /* ======================= 1. CONSTANTS ================================== */

  var KEY = "wallet_v1";

  var DEFAULT_CATEGORIES = [
    "Home", "Elec", "Security", "Car washing", "Shopping", "Grocery",
    "Car maintenance", "Padel", "Omar", "Ziad", "Clothes", "Bus", "School",
    "Carrefour", "Spinneys", "Hyper One", "Gomla", "Road Gates", "Alex",
    "Food", "Fruits", "Vegetables", "Club", "Super market", "Net payment", "Phone"
  ];

  var METHODS = ["Visa", "Cash", "Insta"];

  var THEMES = {
    green: { name: "Green", swatch: "linear-gradient(135deg,#0aa08d,#075e54)", meta: "#0d7c6f" },
    blue:  { name: "Blue",  swatch: "linear-gradient(135deg,#3b9dee,#0a5ea6)", meta: "#0b78d0" },
    pink:  { name: "Pink",  swatch: "linear-gradient(135deg,#ef5a94,#ab1454)", meta: "#d61f69" },
    dark:  { name: "Dark",  swatch: "linear-gradient(135deg,#2dd4bf,#0b1017)", meta: "#0b1017" }
  };

  var SCREEN_TITLES = {
    left: "Money Left", home: "Home Pocket", visa: "VISA", visaSettings: "VISA limit & installments",
    budget: "Add Money & Allocation", others: "Paid for Others", cashin: "Cash-in",
    categories: "Categories", entries: "All Entries", sheets: "Export to Google Sheets / Drive", sync: "Firebase Sync", setup: "Users",
    import: "Import from Excel"
  };

  /* ======================= 2. STATE + PERSISTENCE ======================== */

  var state = load();
  var currentScreen = "left";

  function thisMonth() {
    var d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
  }
  function today() {
    var d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" +
      String(d.getDate()).padStart(2, "0");
  }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

  function load() {
    var s;
    try { s = JSON.parse(localStorage.getItem(KEY)); } catch (e) { s = null; }
    if (!s || typeof s !== "object") s = {};

    if (!s.currency) s.currency = "EGP";
    if (!s.month) s.month = thisMonth();
    if (!Array.isArray(s.categories) || !s.categories.length) s.categories = DEFAULT_CATEGORIES.slice();
    if (!s.data || typeof s.data !== "object") s.data = {};
    if (!s.tomb || typeof s.tomb !== "object") s.tomb = {};
    if (typeof s.catUpdatedAt !== "number") s.catUpdatedAt = 0;
    if (typeof s.curUpdatedAt !== "number") s.curUpdatedAt = 0;

    if (!s.sync || typeof s.sync !== "object") s.sync = {};
    ["url", "house", "token"].forEach(function (k) { if (typeof s.sync[k] !== "string") s.sync[k] = ""; });
    if (s.sync.provider !== "appscript" && s.sync.provider !== "jsonbin") s.sync.provider = "jsonbin";
    if (typeof s.sync.lastSync !== "number") s.sync.lastSync = 0;

    if (!s.setup || typeof s.setup !== "object") s.setup = {};
    if (!Array.isArray(s.setup.users) || !s.setup.users.length) {
      var hadData = Object.keys(s.data).some(function (m) {
        var d = s.data[m]; return d && ((d.expenses || []).length || (d.budgets || []).length);
      });
      s.setup.users = [{ name: "Person 1", sex: "m" }, { name: "Person 2", sex: "f" }];
      s.setup.done = !!hadData;
    }
    if (typeof s.setup.done !== "boolean") s.setup.done = true;
    if (typeof s.setup.updatedAt !== "number") s.setup.updatedAt = 0;

    if (!THEMES[s.theme]) s.theme = "green";
    if (typeof s.visaLimit !== "number") s.visaLimit = 0;
    if (typeof s.visaLimitUpdatedAt !== "number") s.visaLimitUpdatedAt = 0;
    if (!Array.isArray(s.visaInstallments)) s.visaInstallments = [];
    if (!Array.isArray(s.visaRefunds)) s.visaRefunds = [];
    if (typeof s.visaDataUpdatedAt !== "number") s.visaDataUpdatedAt = 0;
    return s;
  }

  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); }
    catch (e) { toast("Could not save — storage is full"); }
    syncMarkDirty();
  }
  /** save + re-render in one call (used by every mutation) */
  function commit(msg, undoFn) { save(); render(); if (msg) toast(msg, undoFn); }

  function tombstone(id, kind, month) {
    state.tomb[id] = { kind: kind, month: month || null, updatedAt: Date.now() };
  }

  /* ======================= 3. MODEL HELPERS ============================== */

  function users() { return (state.setup && state.setup.users) || []; }
  function userNames() { return users().map(function (u) { return u.name; }); }
  function POCKETS() { return userNames().concat(["Home"]); }
  function PAYERS() { return userNames(); }
  function emptyAlloc() { var o = {}; POCKETS().forEach(function (p) { o[p] = 0; }); return o; }

  function sexIcon(name) {
    var u = users().filter(function (x) { return x.name === name; })[0];
    if (!u) return "🏠";
    return u.sex === "f" ? "👩" : "👨";
  }

  function monthData() {
    var m = state.month;
    if (!state.data[m]) state.data[m] = { budgets: [], deposits: [], expenses: [], cashins: [], allocations: emptyAlloc(), allocUpdatedAt: 0 };
    var md = state.data[m];
    if (!md.allocations) md.allocations = emptyAlloc();
    POCKETS().forEach(function (p) { if (typeof md.allocations[p] !== "number") md.allocations[p] = 0; });
    if (typeof md.allocUpdatedAt !== "number") md.allocUpdatedAt = 0;
    ["budgets", "deposits", "expenses", "cashins", "allocationMoves"].forEach(function (k) { if (!Array.isArray(md[k])) md[k] = []; });
    return md;
  }

  function monthsBetween(a, b) {
    var pa = String(a).split("-"), pb = String(b).split("-");
    return (+pb[0] - +pa[0]) * 12 + (+pb[1] - +pa[1]);
  }
  function shiftMonth(m, delta) {
    var p = String(m).split("-"), y = +p[0], mo = +p[1] + delta;
    while (mo > 12) { mo -= 12; y++; }
    while (mo < 1) { mo += 12; y--; }
    return y + "-" + String(mo).padStart(2, "0");
  }
  function nextMonth(m) { return shiftMonth(m, 1); }
  function monthName(m) {
    try { return new Date(m + "-01").toLocaleDateString(undefined, { month: "long", year: "numeric" }); }
    catch (e) { return m; }
  }
  function monthShort(m) {
    try { return new Date(m + "-01").toLocaleDateString(undefined, { month: "short", year: "numeric" }); }
    catch (e) { return m; }
  }

  /** how often each category has been used — powers the smart category order */
  function categoryUsage() {
    var counts = {};
    Object.keys(state.data).forEach(function (m) {
      (state.data[m].expenses || []).forEach(function (e) {
        if (e.category) counts[e.category] = (counts[e.category] || 0) + 1;
      });
    });
    return counts;
  }

  /* ======================= 4. CALCULATIONS =============================== */

  function sum(arr, f) { return arr.reduce(function (a, x) { return a + (Number(f ? f(x) : x) || 0); }, 0); }
  var isVisa = function (e) { return e.method === "Visa"; };
  var isInsta = function (e) { return e.method === "Insta"; };
  var isCashLike = function (e) { return e.method !== "Visa"; };     // Cash + INSTAPAY

  function methodBreakdown(list) {
    var o = { Visa: 0, Cash: 0, Insta: 0 };
    list.forEach(function (e) { o[e.method] = (o[e.method] || 0) + (Number(e.amount) || 0); });
    return o;
  }

  function calc() {
    var md = monthData();

    /* --- income --------------------------------------------------------- */
    var budget = sum(md.budgets, function (b) { return b.amount; });
    var deposits = sum(WalletLedger.depositEntries(md), function (d) { return d.amount; });
    var cashInTotal = sum(md.cashins, function (x) { return x.amount; });
    var cashInByChannel = { instapay: 0, visa: 0 };
    md.cashins.forEach(function (x) {
      cashInByChannel[x.channel === "visa" ? "visa" : "instapay"] += Number(x.amount) || 0;
    });

    var realExpenses = md.expenses.filter(function (e) { return !e.forOther; });
    var forOtherList = md.expenses.filter(function (e) { return e.forOther; });
    var cashRealExpenses = realExpenses.filter(isCashLike);

    /* Each INSTAPAY expense is an automatic ATM withdrawal: added to the budget
       and to its pocket, so it nets to zero on money-left and on that pocket. */
    var instaExp = realExpenses.filter(isInsta);
    var instaAutoTotal = sum(instaExp, function (e) { return e.amount; });
    var instaAutoByPocket = {};
    POCKETS().forEach(function (p) {
      instaAutoByPocket[p] = sum(instaExp.filter(function (e) { return e.pocket === p; }), function (e) { return e.amount; });
    });

    var income = budget + deposits + cashInTotal + instaAutoTotal;
    var totalCashSpent = sum(cashRealExpenses, function (e) { return e.amount; });

    /* --- pockets (cash only) -------------------------------------------- */
    var pockets = {};
    POCKETS().forEach(function (p) {
      var manualAlloc = WalletLedger.manualCents(md, p) / 100;
      var instaAuto = instaAutoByPocket[p] || 0;
      var alloc = manualAlloc + instaAuto;
      var inP = realExpenses.filter(function (e) { return e.pocket === p; });
      var cashSpent = sum(inP.filter(isCashLike), function (e) { return e.amount; });
      var visaSpent = sum(inP.filter(isVisa), function (e) { return e.amount; });
      pockets[p] = {
        alloc: alloc, manualAlloc: manualAlloc, instaAuto: instaAuto,
        spent: cashSpent, left: (WalletLedger.moneyCents(alloc) - WalletLedger.moneyCents(cashSpent)) / 100,
        visaSpent: visaSpent, totalExpense: cashSpent + visaSpent
      };
    });
    var allocated = POCKETS().reduce(function (a, p) { return a + pockets[p].alloc; }, 0);

    /* --- VISA credit line ----------------------------------------------- */
    var visaAll = md.expenses.filter(isVisa);                 // includes pay-for-others
    var visaSpentAll = sum(visaAll, function (e) { return e.amount; });
    var visaByPayer = {}, visaCountByPayer = {};
    PAYERS().forEach(function (n) {
      var l = visaAll.filter(function (e) { return e.payer === n; });
      visaByPayer[n] = sum(l, function (e) { return e.amount; });
      visaCountByPayer[n] = l.length;
    });
    var strays = visaAll.filter(function (e) { return PAYERS().indexOf(e.payer) < 0; });
    if (strays.length) {
      visaByPayer.other = sum(strays, function (e) { return e.amount; });
      visaCountByPayer.other = strays.length;
    }

    /* installments: whole value off the limit now, restored monthly */
    var cm = state.month;
    var instRows = (state.visaInstallments || [])
      .filter(function (x) { return !x.startMonth || x.startMonth <= cm; })
      .map(function (x) {
        var months = Math.max(1, Number(x.months) || 1);
        var total = Number(x.total) || 0;
        var monthly = total / months;
        var elapsed = Math.max(0, monthsBetween(x.startMonth || cm, cm));
        var outstanding = elapsed >= months ? 0 : Math.max(0, total - monthly * elapsed);
        return {
          rec: x, total: total, months: months, monthly: monthly,
          elapsed: Math.min(elapsed, months), outstanding: outstanding, paid: total - outstanding
        };
      });
    var installmentOutstanding = sum(instRows, function (r) { return r.outstanding; });
    var installmentMonthlyDue = sum(instRows.filter(function (r) { return r.outstanding > 0; }), function (r) { return r.monthly; });
    instRows.forEach(function (r) {
      var n = r.rec.payer;
      if (n && PAYERS().indexOf(n) >= 0) {
        visaByPayer[n] = (visaByPayer[n] || 0) + r.outstanding;
        visaCountByPayer[n] = (visaCountByPayer[n] || 0) + 1;
      }
    });

    /* refunds / cashback — negative amounts free the limit back up */
    var refundRows = (state.visaRefunds || []).filter(function (x) { return !x.month || x.month <= cm; });
    var refundSum = sum(refundRows, function (x) { return x.amount; });

    var visaNetUsed = visaSpentAll + installmentOutstanding + refundSum;
    var visaLimit = Number(state.visaLimit) || 0;

    var owedList = md.expenses.filter(function (e) { return e.forOther && !e.collected; });

    return {
      md: md, monthlyCashIn: WalletLedger.monthlyCashIn(md), monthlySpending: WalletLedger.monthlySpending(md),
      budget: budget, deposits: deposits,
      cashInTotal: cashInTotal, cashInByChannel: cashInByChannel,
      instaAutoTotal: instaAutoTotal, instaAutoByPocket: instaAutoByPocket,
      baseIncome: budget + deposits + cashInTotal, income: income,
      totalCashSpent: totalCashSpent, totalSpent: totalCashSpent,
      totalLeft: income - totalCashSpent,
      totalExpensesReal: sum(realExpenses, function (e) { return e.amount; }),
      totalExpensesAll: sum(md.expenses, function (e) { return e.amount; }),
      pockets: pockets, allocated: allocated, unallocated: (WalletLedger.moneyCents(income) - WalletLedger.moneyCents(allocated)) / 100,

      visaLimit: visaLimit, visaSpent: visaSpentAll,
      visaNetUsed: visaNetUsed, visaLeft: visaLimit - visaNetUsed,
      visaInstallmentRows: instRows,
      visaInstallmentOutstanding: installmentOutstanding,
      visaInstallmentMonthlyDue: installmentMonthlyDue,
      visaRefundRows: refundRows, visaRefundSum: refundSum,
      visaByPayer: visaByPayer, visaCountByPayer: visaCountByPayer, visaCount: visaAll.length,

      owed: sum(owedList, function (e) { return e.amount; }),
      forOtherTotal: sum(forOtherList, function (e) { return e.amount; }),
      forOtherCount: forOtherList.length,
      cashAll: sum(md.expenses.filter(isCashLike), function (e) { return e.amount; }),
      byMethod: methodBreakdown(realExpenses),
      byMethodForOther: methodBreakdown(forOtherList),
      byMethodAll: methodBreakdown(md.expenses),
      paidAll: sum(md.expenses, function (e) { return e.amount; })
    };
  }

  function methodLabel(m) { return m === "Insta" ? "INSTAPAY" : m; }
  function fmt(n) {
    n = Number(n) || 0;
    var s = Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (n < 0 ? "-" : "") + s + " " + state.currency;
  }

  /* ======================= 5. DOM KIT ==================================== */

  var $ = function (id) { return document.getElementById(id); };

  /** h("div", {cls,text,html,on,attr,style}, ...children) */
  function h(tag, o) {
    var e = document.createElement(tag);
    o = o || {};
    if (o.cls) e.className = o.cls;
    if (o.text != null) e.textContent = o.text;
    if (o.html != null) e.innerHTML = o.html;
    if (o.style) e.style.cssText = o.style;
    if (o.attr) Object.keys(o.attr).forEach(function (k) { e.setAttribute(k, o.attr[k]); });
    if (o.on) Object.keys(o.on).forEach(function (k) { e.addEventListener(k, o.on[k]); });
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c == null || c === false || c === "") continue;
      if (Array.isArray(c)) c.forEach(function (x) { if (x) e.appendChild(x); });
      else e.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    }
    return e;
  }

  function card(title, cls) {
    var d = h("div", { cls: "card" + (cls ? " " + cls : "") });
    if (title) d.appendChild(h("h4", { text: title }));
    return d;
  }
  function row(k, v, cls) {
    return h("div", { cls: "row" + (cls ? " " + cls : "") },
      h("span", { cls: "k", text: k }),
      h("span", { cls: "v", text: typeof v === "number" ? fmt(v) : v }));
  }
  function rows(parent, list) {
    list.forEach(function (r) { if (r) parent.appendChild(row(r[0], r[1], r[2])); });
    return parent;
  }
  function btn(label, cls, onClick) {
    return h("button", { cls: "btn " + (cls || "ghost"), text: label, attr: { type: "button" }, on: { click: onClick } });
  }
  function bar(pct, over, slim) {
    var b = h("div", { cls: "bar" + (over ? " over" : "") + (slim ? " slim" : "") });
    var i = h("i");
    i.style.width = Math.max(0, Math.min(100, pct || 0)) + "%";
    b.appendChild(i);
    return b;
  }
  function emptyBox(text) { return h("div", { cls: "empty", text: text }); }
  function secTitle(text, sub) {
    return h("div", { cls: "sec-title" },
      h("span", { text: text }),
      sub ? h("span", { cls: "sc", text: sub }) : null);
  }
  function methodTag(m) {
    var cls = m === "Visa" ? "visa" : m === "Cash" ? "cash" : "insta";
    return h("span", { cls: "tagm " + cls, text: methodLabel(m) });
  }

  function toast(msg, undoFn) {
    var t = $("toast");
    t.innerHTML = "";
    t.appendChild(document.createTextNode(msg));
    if (undoFn) {
      t.appendChild(h("button", { text: "Undo", on: { click: function () { t.classList.add("hidden"); undoFn(); } } }));
    }
    t.classList.remove("hidden");
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.classList.add("hidden"); }, undoFn ? 5200 : 2600);
  }

  var VISA_IMG = '<img src="pm-visa.png" alt="VISA" style="height:100%">';
  var INSTAPAY_SVG =
    '<svg viewBox="0 0 340 64" xmlns="http://www.w3.org/2000/svg" style="display:block;width:100%">' +
    '<g font-family="Arial Black, Arial Narrow, Arial, sans-serif" font-weight="900" font-style="italic" font-size="52" letter-spacing="-1">' +
    '<text x="2" y="49" fill="#4b2478">INSTA</text>' +
    '<text x="224" y="49" fill="#8a5bb0">PAY</text></g>' +
    '<path d="M178 8 L204 32 L178 56 L192 56 L218 32 L192 8 Z" fill="#f5926e"/>' +
    '<path d="M196 8 L222 32 L196 56 L210 56 L236 32 L210 8 Z" fill="#ec6a2b"/></svg>';

  function brandLogo(kind, width) {
    var s = h("span", { style: "display:inline-block;line-height:0;width:" + width + "px" });
    s.innerHTML = kind === "visa"
      ? '<img src="pm-visa.png" alt="VISA" style="width:100%;display:block">'
      : INSTAPAY_SVG;
    return s;
  }

  /* ======================= 6. THEME + CHROME ============================= */

  function applyTheme() {
    var t = THEMES[state.theme] ? state.theme : "green";
    if (t === "green") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", t);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", THEMES[t].meta);
  }

  function buildThemeRow() {
    var rowEl = $("themeRow");
    if (!rowEl) return;
    rowEl.innerHTML = "";
    Object.keys(THEMES).forEach(function (k) {
      var b = h("button", {
        cls: "theme-swatch" + (state.theme === k ? " on" : ""),
        attr: { type: "button", title: THEMES[k].name, "aria-label": THEMES[k].name },
        on: {
          click: function () {
            state.theme = k; save(); applyTheme(); buildThemeRow(); render();
            toast(THEMES[k].name + " theme");
          }
        }
      });
      b.style.background = THEMES[k].swatch;
      rowEl.appendChild(b);
    });
  }

  function pocketForScreen(s) {
    if (s === "home") return "Home";
    var m = /^u(\d+)$/.exec(s);
    if (m) { var u = users()[+m[1]]; return u ? u.name : null; }
    return null;
  }
  function screenTitle() {
    if (SCREEN_TITLES[currentScreen]) return SCREEN_TITLES[currentScreen];
    var p = pocketForScreen(currentScreen);
    return p ? p + "'s Pocket" : "MA7FAZTY";
  }

  function buildBottomNav() {
    var nav = $("bottomnav");
    nav.innerHTML = "";
    var items = [{ s: "left", ico: "💰", label: "Money" }];
    users().forEach(function (u, i) { items.push({ s: "u" + i, ico: sexIcon(u.name), label: u.name }); });
    items.push({ s: "home", ico: "🏠", label: "Home" });
    items.push({ s: "visa", ico: "💳", label: "VISA" });
    items.forEach(function (it) {
      nav.appendChild(h("button", {
        cls: "nav-item" + (it.s === currentScreen ? " active" : ""),
        html: '<span class="nav-ico">' + it.ico + '</span><span>' + it.label + "</span>",
        on: { click: function () { go(it.s); } }
      }));
    });
  }

  function go(screen) {
    currentScreen = screen;
    closeDrawer();
    render();
    window.scrollTo(0, 0);
  }
  function openDrawer() { $("drawer").classList.remove("hidden"); $("drawerOverlay").classList.remove("hidden"); }
  function closeDrawer() { $("drawer").classList.add("hidden"); $("drawerOverlay").classList.add("hidden"); }

  /* ======================= 7. RENDER ===================================== */

  function render() {
    var setupMode = !state.setup.done;
    if (setupMode) currentScreen = "setup";

    ["fab", "bottomnav", "menuBtn", "exportBtnTop", "monthBar"].forEach(function (k) {
      $(k).classList.toggle("hidden", setupMode);
    });

    $("monthPicker").value = state.month;
    $("currencyInput").value = state.currency;
    $("monthLabel").textContent = monthName(state.month);
    $("screenTitle").textContent = setupMode ? "Welcome" : screenTitle();
    $("drawerSub").textContent = monthName(state.month) + " · " + state.currency;
    if (!setupMode) buildBottomNav();

    var main = $("main");
    main.innerHTML = "";

    if (currentScreen === "setup") { screenSetup(main); return; }

    var c = calc();
    var pocket = pocketForScreen(currentScreen);
    if (pocket) { screenPocket(main, c, pocket); return; }

    ({
      left: screenLeft, budget: screenBudget, others: screenOthers,
      cashin: screenCashin, visa: screenVisa, visaSettings: screenVisaSettings, categories: screenCategories,
      entries: screenEntries, sheets: screenGoogleSheets, sync: screenSync, import: screenImport
    }[currentScreen] || screenLeft)(main, c);
  }

  /* ---------------------- Money Left (dashboard) ------------------------ */

  function screenLeft(main, c) {
    /* sync strip */
    var ok = syncCfgOk() && !SYNC.lastErr && navigator.onLine;
    main.appendChild(h("div", {
      cls: "sync-strip", on: { click: function () { go("sync"); } }
    },
      h("span", { cls: "sync-dot" + (syncCfgOk() ? (ok ? " ok" : " bad") : "") }),
      h("span", { text: syncStatusText() })));

    /* hero */
    var hero = card("Money left this month (cash)", "accent");
    hero.appendChild(h("div", { cls: "big-num", text: fmt(c.totalLeft) }));
    var usedPct = c.income > 0 ? (c.totalCashSpent / c.income) * 100 : 0;
    hero.appendChild(h("div", { cls: "sub-num", text: fmt(c.totalCashSpent) + " of " + fmt(c.income) + " used" }));
    hero.appendChild(bar(usedPct, c.totalLeft < 0));
    main.appendChild(hero);

    /* quick stats */
    var stats = h("div", { cls: "stats" });
    [["Income", c.income], ["Cash spent", c.totalCashSpent], ["On VISA", c.visaSpent]].forEach(function (s) {
      stats.appendChild(h("div", { cls: "stat" },
        h("div", { cls: "sv", text: fmt(s[1]) }),
        h("div", { cls: "sk", text: s[0] })));
    });
    main.appendChild(stats);

    /* income breakdown */
    var top = card("Where the money came from");
    var incomeRows = [["Earlier money (retained)",c.budget],
      ["Total cash-in",WalletLedger.monthlyCashIn(c.md).totalCashIn],
      ["Total Cash-out",-WalletLedger.monthlySpending(c.md).cashOut],
      ["Money in House",c.unallocated]];
    rows(top, incomeRows);
    top.appendChild(row("Home expenses", -WalletLedger.monthlySpending(c.md).total, "row-hl"));
    top.appendChild(row("All expenses",-c.monthlySpending.complete));
    main.appendChild(top);

    /* pockets */
    main.appendChild(secTitle("Pockets", "cash only — VISA is separate"));
    var grid = h("div", { cls: "pocket-grid" });
    POCKETS().forEach(function (p, i) {
      grid.appendChild(pocketTile(p, c.pockets[p], i));
    });
    grid.appendChild(h("div", { cls: "pocket-tile" },
      h("div", { cls: "name" }, h("span", { text: "📊" }), h("span", { text: "All pockets" })),
      h("div", { cls: "left" + (c.totalLeft < 0 ? " neg" : ""), text: fmt(c.totalLeft) }),
      h("div", { cls: "sub", text: "income " + fmt(c.income) })));
    main.appendChild(grid);

    /* VISA summary */
    var vc = card("VISA — credit, not from cash");
    var vRows = [["Credit limit", c.visaLimit], ["Purchases this month", -c.visaSpent]];
    if (c.visaInstallmentOutstanding) vRows.push(["Installments outstanding", -c.visaInstallmentOutstanding]);
    if (c.visaRefundSum) vRows.push([c.visaRefundSum < 0 ? "Refunds / cashback" : "Extra charges", -c.visaRefundSum]);
    rows(vc, vRows);
    vc.appendChild(row("Limit left", fmt(c.visaLeft), c.visaLeft < 0 ? "" : ""));
    if (c.visaLimit > 0) vc.appendChild(bar((c.visaNetUsed / c.visaLimit) * 100, c.visaLeft < 0, true));
    vc.appendChild(btn("Open VISA tab", "soft block", function () { go("visa"); }));
    main.appendChild(vc);

    /* expenses by type */
    var mb = card("Total expenses by type");
    mb.appendChild(h("p",{cls:"hint",text:"Home expenses excludes Convenience items. All expenses includes them. Cash, Instapay and Visa below show normal expenses; Visa excludes payments for other people."}));
    var spending=WalletLedger.monthlySpending(c.md);
    rows(mb,[["Cash",spending.cash],["Instapay",spending.instapay],["Visa",spending.visa],["Home expenses",spending.total],["Convenience",spending.convenience],["All expenses",spending.complete]]);
    main.appendChild(mb);

    /* owed */
    if (c.forOtherCount > 0) {
      var o = card("Paid for others — to collect");
      o.appendChild(h("div", { cls: "big-num sm warn", text: fmt(c.owed) }));
      o.appendChild(h("div", { cls: "sub-num", text: c.forOtherCount + " record" + (c.forOtherCount === 1 ? "" : "s") }));
      o.appendChild(btn("View list", "soft block", function () { go("others"); }));
      main.appendChild(o);
    }

    main.appendChild(btn("+ Add expense", "primary block", function () { openExpense(); }));
  }

  function pocketTile(name, p, idx) {
    var pct = p.alloc > 0 ? (p.spent / p.alloc) * 100 : (p.spent > 0 ? 100 : 0);
    var screen = name === "Home" ? "home" : "u" + idx;
    return h("button", {
      cls: "pocket-tile", attr: { type: "button" },
      on: { click: function () { go(screen); } }
    },
      h("div", { cls: "name" }, h("span", { text: sexIcon(name) }), h("span", { text: name })),
      h("div", { cls: "left" + (p.left < 0 ? " neg" : ""), text: fmt(p.left) }),
      h("div", { cls: "sub", text: "of " + fmt(p.alloc) + " · cash " + fmt(p.spent) + (p.visaSpent ? " · Visa " + fmt(p.visaSpent) : "") }),
      bar(pct, p.left < 0));
  }

  /* ---------------------- Pocket screen --------------------------------- */

  function screenPocket(main, c, name) {
    var p = c.pockets[name];

    var hero = card(name + " — money left (cash only)", "accent");
    hero.appendChild(h("div", { cls: "big-num", text: fmt(p.left) }));
    hero.appendChild(h("div", { cls: "sub-num", text: fmt(p.spent) + " of " + fmt(p.alloc) + " spent" }));
    hero.appendChild(bar(p.alloc > 0 ? (p.spent / p.alloc) * 100 : (p.spent > 0 ? 100 : 0), p.left < 0));
    main.appendChild(hero);

    var det = card("Breakdown");
    var cashPart=p.manualAlloc.toLocaleString(undefined,{useGrouping:false,maximumFractionDigits:2});
    var instaPart=p.instaAuto.toLocaleString(undefined,{useGrouping:false,maximumFractionDigits:2});
    var r=[["Money in",p.alloc],["Cash-in info (cash/instapay)","("+cashPart+"/"+instaPart+")"],
      ["Cash spent (Cash + INSTAPAY)",-p.spent],["Paid by visa",-p.visaSpent]];
    rows(det,r);det.appendChild(row("Total expenses",-p.totalExpense,"row-hl"));
    main.appendChild(det);

    var all = c.md.expenses
      .filter(function (e) { return e.pocket === name && !e.forOther; })
      .sort(function (a, b) { return (b.date || "").localeCompare(a.date || ""); });
    var cashList = all.filter(isCashLike);
    var visaList = all.filter(isVisa);

    main.appendChild(secTitle("Cash expenses", cashList.length + " item" + (cashList.length === 1 ? "" : "s")));
    if (!cashList.length) main.appendChild(emptyBox("No cash expenses in this pocket yet."));
    cashList.forEach(function (e) { main.appendChild(expenseItem(e)); });

    if (visaList.length) {
      main.appendChild(secTitle("Paid on VISA", visaList.length + " item" + (visaList.length === 1 ? "" : "s")));
      visaList.forEach(function (e) { main.appendChild(expenseItem(e)); });
    }

    main.appendChild(btn("+ Add expense to " + name, "primary block", function () { openExpense(null, false, name); }));
  }

  /* ---------------------- Expense list item ----------------------------- */

  function expenseItem(e) {
    var meta=[e.date,e.forOther?"":e.pocket,(e.payer && e.payer!==e.pocket)?e.payer:"",e.note].filter(Boolean).join(" · ");
    var title=h("div",{cls:"li-cat"});
    title.appendChild(document.createTextNode(e.category+(e.forOther?" · for "+(e.otherName || "other"):"")));
    title.appendChild(methodTag(e.method));
    if(WalletLedger.isConvenience(e))title.appendChild(h("span",{cls:"tagm convenience-tag",text:"Convenience"}));
    var item=h("div",{cls:"list-item",attr:{"data-expense-id":e.id}},
      h("div",{cls:"li-main"},title,h("div",{cls:"li-meta",text:meta})),
      h("div",{cls:"li-right"},
        h("div",{cls:"li-amt",text:fmt(e.amount)}),
        h("div",{cls:"li-actions"},
          h("button",{cls:"mini-btn",text:"Edit",on:{click:function(){openExpense(e.id);}}}),
          h("button",{cls:"mini-btn",text:"Repeat",on:{click:function(){repeatExpense(e);}}}),
          h("button",{cls:"mini-btn danger",text:"Del",on:{click:function(){deleteExpense(e);}}}))));
    if(currentScreen==="home" && e.pocket==="Home" && !e.forOther){
      var marked=WalletLedger.isConvenience(e);
      item.querySelector(".li-right").appendChild(h("button",{
        cls:"mini-btn convenience-toggle"+(marked?" selected":""),text:marked?"✓ Convenience":"Convenience",
        attr:{type:"button","aria-pressed":String(marked),"aria-label":"Convenience for "+e.category,
          title:marked?"Return to normal expenses":"Exclude from Home expenses"},
        on:{click:function(){
          // Re-read the record after live updates rather than toggling a stale snapshot.
          var current=monthData().expenses.find(function(x){return x.id===e.id;});
          if(!current || current.pocket!=="Home" || current.forOther){toast("This Home expense no longer exists");return;}
          var enabled=!WalletLedger.isConvenience(current);
          if(WalletLedger.setConvenience(monthData(),e.id,enabled,Date.now()))commit(enabled?"Marked Convenience":"Returned to normal expenses");
        }}
      }));
    }
    return item;
  }


  function deleteExpense(e) {
    var snap = JSON.parse(JSON.stringify(e));
    var md = monthData();
    md.expenses = md.expenses.filter(function (x) { return x.id !== e.id; });
    tombstone(e.id, "expense", state.month);
    commit("Expense deleted", function () {
      delete state.tomb[snap.id];
      snap.updatedAt = Date.now();
      monthData().expenses.push(snap);
      commit("Restored");
    });
  }

  function repeatExpense(e) {
    var copy = JSON.parse(JSON.stringify(e));
    copy.id = uid();
    copy.date = today();
    copy.collected = false;delete copy.collectionDestination;delete copy.collectionDate;
    copy.updatedAt = Date.now();
    monthData().expenses.push(copy);
    commit("Repeated " + fmt(copy.amount) + " · " + copy.category, function () {
      monthData().expenses = monthData().expenses.filter(function (x) { return x.id !== copy.id; });
      commit("Undone");
    });
  }

  /* ---------------------- Budget & Allocation --------------------------- */

  function screenBudget(main, c) {
    var md = c.md;
    var addCard = card("Add money to " + monthShort(state.month));
    addCard.appendChild(h("p", { cls: "hint", text: "Record money actually added to this month. Then distribute it to Person 1, Person 2 or Home." }));
    var f = h("form");
    f.innerHTML = '<label>Amount<input type="number" step="0.01" min="0" id="bAmount" inputmode="decimal" required></label>' +
      '<label>Source<select id="bSource"><option>Bank withdrawal</option><option>INSTAPAY</option><option>Cash in</option><option>Salary</option><option>Other</option></select></label>' +
      '<label>Date<input type="date" id="bDate" required></label>' +
      '<label>Note (optional)<input type="text" id="bNote"></label>';
    f.appendChild(h("button", { cls: "btn primary block", text: "Add money", attr: { type: "submit" } }));
    f.onsubmit = function(ev) {
      ev.preventDefault();var cents;
      try { cents=WalletLedger.parseCents($("bAmount").value); } catch(e) { toast(e.message);return; }
      if(cents<=0){toast("Enter a positive amount");return;}
      monthData().deposits.push({id:uid(),amount:cents/100,source:$("bSource").value,date:$("bDate").value || today(),note:$("bNote").value.trim(),updatedAt:Date.now()});
      commit("Added money " + fmt(cents/100));
    };
    addCard.appendChild(f);main.appendChild(addCard);$("bDate").value=today();
    var tot=card("This month's money");
    rows(tot,[["Add money",c.monthlyCashIn.addedMoney],["Cash-in (INSTAPAY)",c.monthlyCashIn.instapay],["Total cash-in",c.monthlyCashIn.totalCashIn],["Allocated to pockets",c.allocated],["Unallocated",c.unallocated]]);
    tot.appendChild(h("p",{cls:"hint",text:"The InstaPay total updates automatically from this month's paid items. Unallocated shows available cash to distribute."}));
    main.appendChild(tot);
    var alloc=card("Distribute budget to pockets");
    alloc.appendChild(h("p",{cls:"hint",text:"Enter an amount to ADD, or a negative amount to take it back. Each entry changes the running balance; it does not replace it."}));
    alloc.appendChild(row("Unallocated",c.unallocated,"row-hl"));
    POCKETS().forEach(function(p,i){
      var form=h("form",{cls:"allocation-form"}),label=h("label",{text:p});
      var inp=h("input",{attr:{type:"text",inputmode:"text",placeholder:"+500 or -200",id:"allocationDelta"+i,autocomplete:"off","aria-label":"Amount to add or deduct for "+p}});
      label.appendChild(inp);form.appendChild(label);
      form.appendChild(h("div",{cls:"allocation-balance",text:"Cash balance: "+fmt(c.pockets[p].left)}));
      form.appendChild(h("p",{cls:"hint",text:"Allocated total: "+fmt(c.pockets[p].manualAlloc)+(c.pockets[p].spent?" · Spent: "+fmt(c.pockets[p].spent):"")}));
      form.appendChild(h("button",{cls:"btn soft block",text:"Apply amount",attr:{type:"submit"}}));
      form.onsubmit=function(ev){ev.preventDefault();try{
        var rec=WalletLedger.move(monthData(),p,inp.value,uid(),Date.now());
        if(rec){inp.value="";commit((rec.centDelta>0?"Added ":"Deducted ")+fmt(Math.abs(rec.centDelta)/100)+" · "+p);}
      }catch(e){toast(e.message);}};
      alloc.appendChild(form);
    });main.appendChild(alloc);

    /* entries */
    var entries = md.budgets.map(function (b) { return { t: "Earlier money", rec: b, kind: "budgets" }; })
      .concat(WalletLedger.depositEntries(md).map(function(d){return {t:d.source || "Added money",rec:d,kind:d.collectionExpenseId?"collection":"deposits"};}))
      .sort(function (a, b) { return (b.rec.date || "").localeCompare(a.rec.date || ""); });

    main.appendChild(secTitle("Entries", entries.length + " item" + (entries.length === 1 ? "" : "s")));
    if (!entries.length) main.appendChild(emptyBox("No budget or added money yet."));
    entries.forEach(function (x) {
      main.appendChild(h("div", { cls: "list-item" },
        h("div", { cls: "li-main" },
          h("div", { cls: "li-cat", text: x.t }),
          h("div", { cls: "li-meta", text: [x.rec.date, x.rec.note].filter(Boolean).join(" · ") })),
        h("div", { cls: "li-right" },
          h("div", { cls: "li-amt", text: fmt(x.rec.amount) }),
          h("div", { cls: "li-actions" },
            h("button", {
              cls: "mini-btn danger", text: x.kind === "collection" ? "Undo" : "Del", on: {
                click: function () {
                  if(x.kind === "collection"){
                    if(WalletLedger.undoCollection(monthData(),x.rec.collectionExpenseId,Date.now()))commit("Collection undone");
                    return;
                  }
                  var snap = JSON.parse(JSON.stringify(x.rec)), kind = x.kind;
                  var m = monthData();
                  m[kind] = m[kind].filter(function (y) { return y.id !== x.rec.id; });
                  tombstone(x.rec.id, kind.slice(0, -1), state.month);
                  commit("Deleted", function () {
                    delete state.tomb[snap.id];
                    snap.updatedAt = Date.now();
                    monthData()[kind].push(snap);
                    commit("Restored");
                  });
                }
              }
            })))));
    });

    /* new month */
    var nm = card("Start a new month");
    nm.appendChild(h("p", { cls: "hint", text:
      "Clear " + monthName(state.month) + " (budget, added money, expenses, pocket split) or just move to the next month. " +
      "Categories, VISA data and other months are kept." }));
    nm.appendChild(btn("Clear " + monthShort(state.month), "danger block", clearMonth));
    nm.appendChild(btn("Go to " + monthShort(nextMonth(state.month)) + " (starts empty)", "ghost block", function () {
      state.month = nextMonth(state.month);
      save(); go("budget");
    }));
    main.appendChild(nm);
  }

  function clearMonth() {
    var m = state.month;
    if (!confirm("Clear everything in " + monthName(m) + "?\n\nBudget, added money, cash-in, expenses and the pocket split will be removed. This cannot be undone.")) return;
    var md = monthData();
    ["budgets", "deposits", "expenses", "cashins", "allocationMoves"].forEach(function (k) {
      md[k].forEach(function (x) { tombstone(x.id, k === "allocationMoves" ? "allocmove" : k.slice(0, -1), m); });
      md[k] = [];
    });
    md.allocations = emptyAlloc();
    md.allocUpdatedAt = Date.now();
    commit(monthShort(m) + " cleared — enter the new budget");
  }

  /* ---------------------- Cash-in --------------------------------------- */

  function screenCashin(main, c) {
    if (!screenCashin._ch) screenCashin._ch = "instapay";
    var ch = screenCashin._ch;

    var cd = card("Cash-in — adds to the budget");
    cd.appendChild(h("p", { cls: "hint", text: "Money you bring in (like an ATM withdrawal). It is added to Total income for the month." }));
    var seg = h("div", { cls: "seg" });
    [["instapay", "INSTAPAY"], ["visa", "VISA"]].forEach(function (o) {
      seg.appendChild(h("button", {
        cls: ch === o[0] ? "on" : "", text: o[1], attr: { type: "button" },
        on: { click: function () { screenCashin._ch = o[0]; render(); } }
      }));
    });
    cd.appendChild(seg);

    var f = h("form");
    f.innerHTML =
      '<label>Amount<input type="number" step="0.01" min="0" id="ciAmount" inputmode="decimal" required></label>' +
      '<label>Date<input type="date" id="ciDate" required></label>' +
      '<label>Note (optional)<input type="text" id="ciNote"></label>';
    f.appendChild(h("button", { cls: "btn primary block", attr: { type: "submit" }, text: "Add " + (ch === "visa" ? "VISA" : "INSTAPAY") + " cash-in" }));
    f.onsubmit = function (ev) {
      ev.preventDefault();
      var a = parseFloat($("ciAmount").value);
      if (!(a > 0)) { toast("Enter a valid amount"); return; }
      monthData().cashins.push({
        id: uid(), amount: a, channel: ch, date: $("ciDate").value || today(),
        note: $("ciNote").value.trim(), updatedAt: Date.now()
      });
      commit("Cash-in " + fmt(a) + " added to budget");
    };
    cd.appendChild(f);
    main.appendChild(cd);
    $("ciDate").value = today();

    var tot = card("Cash-in this month");
    rows(tot, [
      ["INSTAPAY", c.cashInByChannel.instapay],
      ["VISA", c.cashInByChannel.visa],
      ["Total added to budget", c.cashInTotal]
    ]);
    main.appendChild(tot);

    var list = c.md.cashins.slice().sort(function (a, b) { return (b.date || "").localeCompare(a.date || ""); });
    main.appendChild(secTitle("Cash-in entries", list.length + " item" + (list.length === 1 ? "" : "s")));
    if (!list.length) main.appendChild(emptyBox("No cash-in recorded yet."));
    list.forEach(function (x) {
      main.appendChild(h("div", { cls: "list-item" },
        h("div", { cls: "li-main" },
          h("div", { cls: "li-cat", text: (x.channel === "visa" ? "VISA" : "INSTAPAY") + " cash-in" }),
          h("div", { cls: "li-meta", text: [x.date, x.note].filter(Boolean).join(" · ") })),
        h("div", { cls: "li-right" },
          h("div", { cls: "li-amt pos", text: "+" + fmt(x.amount) }),
          h("div", { cls: "li-actions" },
            h("button", {
              cls: "mini-btn danger", text: "Del", on: {
                click: function () {
                  var snap = JSON.parse(JSON.stringify(x));
                  monthData().cashins = monthData().cashins.filter(function (y) { return y.id !== x.id; });
                  tombstone(x.id, "cashin", state.month);
                  commit("Deleted", function () {
                    delete state.tomb[snap.id];
                    snap.updatedAt = Date.now();
                    monthData().cashins.push(snap);
                    commit("Restored");
                  });
                }
              }
            })))));
    });
  }

  /* ---------------------- VISA ------------------------------------------ */

  function screenVisaSettings(main, c) {
    /* header + limit */
    var head = card();
    head.appendChild(h("h4", null));
    head.firstChild.appendChild(brandLogo("visa", 96));
    head.appendChild(h("p", { cls: "hint", text: "VISA is a credit line. Card spending does not come out of the cash pockets — it builds up here against your limit." }));
    var lf = h("form");
    lf.innerHTML = '<label>Credit limit (enter manually)<input type="number" step="0.01" min="0" id="vlAmount" inputmode="decimal"></label>';
    lf.appendChild(h("button", { cls: "btn primary block", text: "Save limit", attr: { type: "submit" } }));
    lf.onsubmit = function (ev) {
      ev.preventDefault();
      state.visaLimit = parseFloat($("vlAmount").value) || 0;
      state.visaLimitUpdatedAt = Date.now();
      commit("VISA limit saved");
    };
    head.appendChild(lf);
    main.appendChild(head);
    $("vlAmount").value = state.visaLimit || "";

    /* limit left */
    var bal = card("VISA limit left", "accent");
    bal.appendChild(h("div", { cls: "big-num", text: fmt(c.visaLeft) }));
    bal.appendChild(h("div", { cls: "sub-num", text: fmt(c.visaNetUsed) + " of " + fmt(c.visaLimit) + " used" }));
    bal.appendChild(bar(c.visaLimit > 0 ? (c.visaNetUsed / c.visaLimit) * 100 : (c.visaNetUsed > 0 ? 100 : 0), c.visaLeft < 0));
    var bRows = [["Credit limit", c.visaLimit], ["Purchases (this month)", -c.visaSpent]];
    if (c.visaInstallmentOutstanding) bRows.push(["Installments outstanding", -c.visaInstallmentOutstanding]);
    if (c.visaRefundSum) bRows.push([c.visaRefundSum < 0 ? "Refunds / cashback" : "Extra charges", -c.visaRefundSum]);
    rows(bal, bRows);
    main.appendChild(bal);

    if (c.visaInstallmentMonthlyDue) {
      var due = card("This month's installment payment");
      due.appendChild(h("div", { cls: "big-num sm", text: fmt(c.visaInstallmentMonthlyDue) }));
      due.appendChild(h("p", { cls: "hint", text: "The limit goes back up by this amount each month until every installment finishes." }));
      main.appendChild(due);
    }

    /* usage by person */
    var pe = card("VISA usage by person");
    var names = Object.keys(c.visaByPayer);
    var maxCount = Math.max.apply(null, names.map(function (n) { return c.visaCountByPayer[n] || 0; }).concat([1]));
    if (!names.length) pe.appendChild(emptyBox("No VISA transactions yet."));
    names.forEach(function (n) {
      var disp = n === "other" ? "Other / shared" : n;
      pe.appendChild(row(disp + " · " + (c.visaCountByPayer[n] || 0) + " tx", c.visaByPayer[n]));
      pe.appendChild(bar(((c.visaCountByPayer[n] || 0) / maxCount) * 100, false, true));
    });
    var pn = PAYERS();
    if (names.length && pn.length === 2) {
      var a = c.visaCountByPayer[pn[0]] || 0, b = c.visaCountByPayer[pn[1]] || 0;
      pe.appendChild(h("p", { cls: "hint", style: "margin-top:10px", text:
        "Transactions: " + pn[0] + " " + a + "  vs  " + pn[1] + " " + b +
        (a === b ? " — level" : "  ·  " + (a > b ? pn[0] : pn[1]) + " ahead by " + Math.abs(a - b)) }));
    }
    main.appendChild(pe);

    /* add installment */
    var ic = card("Add an installment");
    ic.appendChild(h("p", { cls: "hint", text: "The whole value comes off the limit now. Each month the limit is restored by (total ÷ months)." }));
    var iForm = h("form");
    iForm.innerHTML =
      '<div class="info-line" id="inMonthly">Single installment / month: <b>—</b></div>' +
      '<label>Total value<input type="number" step="0.01" min="0" id="inTotal" inputmode="decimal" required></label>' +
      '<label>Number of months<input type="number" step="1" min="1" id="inMonths" inputmode="numeric" required></label>' +
      '<label>Start month<input type="month" id="inStart"></label>' +
      '<label>Who bought it<select id="inPayer"><option value="">—</option>' +
      PAYERS().map(function (n) { return "<option>" + n + "</option>"; }).join("") + '</select></label>' +
      '<label>Note (optional)<input type="text" id="inNote"></label>';
    iForm.appendChild(h("button", { cls: "btn primary block", text: "Add installment", attr: { type: "submit" } }));
    iForm.onsubmit = function (ev) {
      ev.preventDefault();
      var t = parseFloat($("inTotal").value) || 0, m = parseInt($("inMonths").value, 10) || 0;
      if (!(t > 0) || !(m > 0)) { toast("Enter the total and the number of months"); return; }
      state.visaInstallments.push({
        id: uid(), total: t, months: m,
        startMonth: $("inStart").value || state.month,
        payer: $("inPayer").value || "", note: $("inNote").value.trim(), updatedAt: Date.now()
      });
      state.visaDataUpdatedAt = Date.now();
      commit("Installment added — " + fmt(t / m) + "/month");
    };
    ic.appendChild(iForm);
    main.appendChild(ic);
    $("inStart").value = state.month;
    var recalc = function () {
      var t = parseFloat($("inTotal").value) || 0, m = parseInt($("inMonths").value, 10) || 0;
      $("inMonthly").innerHTML = "Single installment / month: <b>" + (m > 0 && t > 0 ? fmt(t / m) : "—") + "</b>";
    };
    $("inTotal").oninput = recalc;
    $("inMonths").oninput = recalc;

    /* installment list */
    var inst = state.visaInstallments || [];
    if (inst.length) {
      main.appendChild(secTitle("Installments", inst.length + " active"));
      inst.slice().reverse().forEach(function (x) {
        var r = c.visaInstallmentRows.filter(function (rr) { return rr.rec.id === x.id; })[0];
        var monthly = x.months > 0 ? x.total / x.months : x.total;
        main.appendChild(h("div", { cls: "list-item" },
          h("div", { cls: "li-main" },
            h("div", { cls: "li-cat", text: fmt(x.total) + " ÷ " + x.months + " mo" }),
            h("div", { cls: "li-meta", text: [monthShort(x.startMonth), x.payer, x.note,
              r ? ("paid " + r.elapsed + "/" + x.months) : "starts later"].filter(Boolean).join(" · ") })),
          h("div", { cls: "li-right" },
            h("div", { cls: "li-amt", text: fmt(monthly) + "/mo" }),
            h("div", { cls: "li-meta", text: r ? ("left " + fmt(r.outstanding)) : "" }),
            h("div", { cls: "li-actions" },
              h("button", {
                cls: "mini-btn danger", text: "Del", on: {
                  click: function () {
                    var snap = JSON.parse(JSON.stringify(x));
                    state.visaInstallments = state.visaInstallments.filter(function (y) { return y.id !== x.id; });
                    state.visaDataUpdatedAt = Date.now();
                    commit("Installment removed", function () {
                      state.visaInstallments.push(snap);
                      state.visaDataUpdatedAt = Date.now();
                      commit("Restored");
                    });
                  }
                }
              })))));
      });
    }

    /* refunds */
    var rc = card("Refund / cashback");
    rc.appendChild(h("p", { cls: "hint", text: "Money coming back onto the card. Enter a negative amount to free up the limit (e.g. -200 for a 200 refund)." }));
    var rForm = h("form");
    rForm.innerHTML =
      '<input type="hidden" id="rfId">'+
      '<label>Amount — negative frees the limit<input type="number" step="0.01" id="rfAmount" inputmode="decimal" placeholder="-200" required></label>' +
      '<label>Month<input type="month" id="rfMonth"></label>' +
      '<label>Note (optional)<input type="text" id="rfNote"></label>';
    rForm.appendChild(h("button", { cls: "btn primary block", text: "Add", attr: { type: "submit", id:"rfSave" } }));
    var cancel=h("button",{cls:"btn ghost block hidden",text:"Cancel edit",attr:{type:"button",id:"rfCancel"},on:{click:render}});rForm.appendChild(cancel);
    rForm.onsubmit = function (ev) {
      ev.preventDefault();
      var a = parseFloat($("rfAmount").value);
      if (!a) { toast("Enter an amount"); return; }
      var editId=$("rfId").value,rec={id:editId || uid(),amount:a,month:$("rfMonth").value || state.month,note:$("rfNote").value.trim(),updatedAt:Date.now()};
      if(editId){var i=state.visaRefunds.findIndex(function(x){return x.id===editId;});if(i<0){toast("This adjustment no longer exists");return;}state.visaRefunds[i]=rec;}
      else state.visaRefunds.push(rec);
      state.visaDataUpdatedAt = Date.now();
      commit(a < 0 ? "Refund " + fmt(-a) + " added back to the limit" : "Extra charge " + fmt(a));
    };
    rc.appendChild(rForm);
    main.appendChild(rc);
    $("rfMonth").value = state.month;

    (state.visaRefunds || []).slice().reverse().forEach(function(x){main.appendChild(visaAdjustmentItem(x));});
  }


  function visaAdjustmentItem(x) {
    return h("div",{cls:"list-item",attr:{"data-visa-adjustment-id":x.id}},
      h("div",{cls:"li-main"},
        h("div",{cls:"li-cat",text:x.amount<0?"Refund / cashback":"Extra charge"}),
        h("div",{cls:"li-meta",text:[x.month?monthShort(x.month):"Month not recorded",x.note].filter(Boolean).join(" · ")})),
      h("div",{cls:"li-right"},
        h("div",{cls:"li-amt "+(x.amount<0?"pos":"neg"),text:(x.amount<0?"+":"-")+fmt(Math.abs(x.amount))}),
        h("div",{cls:"li-actions"},
          h("button",{cls:"mini-btn",text:"Edit",on:{click:function(){
            go("visaSettings");$("rfId").value=x.id;$("rfAmount").value=x.amount;$("rfMonth").value=x.month || state.month;$("rfNote").value=x.note || "";$("rfSave").textContent="Save adjustment";$("rfCancel").classList.remove("hidden");$("rfAmount").focus();
          }}}),
          h("button",{cls:"mini-btn danger",text:"Del",on:{click:function(){
            var snap=JSON.parse(JSON.stringify(x));
            state.visaRefunds=state.visaRefunds.filter(function(y){return y.id!==x.id;});state.visaDataUpdatedAt=Date.now();
            commit("Adjustment removed",function(){state.visaRefunds.push(snap);state.visaDataUpdatedAt=Date.now();commit("Restored");});
          }}}))));
  }

  function screenVisa(main,c) {
    var list=c.md.expenses.filter(isVisa).map(function(e){return {kind:"purchase",record:e,key:e.date || state.month};});
    (state.visaRefunds || []).filter(function(x){return !x.month || x.month===state.month;}).forEach(function(x){list.push({kind:"adjustment",record:x,key:x.month || state.month});});
    list.sort(function(a,b){return b.key.localeCompare(a.key) || (b.record.updatedAt || 0)-(a.record.updatedAt || 0);});
    main.appendChild(secTitle("VISA transactions",list.length+" this month"));
    if(!list.length)main.appendChild(emptyBox("No VISA transactions this month."));
    list.forEach(function(x){main.appendChild(x.kind==="purchase"?expenseItem(x.record):visaAdjustmentItem(x.record));});
  }


  var collectionTarget=null;
  function closeCollection(){collectionTarget=null;$('collectionModal').classList.add('hidden');}
  function openCollection(id){
    var e=monthData().expenses.find(function(x){return x.id===id && x.forOther;});
    if(!e || e.collected){toast('This payment is already collected or unavailable');return;}
    collectionTarget={id:id,month:state.month};
    $('collectionDetails').textContent=(e.otherName || 'Someone')+' · '+fmt(e.amount);
    $('collectionModal').classList.remove('hidden');$('collectionToMoney').focus();
  }
  function confirmCollection(destination){
    if(!collectionTarget)return;
    var target=collectionTarget,md=state.data[target.month];
    try{
      if(!md)throw new Error('This month no longer exists');
      var applied=WalletLedger.collect(md,target.id,destination,today(),Date.now());
      closeCollection();
      if(!applied){toast('This payment is already collected');return;}
      commit(destination==='add_money'?'Collected — added to Add money':'Collected — received in Bank');
    }catch(e){closeCollection();toast(e.message);}
  }
  $('collectionToMoney').onclick=function(){confirmCollection('add_money');};
  $('collectionToBank').onclick=function(){confirmCollection('bank');};
  $('collectionCancel').onclick=closeCollection;
  $('collectionModal').onclick=function(ev){if(ev.target===this)closeCollection();};
  document.addEventListener('keydown',function(ev){if(ev.key==='Escape' && collectionTarget)closeCollection();});

  /* ---------------------- Paid for others ------------------------------- */

  function screenOthers(main, c) {
    var cd = card("Paid for others — to collect", "accent");
    cd.appendChild(h("div", { cls: "big-num", text: fmt(c.owed) }));
    cd.appendChild(h("div", { cls: "sub-num", text: METHODS.map(function (m) {
      return methodLabel(m) + " " + fmt(c.byMethodForOther[m] || 0);
    }).join("  ·  ") }));
    main.appendChild(cd);

    var info = card();
    info.appendChild(h("p", { cls: "hint", style: "margin:0 0 8px", text:
      "These are kept out of the pocket / Home budget but still count in the VISA usage & limit (or the cash total) and in the export." }));
    info.appendChild(btn("+ Add a payment for someone", "primary block", function () { openExpense(null, true); }));
    main.appendChild(info);

    var list = c.md.expenses.filter(function (e) { return e.forOther; })
      .sort(function (a, b) { return (b.date || "").localeCompare(a.date || ""); });
    main.appendChild(secTitle("Records", list.length + " item" + (list.length === 1 ? "" : "s")));
    if (!list.length) main.appendChild(emptyBox("Nothing recorded yet."));
    list.forEach(function (e) {
      var title = h("div", { cls: "li-cat" });
      title.appendChild(document.createTextNode((e.otherName || "Someone") + (e.collected ? " · COLLECTED"+(e.collectionDestination === "add_money"?" — Add money":e.collectionDestination === "bank"?" — Bank":"") : "")));
      title.appendChild(methodTag(e.method));
      main.appendChild(h("div", { cls: "list-item" },
        h("div", { cls: "li-main" }, title,
          h("div", { cls: "li-meta", text: [e.date, e.category, e.payer, e.note].filter(Boolean).join(" · ") })),
        h("div", { cls: "li-right" },
          h("div", { cls: "li-amt", text: fmt(e.amount) }),
          h("div", { cls: "li-actions" },
            h("button", {
              cls: "mini-btn", text: e.collected ? "Undo" : "Collect", on: {
                click: function () {
                  if(e.collected){
                    if(WalletLedger.undoCollection(monthData(),e.id,Date.now()))commit("Collection undone");
                  }else openCollection(e.id);
                }
              }
            }),
            h("button", { cls: "mini-btn", text: "Edit", on: { click: function () { openExpense(e.id); } } }),
            h("button", { cls: "mini-btn danger", text: "Del", on: { click: function () { deleteExpense(e); } } })))));
    });
  }

  /* ---------------------- Categories ------------------------------------ */

  function screenCategories(main) {
    var usage = categoryUsage();

    var cd = card("Add a category");
    var f = h("form");
    f.innerHTML = '<label>Category name<input type="text" id="catName" placeholder="e.g. Pharmacy" required></label>';
    f.appendChild(h("button", { cls: "btn primary block", text: "Add category", attr: { type: "submit" } }));
    f.onsubmit = function (ev) {
      ev.preventDefault();
      var v = $("catName").value.trim();
      if (!v) return;
      if (state.categories.some(function (x) { return x.toLowerCase() === v.toLowerCase(); })) { toast("That category already exists"); return; }
      state.categories.push(v);
      state.catUpdatedAt = Date.now();
      commit("Added " + v);
    };
    cd.appendChild(f);
    main.appendChild(cd);

    var lc = card("Categories (" + state.categories.length + ")");
    lc.appendChild(h("p", { cls: "hint", text: "The ones you use most appear first when adding an expense." }));
    var chips = h("div", { cls: "chips" });
    state.categories.forEach(function (name) {
      var n = usage[name] || 0;
      var chip = h("span", { cls: "chip" });
      chip.appendChild(document.createTextNode(name));
      if (n) chip.appendChild(h("span", { cls: "chip-star", text: "×" + n }));
      chip.appendChild(h("button", {
        text: "✕", attr: { type: "button" }, on: {
          click: function () {
            var snap = state.categories.slice();
            state.categories = state.categories.filter(function (x) { return x !== name; });
            state.catUpdatedAt = Date.now();
            commit("Removed " + name, function () {
              state.categories = snap; state.catUpdatedAt = Date.now(); commit("Restored");
            });
          }
        }
      }));
      chips.appendChild(chip);
    });
    lc.appendChild(chips);
    lc.appendChild(btn("Restore the default list", "ghost block", function () {
      var snap = state.categories.slice();
      state.categories = DEFAULT_CATEGORIES.slice();
      state.catUpdatedAt = Date.now();
      commit("Default list restored", function () {
        state.categories = snap; state.catUpdatedAt = Date.now(); commit("Restored");
      });
    }));
    main.appendChild(lc);
  }

  /* ---------------------- All entries (search + filter) ----------------- */

  function screenEntries(main, c) {
    if (screenEntries._q == null) screenEntries._q = "";
    if (!screenEntries._m) screenEntries._m = "all";

    var all = c.md.expenses.slice().sort(function (a, b) { return (b.date || "").localeCompare(a.date || ""); });
    var q = screenEntries._q.trim().toLowerCase();
    var mf = screenEntries._m;
    var list = all.filter(function (e) {
      if (mf !== "all" && e.method !== mf) return false;
      if (!q) return true;
      return [e.category, e.note, e.pocket, e.payer, e.otherName, e.date]
        .filter(Boolean).join(" ").toLowerCase().indexOf(q) >= 0;
    });
    var shownTotal = sum(list, function (e) { return e.amount; });

    var cd = card("All entries — " + monthShort(state.month));
    var fr = h("div", { cls: "filter-row" });
    var qi = h("input", { attr: { type: "search", placeholder: "Search category, note, person…" } });
    qi.value = screenEntries._q;
    qi.oninput = function () { screenEntries._q = qi.value; render(); setTimeout(function () { var n = $("entQ"); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 0); };
    qi.id = "entQ";
    var ms = h("select");
    [["all", "All"], ["Visa", "VISA"], ["Cash", "Cash"], ["Insta", "INSTAPAY"]].forEach(function (o) {
      var op = document.createElement("option");
      op.value = o[0]; op.textContent = o[1];
      if (mf === o[0]) op.selected = true;
      ms.appendChild(op);
    });
    ms.onchange = function () { screenEntries._m = ms.value; render(); };
    fr.appendChild(qi); fr.appendChild(ms);
    cd.appendChild(fr);
    cd.appendChild(row("Showing " + list.length + " of " + all.length, fmt(shownTotal)));
    cd.appendChild(btn("Export this month to Excel", "primary block", exportXlsx));
    main.appendChild(cd);

    if (!list.length) main.appendChild(emptyBox(all.length ? "Nothing matches that filter." : "No entries yet — tap + to add one."));
    list.forEach(function (e) { main.appendChild(expenseItem(e)); });
  }

  /* ---------------------- Users setup ----------------------------------- */

  function applySetup(newUsers) {
    var old = users().slice();
    var newNames = newUsers.map(function (u) { return u.name; });
    var now = Date.now();
    function eachMonth(fn) { Object.keys(state.data).forEach(function (m) { fn(state.data[m], m); }); }

    old.forEach(function (u, i) {                       // rename by position
      var from = u.name, to = newUsers[i] && newUsers[i].name;
      if (!to || to === from) return;
      eachMonth(function (md) {
        if (md.allocations && typeof md.allocations[from] === "number") {
          md.allocations[to] = (md.allocations[to] || 0) + md.allocations[from];
          delete md.allocations[from];
          md.allocUpdatedAt = now;
        }
        (md.allocationMoves || []).forEach(function(x){if(x.pocket === from){x.pocket=to;x.updatedAt=now;}});
        (md.expenses || []).forEach(function (e) {
          var t = false;
          if (e.pocket === from) { e.pocket = to; t = true; }
          if (e.payer === from) { e.payer = to; t = true; }
          if (t) e.updatedAt = now;
        });
      });
      (state.visaInstallments || []).forEach(function (x) { if (x.payer === from) { x.payer = to; } });
    });

    old.slice(newUsers.length).forEach(function (u) {   // 2 → 1: fold into Home
      var gone = u.name;
      eachMonth(function (md) {
        if (md.allocations && typeof md.allocations[gone] === "number") {
          md.allocations.Home = (md.allocations.Home || 0) + md.allocations[gone];
          delete md.allocations[gone];
          md.allocUpdatedAt = now;
        }
        (md.allocationMoves || []).forEach(function(x){if(x.pocket === gone){x.pocket="Home";x.updatedAt=now;}});
        (md.expenses || []).forEach(function (e) {
          if (e.pocket === gone) { e.pocket = "Home"; e.updatedAt = now; }
          if (e.payer === gone) { e.payer = newNames[0] || "Home"; e.updatedAt = now; }
        });
      });
      (state.visaInstallments || []).forEach(function (x) { if (x.payer === gone) x.payer = newNames[0] || ""; });
    });

    state.setup = { users: newUsers, done: true, updatedAt: now };
    state.visaDataUpdatedAt = now;
    eachMonth(function (md) { POCKETS().forEach(function (p) { if (typeof md.allocations[p] !== "number") md.allocations[p] = 0; }); });
    if (pocketForScreen(currentScreen) && POCKETS().indexOf(pocketForScreen(currentScreen)) < 0) currentScreen = "left";
    save();
  }

  function screenSetup(main) {
    if (!screenSetup._n) screenSetup._n = Math.min(2, Math.max(1, users().length || 2));
    if (!screenSetup._draft) {
      screenSetup._draft = [
        users()[0] ? { name: users()[0].name, sex: users()[0].sex } : { name: "", sex: "m" },
        users()[1] ? { name: users()[1].name, sex: users()[1].sex } : { name: "", sex: "f" }
      ];
    }
    var d = screenSetup._draft, n = screenSetup._n;

    var intro = card("Who uses this wallet?");
    intro.appendChild(h("p", { cls: "hint", text: "Pick 1 or 2 people. Each one gets their own pocket and tab; “Home” is the shared pocket." }));
    var seg = h("div", { cls: "seg" });
    [1, 2].forEach(function (k) {
      seg.appendChild(h("button", {
        cls: n === k ? "on" : "", text: k === 1 ? "1 person" : "2 people", attr: { type: "button" },
        on: { click: function () { screenSetup._n = k; render(); } }
      }));
    });
    intro.appendChild(seg);
    main.appendChild(intro);

    for (var i = 0; i < n; i++) (function (i) {
      var cd = card("Person " + (i + 1));
      var lab = h("label", { text: "Name" });
      var inp = h("input", { attr: { type: "text", placeholder: i === 0 ? "First person" : "Second person" } });
      inp.value = d[i].name;
      inp.oninput = function () { d[i].name = inp.value; };
      lab.appendChild(inp);
      cd.appendChild(lab);
      cd.appendChild(h("label", { text: "Icon" }));
      var sseg = h("div", { cls: "seg" });
      [["m", "👨  Male"], ["f", "👩  Female"]].forEach(function (o) {
        sseg.appendChild(h("button", {
          cls: d[i].sex === o[0] ? "on" : "", text: o[1], attr: { type: "button" },
          on: { click: function () { d[i].sex = o[0]; render(); } }
        }));
      });
      cd.appendChild(sseg);
      main.appendChild(cd);
    })(i);

    main.appendChild(btn(state.setup.done ? "Save" : "Start using MA7FAZTY", "primary block", function () {
      var picked = d.slice(0, n).map(function (u) { return { name: (u.name || "").trim(), sex: u.sex === "f" ? "f" : "m" }; });
      if (picked.some(function (u) { return !u.name; })) { toast("Enter every name"); return; }
      if (picked.length === 2 && picked[0].name.toLowerCase() === picked[1].name.toLowerCase()) { toast("Use two different names"); return; }
      applySetup(picked);
      screenSetup._draft = null;
      go("left");
    }));
    if (state.setup.done) {
      main.appendChild(btn("Cancel", "ghost block", function () { screenSetup._draft = null; go("left"); }));
    }
  }

  /* ======================= 8. EXPENSE MODAL ============================== */

  function segSet(segId, hiddenId, value, onChange) {
    var seg = $(segId);
    seg.querySelectorAll("button").forEach(function (b) {
      var v = b.dataset.pocket || b.dataset.method;
      b.classList.toggle("on", v === value);
    });
    $(hiddenId).value = value;
    if (onChange) onChange(value);
  }
  function wireSeg(segId, hiddenId, onChange) {
    $(segId).querySelectorAll("button").forEach(function (b) {
      b.onclick = function () { segSet(segId, hiddenId, b.dataset.pocket || b.dataset.method, onChange); };
    });
  }
  function updatePayerInfo() {
    var p = $("exPocket").value;
    $("exPayer").value = p;
    $("exPayerInfo").innerHTML = "Pays: <b>" + (p || "—") + "</b>";
  }
  function methodHint(m) {
    $("exMethodHint").textContent =
      m === "Visa" ? "VISA is credit — it does not come out of a cash pocket, it counts against your VISA limit."
      : m === "Insta" ? "INSTAPAY works like an ATM withdrawal: the amount is also added to the budget and to this pocket, so it nets to zero."
      : "Cash comes straight out of the pocket budget.";
  }
  function buildPocketSeg() {
    var seg = $("exPocketSeg");
    seg.innerHTML = "";
    POCKETS().forEach(function (p) {
      var b = document.createElement("button");
      b.type = "button";
      b.dataset.pocket = p;
      b.textContent = p;
      seg.appendChild(b);
    });
    wireSeg("exPocketSeg", "exPocket", updatePayerInfo);
  }

  /** categories sorted by how often they are used, then by their own order */
  function orderedCategories() {
    var usage = categoryUsage();
    return state.categories.map(function (n, i) { return { n: n, u: usage[n] || 0, i: i }; })
      .sort(function (a, b) { return (b.u - a.u) || (a.i - b.i); })
      .map(function (x) { return x.n; });
  }

  function renderCategoryChips(selected, filter) {
    var wrap = $("exCategoryChips");
    wrap.innerHTML = "";
    if (selected != null) $("exCategory").value = selected;
    var cur = $("exCategory").value;
    var q = (filter || "").trim(), ql = q.toLowerCase();
    var list = orderedCategories().filter(function (n) { return !ql || n.toLowerCase().indexOf(ql) >= 0; });
    var exact = state.categories.some(function (n) { return n.toLowerCase() === ql; });

    if (q && !exact) {
      wrap.appendChild(h("button", {
        cls: "chip chip-add", text: '+ Add "' + q + '"', attr: { type: "button" },
        on: {
          click: function () {
            state.categories.push(q);
            state.catUpdatedAt = Date.now();
            save();
            $("exCatSearch").value = "";
            renderCategoryChips(q, "");
          }
        }
      }));
    }
    list.forEach(function (name) {
      var chip = h("button", {
        cls: "chip" + (name === cur ? " on" : ""), text: name, attr: { type: "button" },
        on: {
          click: function () {
            $("exCategory").value = name;
            wrap.querySelectorAll(".chip").forEach(function (x) { x.classList.remove("on"); });
            chip.classList.add("on");
          }
        }
      });
      wrap.appendChild(chip);
    });
    if (!list.length && !q) wrap.appendChild(emptyBox("No categories — type one above to add it."));
  }
  function fillCategoryChips(selected) { $("exCatSearch").value = ""; renderCategoryChips(selected, ""); }

  function setMore(open) {
    $("exMoreWrap").classList.toggle("hidden", !open);
    $("exMoreToggle").innerHTML = open
      ? "Fewer options ▴"
      : 'More options ▾ &nbsp;<span class="hint-inline">date · note · paid for someone else</span>';
  }

  function openExpense(id, forceForOther, presetPocket) {
    var f = $("expenseForm");
    f.reset();
    $("exId").value = "";
    $("exDate").value = today();
    $("exNote").value = "";
    $("exAmount").value = "";
    $("exOtherName").value = "";
    $("exForOther").checked = !!forceForOther;
    $("exOtherNameWrap").classList.toggle("hidden", !forceForOther);
    $("expenseModalTitle").textContent = forceForOther ? "Payment for someone" : "Add Expense";
    $("exSaveAdd").classList.remove("hidden");
    voiceReset();

    buildPocketSeg();
    segSet("exPocketSeg", "exPocket", presetPocket || pocketForScreen(currentScreen) || POCKETS()[0], updatePayerInfo);
    segSet("exMethodSeg", "exMethod", "Visa", methodHint);
    fillCategoryChips(orderedCategories()[0]);
    setMore(!!forceForOther);

    if (typeof id === "string" && id) {
      var e = monthData().expenses.find(function (x) { return x.id === id; });
      if (e) {
        $("expenseModalTitle").textContent = "Edit Expense";
        $("exSaveAdd").classList.add("hidden");
        $("exId").value = e.id;
        $("exAmount").value = e.amount;
        segSet("exPocketSeg", "exPocket", e.pocket || POCKETS()[0], updatePayerInfo);
        segSet("exMethodSeg", "exMethod", e.method || "Visa", methodHint);
        fillCategoryChips(e.category);
        $("exDate").value = e.date || today();
        $("exNote").value = e.note || "";
        $("exForOther").checked = !!e.forOther;
        $("exOtherName").value = e.otherName || "";
        $("exOtherNameWrap").classList.toggle("hidden", !e.forOther);
        setMore(!!(e.forOther || e.note || (e.date && e.date !== today())));
      }
    }
    $("expenseModal").classList.remove("hidden");
    setTimeout(function () { $("exAmount").focus(); }, 60);
  }
  function closeExpense() { $("expenseModal").classList.add("hidden"); }

  function readExpenseForm() {
    var amount = parseFloat($("exAmount").value);
    if (!(amount > 0)) { toast("Enter a valid amount"); return null; }
    if (!$("exCategory").value) { toast("Pick a category"); return null; }
    var forOther = $("exForOther").checked;
    return {
      id: $("exId").value || uid(),
      amount: amount,
      category: $("exCategory").value,
      pocket: $("exPocket").value,
      payer: $("exPayer").value,
      method: $("exMethod").value,
      date: $("exDate").value || today(),
      note: $("exNote").value.trim(),
      forOther: forOther,
      otherName: forOther ? $("exOtherName").value.trim() : "",
      collected: false,
      updatedAt: Date.now()
    };
  }

  function saveExpense(keepOpen) {
    var rec = readExpenseForm();
    if (!rec) return;
    var md = monthData();
    var id = $("exId").value;
    if (id) {
      var i = md.expenses.findIndex(function (x) { return x.id === id; });
      if (i >= 0) {
        var previous=md.expenses[i];rec.collected=rec.forOther && previous.collected || false;
        if(rec.collected && previous.collectionDestination){rec.collectionDestination=previous.collectionDestination;rec.collectionDate=previous.collectionDate;}
        rec.convenience=rec.pocket === "Home" && !rec.forOther && previous.convenience === true;
        md.expenses[i]=rec;
      }
    } else {
      md.expenses.push(rec);
    }
    save();

    var msg = (id ? "Updated " : "Added ") + fmt(rec.amount) +
      (rec.method === "Insta" && !rec.forOther ? " · also added to budget & " + rec.pocket : "");

    if (keepOpen) {
      render();                                   // refresh the screen behind the sheet
      $("expenseModal").classList.remove("hidden");
      $("exId").value = "";
      $("exAmount").value = "";
      $("exNote").value = "";
      $("expenseModalTitle").textContent = "Add Expense";
      fillCategoryChips($("exCategory").value);   // keep the same category selected
      toast(msg + " — add the next one");
      setTimeout(function () { $("exAmount").focus(); }, 40);
    } else {
      closeExpense();
      render();
      toast(msg);
    }
  }

  /* ======================= 8b. IMPORT FROM A SPREADSHEET ================= */

  /* Nothing is written until "Add to <month>" is pressed: the file is parsed
     into a plain preview first, so a wrong column or a stray row is caught
     before it reaches the wallet. The preview is tied to the month it was
     read for — switching months throws it away rather than silently filing
     the rows somewhere else. */
  var importPreview = null;

  function importCtx() {
    return { pockets: POCKETS(), categories: state.categories.slice(), month: state.month };
  }

  function downloadImportTemplate() {
    try {
      var ctx = importCtx();
      var u8 = MiniXLSX.build([
        { name: "Entries", rows: WalletImport.templateRows(ctx) },
        { name: "How to fill it", rows: WalletImport.helpRows(ctx) }
      ]);
      saveFile("MA7FAZTY-import-template.xlsx", u8,
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", u8ToBase64(u8));
    } catch (e) { toast("Template error: " + (e && e.message || e)); }
  }

  function readImportFile(file) {
    if (!file) return;
    var month = state.month;
    importPreview = { month: month, fileName: file.name, loading: true, result: null, error: "" };
    render();
    WalletImport.parseFile(file).then(function (rows) {
      return WalletImport.mapRows(rows, { pockets: POCKETS(), categories: state.categories.slice(), month: month });
    }).then(function (result) {
      if (!importPreview || importPreview.month !== month) return;   // month changed mid-read
      importPreview.loading = false;
      importPreview.result = result;
      render();
    }).catch(function (e) {
      if (!importPreview || importPreview.month !== month) return;
      importPreview.loading = false;
      importPreview.error = (e && e.message) || String(e);
      render();
    });
  }

  function applyImport() {
    var pv = importPreview;
    if (!pv || !pv.result || pv.month !== state.month) { toast("Choose the file again"); return; }
    var items = pv.result.items;
    if (!items.length) { toast("Nothing to add"); return; }

    var now = Date.now(), md = monthData(), month = state.month;
    var undo = { expenses: [], deposits: [], moves: [], refunds: [] };
    var count = { expense: 0, money: 0, refund: 0, moved: 0 };

    /* The category list is never touched by an import: a row whose category
       the wallet does not know was already filed under Home by mapRows, with
       the name kept at the front of its note. */

    items.forEach(function (it) {
      var amount = Math.abs(it.cents) / 100;
      if (it.movedFrom) count.moved++;
      if (it.kind === "expense") {
        var e = {
          id: uid(), amount: amount, category: it.category, pocket: it.pocket, payer: it.pocket,
          method: it.method, date: it.date, note: it.note, forOther: false, otherName: "",
          collected: false, updatedAt: now
        };
        md.expenses.push(e); undo.expenses.push(e.id); count.expense++;
      } else if (it.kind === "visa-refund") {
        var label = [it.category, it.note].filter(Boolean).join(" · ") || "Imported refund";
        var r = { id: uid(), amount: -amount, month: month, note: label, updatedAt: now };
        state.visaRefunds.push(r); state.visaDataUpdatedAt = now;
        undo.refunds.push(r.id); count.refund++;
      } else {
        var d = {
          id: uid(), amount: amount, source: it.category || "Imported",
          date: it.date, note: it.note, updatedAt: now
        };
        md.deposits.push(d); undo.deposits.push(d.id);
        var mv = { id: uid(), pocket: it.pocket, centDelta: Math.abs(it.cents), updatedAt: now };
        md.allocationMoves.push(mv); undo.moves.push(mv.id);
        count.money++;
      }
    });

    importPreview = null;

    var parts = [];
    if (count.expense) parts.push(count.expense + " expense" + (count.expense === 1 ? "" : "s"));
    if (count.money) parts.push(count.money + " money-in");
    if (count.refund) parts.push(count.refund + " VISA refund" + (count.refund === 1 ? "" : "s"));
    if (count.moved) parts.push(count.moved + " filed under Home");

    currentScreen = "entries";
    commit("Imported " + parts.join(" · "), function () { undoImport(month, undo); });
  }

  /* Undo must leave tombstones: save() has already queued these records for
     Firebase, so simply dropping them here would let the other phone send
     them straight back. */
  function undoImport(month, undo) {
    var md = state.data[month];
    if (md) {
      md.expenses = md.expenses.filter(function (x) {
        if (undo.expenses.indexOf(x.id) < 0) return true;
        tombstone(x.id, "expense", month); return false;
      });
      md.deposits = md.deposits.filter(function (x) {
        if (undo.deposits.indexOf(x.id) < 0) return true;
        tombstone(x.id, "deposit", month); return false;
      });
      md.allocationMoves = (md.allocationMoves || []).filter(function (x) {
        if (undo.moves.indexOf(x.id) < 0) return true;
        tombstone(x.id, "allocmove", month); return false;
      });
    }
    if (undo.refunds.length) {
      state.visaRefunds = state.visaRefunds.filter(function (x) { return undo.refunds.indexOf(x.id) < 0; });
      state.visaDataUpdatedAt = Date.now();
    }
    commit("Import undone");
  }

  function problemList(title, messages, cls) {
    var box = h("div", { cls: "import-problems" + (cls ? " " + cls : "") });
    box.appendChild(h("div", { cls: "ip-title", text: title }));
    var ul = h("ul");
    messages.slice(0, 12).forEach(function (m) { ul.appendChild(h("li", { text: m })); });
    if (messages.length > 12) ul.appendChild(h("li", { cls: "ip-more", text: "…and " + (messages.length - 12) + " more" }));
    box.appendChild(ul);
    return box;
  }

  function screenImport(main) {
    var monthLabel = monthName(state.month);

    var how = card("Import into " + monthLabel, "accent");
    how.appendChild(h("p", { text: "Pick an .xlsx or .csv file. Every row is added to " + monthLabel + ", whatever the dates inside the file say." }));
    how.appendChild(h("p", { cls: "hint", text: "Columns: Date · Amount · Category · Pocket · Method · Note. Arabic headers are understood too." }));
    var rules = h("ul", { cls: "import-rules" });
    [
      "A positive amount is an expense — the same as typing it into Add Expense.",
      "A negative amount on VISA is a refund or cashback: it frees that much of your VISA limit.",
      "A negative amount on Cash or INSTAPAY is money coming in: it is added to the budget and to that pocket.",
      "A category that is not already in your list is filed under Home, and the name you wrote is kept in the note. Your category list is never changed.",
      "Pockets: " + POCKETS().join(" · ")
    ].forEach(function (t) { rules.appendChild(h("li", { text: t })); });
    how.appendChild(rules);
    how.appendChild(btn("Download the blank template (.xlsx)", "soft block", downloadImportTemplate));
    main.appendChild(how);

    var pick = card("Choose the file");
    var input = h("input", {
      cls: "import-file",
      attr: {
        type: "file", id: "importFile",
        accept: ".xlsx,.csv,.txt,.tsv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      },
      on: { change: function (ev) { readImportFile(ev.target.files && ev.target.files[0]); } }
    });
    pick.appendChild(input);
    pick.appendChild(h("p", { cls: "hint", text: "Nothing is saved until you press the green button below." }));
    main.appendChild(pick);

    var pv = importPreview;
    if (!pv || pv.month !== state.month) return;

    if (pv.loading) { main.appendChild(emptyBox("Reading " + pv.fileName + "…")); return; }

    if (pv.error) {
      var bad = card("Could not read " + pv.fileName);
      bad.appendChild(h("p", { cls: "import-error", text: pv.error }));
      bad.appendChild(btn("Clear", "ghost block", function () { importPreview = null; render(); }));
      main.appendChild(bad);
      return;
    }

    var r = pv.result;
    var sum = card("Found in " + pv.fileName);
    var tally = { expense: 0, money: 0, refund: 0, cents: 0, inCents: 0, refundCents: 0 };
    r.items.forEach(function (it) {
      if (it.kind === "expense") { tally.expense++; tally.cents += it.cents; }
      else if (it.kind === "money-in") { tally.money++; tally.inCents += -it.cents; }
      else { tally.refund++; tally.refundCents += -it.cents; }
    });
    rows(sum, [
      ["Expenses", tally.expense + " · " + fmt(tally.cents / 100)],
      tally.money ? ["Money in", tally.money + " · " + fmt(tally.inCents / 100)] : null,
      tally.refund ? ["VISA refunds", tally.refund + " · " + fmt(tally.refundCents / 100)] : null,
      ["Goes into", monthLabel]
    ]);
    if (r.movedCategories.length) {
      sum.appendChild(h("p", { cls: "hint", text:
        "Not in your category list, so these go under Home with the name kept in the note: " +
        r.movedCategories.join(", ") }));
    }
    main.appendChild(sum);

    if (r.errors.length) {
      main.appendChild(problemList(
        r.errors.length + " row" + (r.errors.length === 1 ? "" : "s") + " will be SKIPPED",
        r.errors.map(function (e) { return e.line ? "Line " + e.line + ": " + e.message : e.message; }),
        "bad"));
    }
    if (r.warnings.length) {
      main.appendChild(problemList("Worth a look", r.warnings));
    }

    if (r.items.length) {
      main.appendChild(secTitle("Preview", r.items.length + " row" + (r.items.length === 1 ? "" : "s")));
      r.items.slice(0, 60).forEach(function (it) {
        var tag = it.kind === "expense" ? "" : it.kind === "money-in" ? " · money in" : " · VISA refund";
        var title = h("div", { cls: "li-cat" });
        title.appendChild(document.createTextNode((it.category || "Money in") + tag));
        title.appendChild(methodTag(it.method));
        if (it.movedFrom) title.appendChild(h("span", { cls: "tagm convenience-tag", text: "was " + it.movedFrom }));
        main.appendChild(h("div", { cls: "list-item" },
          h("div", { cls: "li-main" }, title,
            h("div", { cls: "li-meta", text: [it.date, it.pocket, it.note].filter(Boolean).join(" · ") })),
          h("div", { cls: "li-right" },
            h("div", { cls: "li-amt", text: fmt(Math.abs(it.cents) / 100) }))));
      });
      if (r.items.length > 60) main.appendChild(emptyBox("…and " + (r.items.length - 60) + " more rows"));

      main.appendChild(btn("Add " + r.items.length + " row" + (r.items.length === 1 ? "" : "s") + " to " + monthLabel,
        "primary block", applyImport));
    } else {
      main.appendChild(emptyBox("No usable rows in this file."));
    }
    main.appendChild(btn("Cancel", "ghost block", function () { importPreview = null; render(); }));
  }

  /* ======================= 8b. SPOKEN ENTRY ============================== */

  /* The mic fills the form and stops. It never saves: a misheard word should
     cost a glance, not a wrong record. */

  var voiceBusy = false;

  function voiceCtx() {
    return {
      categories: orderedCategories(),
      pockets: POCKETS(),
      today: today(),
      month: state.month
    };
  }

  function voiceSay(html, kind) {
    var box = $("exVoiceHeard");
    if (!box) return;
    box.className = "voice-heard" + (kind ? " voice-" + kind : "");
    box.innerHTML = html;
    box.classList.remove("hidden");
  }

  function voiceEsc(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }

  function voiceLang() {
    /* Arabic is what is spoken at home; the categories themselves are mixed,
       and the recogniser copes with English words inside an Arabic sentence. */
    return (state.voiceLang || "ar-EG");
  }

  /** Put what was understood into the form. Returns a short report for the user. */
  function voiceFill(p) {
    var filled = [], asks = [];

    /* The sentence describes the whole expense, so the fields it owns start
       empty each time. Otherwise speaking twice without closing the sheet
       leaves the previous amount sitting under a "Still needed: Amount"
       warning — and one tap on Save would file it. The date goes back to today
       for the same reason: "yesterday" in one sentence must not quietly carry
       into the next one. */
    $("exAmount").value = "";
    $("exNote").value = "";
    $("exDate").value = today();

    if (p.amount != null) { $("exAmount").value = p.amount; filled.push(fmt(p.amount)); }
    else asks.push("Amount");

    if (p.method) { segSet("exMethodSeg", "exMethod", p.method, methodHint); filled.push(p.method); }

    if (p.pocket && POCKETS().indexOf(p.pocket) >= 0) {
      segSet("exPocketSeg", "exPocket", p.pocket, updatePayerInfo);
      filled.push(p.pocket);
    }

    if (p.category) { fillCategoryChips(p.category); filled.push(p.category); }
    else asks.push("Category");

    if (p.date) { $("exDate").value = p.date; filled.push(p.date); }
    if (p.note) { $("exNote").value = p.note; filled.push("\u201c" + p.note + "\u201d"); }

    /* Anything beyond amount/method/category lives under "More" — open it so
       the user can see what was written there rather than discovering it later. */
    if (p.date || p.note) setMore(true);

    return { filled: filled, asks: asks };
  }

  async function voiceListen() {
    if (voiceBusy) { WalletSpeech.stop(); return; }

    var btn = $("exVoiceBtn");
    if (!WalletSpeech.engine()) {
      voiceSay(voiceEsc("This device cannot listen — type the expense instead."), "bad");
      return;
    }

    voiceBusy = true;
    btn.classList.add("listening");
    btn.setAttribute("aria-busy", "true");
    $("exVoiceLabel").textContent = "Listening… tap to stop";
    voiceSay(voiceEsc("Say it — e.g. بقالة بمية وخمسين كاش"), "hint");

    try {
      var text = await WalletSpeech.listen({
        lang: voiceLang(),
        onPartial: function (t) { voiceSay("<i>" + voiceEsc(t) + "</i>", "hint"); }
      });

      var p = WalletVoice.parse(text, voiceCtx());
      var r = voiceFill(p);

      var html = "<b>" + voiceEsc(text) + "</b>";
      if (r.filled.length) html += "<br><span class='voice-got'>" + voiceEsc(r.filled.join(" · ")) + "</span>";
      if (r.asks.length) {
        html += "<br><span class='voice-ask'>" +
                voiceEsc("Still needed: " + r.asks.join(", ")) + "</span>";
      }
      voiceSay(html, r.asks.length ? "part" : "good");

    } catch (err) {
      voiceSay(voiceEsc(err && err.message ? err.message : String(err)), "bad");
    } finally {
      voiceBusy = false;
      btn.classList.remove("listening");
      btn.removeAttribute("aria-busy");
      $("exVoiceLabel").textContent = "Say it";
    }
  }

  function wireVoice() {
    var bar = $("exVoiceBar"), btn = $("exVoiceBtn");
    if (!bar || !btn) return;

    /* A device with no recogniser gets a disabled button that says so, not a
       missing one. Hiding it silently leaves "nothing happened" as the only
       symptom, which is impossible to report and impossible to diagnose. */
    if (!window.WalletSpeech || !window.WalletVoice || !WalletSpeech.engine()) {
      btn.disabled = true;
      btn.classList.add("voice-off");
      $("exVoiceLabel").textContent = "Voice not available here";
      voiceSay("This device has no speech recognition, so the expense has to be " +
               "typed. On Android this needs Google&#39;s speech service installed " +
               "and enabled.", "hint");
      return;
    }

    btn.disabled = false;
    btn.classList.remove("voice-off");
    btn.onclick = voiceListen;
  }

  function voiceReset() {
    var btn0 = $("exVoiceBtn");
    if (btn0 && btn0.disabled) return;          // keep the "not available" note
    var box = $("exVoiceHeard");
    if (box) { box.classList.add("hidden"); box.innerHTML = ""; }
    if (voiceBusy) { try { WalletSpeech.stop(); } catch (e) {} voiceBusy = false; }
    var btn = $("exVoiceBtn");
    if (btn) { btn.classList.remove("listening"); }
    var lab = $("exVoiceLabel");
    if (lab) lab.textContent = "Say it";
  }

  /* ======================= 9. EXPORT ===================================== */

  function buildRows() {
    var c = calc();
    var rows = [];
    rows.push(["MA7FAZTY export", state.month]);
    rows.push([]);

    rows.push(["SUMMARY"]);
    rows.push(["Add money", c.monthlyCashIn.addedMoney]);
    rows.push(["Cash-in (INSTAPAY)", c.monthlyCashIn.instapay]);
    rows.push(["Total cash-in", c.monthlyCashIn.totalCashIn]);
    rows.push(["Total Cash-out", c.monthlySpending.cashOut]);
    rows.push(["Money in House", c.unallocated]);
    rows.push(["Cash", c.monthlySpending.cash]);
    rows.push(["Instapay", c.monthlySpending.instapay]);
    rows.push(["Visa (excluding payments for others)", c.monthlySpending.visa]);
    rows.push(["Home expenses", c.monthlySpending.total]);
    rows.push(["Convenience", c.monthlySpending.convenience]);
    rows.push(["All expenses", c.monthlySpending.complete]);
    rows.push(["Wallet cash funding", c.income]);
    rows.push(["Cash spent (Cash + INSTAPAY)", c.cashAll]);
    rows.push(["VISA spent", c.visaSpent]);
    rows.push(["TOTAL EXPENSES", c.paidAll]);
    rows.push(["Money left (cash)", c.totalLeft]);
    rows.push([]);

    rows.push(["VISA CREDIT"]);
    rows.push(["Credit limit (manual)", c.visaLimit]);
    rows.push(["Purchases this month", c.visaSpent]);
    rows.push(["Installments outstanding", c.visaInstallmentOutstanding]);
    rows.push(["This month's installment payment", c.visaInstallmentMonthlyDue]);
    rows.push(["Refunds / cashback (− frees limit)", c.visaRefundSum]);
    rows.push(["VISA limit left", c.visaLeft]);
    rows.push(["Person", "VISA amount (incl. installments)", "VISA transactions"]);
    Object.keys(c.visaByPayer).forEach(function (n) {
      rows.push([n, c.visaByPayer[n], c.visaCountByPayer[n] || 0]);
    });
    rows.push([]);

    rows.push(["VISA INSTALLMENTS"]);
    rows.push(["Start month", "Total", "Months", "Per month", "Paid months", "Outstanding", "Who", "Note"]);
    c.visaInstallmentRows.forEach(function (r) {
      rows.push([r.rec.startMonth, r.total, r.months, r.monthly, r.elapsed, r.outstanding, r.rec.payer || "", r.rec.note || ""]);
    });
    rows.push([]);

    rows.push(["VISA REFUNDS / CASHBACK"]);
    rows.push(["Month", "Amount (− = refund)", "Note"]);
    c.visaRefundRows.forEach(function (x) { rows.push([x.month, x.amount, x.note || ""]); });
    rows.push([]);

    rows.push(["POCKET (cash)", "Cash-in (cash)", "Cash-in (instapay)", "Money in", "Cash spent", "Left (cash)", "Paid by visa", "Total expenses"]);
    POCKETS().forEach(function (p) {
      var k = c.pockets[p];
      rows.push([p, k.manualAlloc, k.instaAuto, k.alloc, k.spent, k.left, k.visaSpent, k.totalExpense]);
    });
    rows.push(["Unallocated", c.unallocated]);
    rows.push([]);

    rows.push(["ALLOCATION MOVEMENTS"]);
    rows.push(["Pocket","Amount added / deducted","Recorded at"]);
    (c.md.allocationMoves || []).forEach(function(x){rows.push([x.pocket,x.centDelta/100,new Date(x.updatedAt).toISOString()]);});
    rows.push([]);
    rows.push(["EXPENSES"]);
    rows.push(["Date", "Category", "Amount", "Cash (incl. INSTAPAY)", "VISA", "Pocket", "Who pays", "Method", "For other", "Person", "Collected", "Note", "Collection destination", "Convenience"]);
    var cashSum = 0, visaSum = 0, totSum = 0;
    c.md.expenses.slice().sort(function (a, b) { return (a.date || "").localeCompare(b.date || ""); })
      .forEach(function (e) {
        var amt = Number(e.amount) || 0;
        var v = e.method === "Visa" ? amt : 0, ca = e.method === "Visa" ? 0 : amt;
        cashSum += ca; visaSum += v; totSum += amt;
        rows.push([e.date, e.category, amt, ca || "", v || "", e.forOther ? "" : e.pocket, e.payer,
          methodLabel(e.method), e.forOther ? "YES" : "", e.otherName || "", e.collected ? "YES" : "", e.note || "", e.collectionDestination === "add_money" ? "Add money" : e.collectionDestination === "bank" ? "Bank" : "", WalletLedger.isConvenience(e)?"YES":"NO"]);
      });
    rows.push(["TOTAL", "", totSum, cashSum, visaSum, "", "", "", "", "", "", ""]);
    rows.push([]);

    rows.push(["MONEY ADDED (deposits)"]);
    rows.push(["Date", "Source", "Amount", "Note"]);
    WalletLedger.depositEntries(c.md).forEach(function (d) { rows.push([d.date, d.source, d.amount, d.note || ""]); });
    rows.push([]);

    rows.push(["EARLIER MONEY ENTRIES"]);
    rows.push(["Date", "Amount", "Note"]);
    c.md.budgets.forEach(function (b) { rows.push([b.date, b.amount, b.note || ""]); });
    rows.push([]);

    rows.push(["CASH-IN (added to budget)"]);
    rows.push(["Date", "Channel", "Amount", "Note"]);
    c.md.cashins.forEach(function (x) { rows.push([x.date, x.channel === "visa" ? "VISA" : "INSTAPAY", x.amount, x.note || ""]); });
    rows.push([]);

    rows.push(["PAID FOR OTHERS (to collect)"]);
    rows.push(["Date", "Person", "Amount", "Category", "Method", "Collected", "Note", "Collection destination"]);
    c.md.expenses.filter(function (e) { return e.forOther; }).forEach(function (e) {
      rows.push([e.date, e.otherName || "", e.amount, e.category, methodLabel(e.method), e.collected ? "YES" : "", e.note || "", e.collectionDestination === "add_money" ? "Add money" : e.collectionDestination === "bank" ? "Bank" : ""]);
    });
    return rows;
  }

  function toCsv(rowsArr) {
    return rowsArr.map(function (r) {
      return (r || []).map(function (v) {
        var isText=typeof v === "string";
        v = v == null ? "" : String(v);
        if(isText && /^(?:[=+\-@\t\r\n]|\s+[=+\-@])/.test(v))v="\'"+v;
        return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
      }).join(",");
    }).join("\r\n");
  }

  function u8ToBase64(u8) {
    var s = "";
    for (var i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }

  async function saveFile(filename, dataU8, mime, base64) {
    var Cap = window.Capacitor;
    if (Cap && Cap.Plugins && Cap.Plugins.Filesystem && Cap.Plugins.Share) {
      try {
        var Filesystem = Cap.Plugins.Filesystem, Share = Cap.Plugins.Share;
        await Filesystem.writeFile({ path: filename, data: base64, directory: "CACHE" });
        var uri = await Filesystem.getUri({ path: filename, directory: "CACHE" });
        await Share.share({ title: filename, url: uri.uri, dialogTitle: "Export " + filename });
        toast("Export ready — choose Drive / Sheets / Email");
        return;
      } catch (err) { toast("Share failed: " + (err && err.message || err)); }
    }
    try {
      var blob = new Blob([dataU8], { type: mime });
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
      toast("Downloaded " + filename);
    } catch (e) { toast("Export failed"); }
  }

  function exportXlsx() {
    try {
      var report=buildGoogleSheetsReport();
      var u8=MiniXLSX.build(report.map(function(s){return {name:state.month+' '+s.key,rows:s.rows,layout:s.layout};}));
      saveFile(WalletLayout.fileName(state.month)+'.xlsx',u8,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',u8ToBase64(u8));
    } catch(e){toast('XLSX error: '+e.message);}
  }
  function exportCsv() {
    try{
      var u8=new TextEncoder().encode('\ufeff'+toCsv(WalletLayout.csvRows(buildGoogleSheetsReport())));
      saveFile(WalletLayout.fileName(state.month)+'.csv',u8,'text/csv;charset=utf-8',u8ToBase64(u8));
    }catch(e){toast('CSV error: '+e.message);}
  }
  var pdfBusy=false;
  async function exportPdf(){
    if(pdfBusy)return;pdfBusy=true;toast('Preparing PDF…');
    try{
      var title=WalletLayout.fileName(state.month),u8=await WalletPdf.build(buildGoogleSheetsReport(),title);
      await saveFile(title+'.pdf',u8,'application/pdf',u8ToBase64(u8));
    }catch(e){toast('PDF error: '+e.message);}finally{pdfBusy=false;}
  }

  var sheetsBusy=false;
  function screenGoogleSheets(main){
    var cfg=state.googleSheets || {},settings=card('Google Sheets / Drive');
    settings.appendChild(h('p',{cls:'hint',text:'The summary uses your Sheet1 reference. Each month exports six tabs. The shared file is named for the selected month, for example Sep - 2026 - MA7FAZTY; other months stay in the file.'}));
    var f=h('form');
    f.innerHTML='<label>Shared Google Sheet link<input id="sheetsUrl" type="url" placeholder="https://docs.google.com/spreadsheets/d/…/edit" required></label>'+ 
      '<label>Apps Script webhook URL<input id="sheetsWebhook" type="url" placeholder="https://script.google.com/macros/s/…/exec" required></label>'+ 
      '<label>Export token<input id="sheetsToken" type="password" autocomplete="off" minlength="32" maxlength="256" required></label>';
    f.appendChild(h('button',{cls:'btn soft block',text:'Save Google Sheets connection',attr:{type:'submit'}}));
    f.onsubmit=function(ev){ev.preventDefault();try{
      var validated=WalletSheets.validate({webhookUrl:$('sheetsWebhook').value.trim(),sheetUrl:$('sheetsUrl').value.trim(),token:$('sheetsToken').value.trim()});
      state.googleSheets={webhookUrl:validated.webhookUrl,sheetUrl:validated.sheetUrl,token:validated.token,month:state.month,updatedAt:Date.now()};
      commit('Google Sheets connection saved');
    }catch(e){toast(e.message);}};
    settings.appendChild(f);main.appendChild(settings);
    $('sheetsUrl').value=cfg.sheetUrl || '';$('sheetsWebhook').value=cfg.webhookUrl || '';$('sheetsToken').value=cfg.token || '';
    var actions=card('Export '+monthName(state.month));
    actions.appendChild(h('p',{cls:'hint',text:'The export includes the current month summary, transactions, pocket balances, payments for others and Visa details. Share the Google Sheet with your partner in Drive to give them access.'}));
    var send=btn(sheetsBusy?'Exporting…':'Export this month to Google Sheets','primary block',async function(){
      if(sheetsBusy)return;
      try{
        WalletSheets.validate(state.googleSheets);sheetsBusy=true;render();
        var result=await WalletSheets.exportReport(state.googleSheets,state.month,state.currency,buildGoogleSheetsReport(),cloudStatus.familyId);
        toast('Exported '+result.tabNames.length+' tabs for '+state.month);
      }catch(e){toast('Could not confirm export: '+e.message+'. Open the sheet to check before retrying.');}
      finally{sheetsBusy=false;if(currentScreen==='sheets')render();}
    });send.disabled=sheetsBusy;actions.appendChild(send);
    actions.appendChild(btn('Open shared Google Sheet','soft block',function(){try{
      WalletSheets.spreadsheetId((state.googleSheets || {}).sheetUrl);window.open(state.googleSheets.sheetUrl,'_blank','noopener');
    }catch(e){toast('Save the shared Google Sheet link first');}}));
    main.appendChild(actions);
  }

  function buildGoogleSheetsReport(){return WalletLayout.report(state.month,state.currency,WalletReport.build(state.month,state.currency,calc(),state.visaRefunds));}

  function toRecords() {
    var recs = [];
    function rec(id, kind, month, updatedAt, deleted, data) {
      recs.push({
        id: id, kind: kind, month: month || null,
        updatedAt: Number(updatedAt) || 0, deleted: !!deleted,
        data: data ? JSON.parse(JSON.stringify(data)) : null
      });
    }
    Object.keys(state.data).forEach(function (m) {
      var md = state.data[m];
      (md.budgets || []).forEach(function (b) { rec(b.id, "budget", m, b.updatedAt, false, b); });
      (md.deposits || []).forEach(function (d) { rec(d.id, "deposit", m, d.updatedAt, false, d); });
      (md.expenses || []).forEach(function (e) { rec(e.id, "expense", m, e.updatedAt, false, e); });
      (md.cashins || []).forEach(function (x) { rec(x.id, "cashin", m, x.updatedAt, false, x); });
      (md.allocationMoves || []).forEach(function(x){rec(x.id,"allocmove",m,x.updatedAt,false,x);});
      rec("alloc:" + m, "alloc", m, md.allocUpdatedAt || 0, false, md.allocations || {});
    });
    function recSaved(id, kind, month, updatedAt, deleted, data) {
      if (!Number(updatedAt)) return;   // never edited here — not ours to publish
      rec(id, kind, month, updatedAt, deleted, data);
    }
    recSaved("categories", "categories", null, state.catUpdatedAt || 0, false, { list: state.categories });
    recSaved("currency", "currency", null, state.curUpdatedAt || 0, false, { value: state.currency });
    recSaved("setup", "setup", null, state.setup.updatedAt || 0, false, { users: state.setup.users, done: state.setup.done });
    recSaved("visalimit", "visalimit", null, state.visaLimitUpdatedAt || 0, false, { value: state.visaLimit });
    // A valid month also lets older clients safely ignore this new record kind.
    if(state.googleSheets && state.googleSheets.webhookUrl)rec("googleSheets","googleSheets",state.googleSheets.month || state.month,state.googleSheets.updatedAt || 0,false,state.googleSheets);
    recSaved("visadata", "visadata", null, state.visaDataUpdatedAt || 0, false, { installments: state.visaInstallments, refunds: state.visaRefunds });
    Object.keys(state.tomb || {}).forEach(function (id) {
      var t = state.tomb[id];
      rec(id, t.kind, t.month, t.updatedAt || 0, true, null);
    });
    return recs;
  }

  function mergeRecords(a, b) {
    var map = {};
    function add(r) {
      if (!r || r.id == null) return;
      var cur = map[r.id];
      if (!cur) { map[r.id] = r; return; }
      var cu = Number(cur.updatedAt) || 0, nu = Number(r.updatedAt) || 0;
      if (nu > cu || (nu === cu && r.deleted && !cur.deleted)) map[r.id] = r;
    }
    (a || []).forEach(add);
    (b || []).forEach(add);
    return Object.keys(map).map(function (k) { return map[k]; });
  }

  function normAlloc(d) {
    d = d || {};
    var o = {};
    Object.keys(d).forEach(function (k) { o[k] = Number(d[k]) || 0; });
    POCKETS().forEach(function (p) { if (typeof o[p] !== "number") o[p] = 0; });
    return o;
  }

  function fromRecords(recs) {
    var data = {}, tomb = {};
    var cats = null, catU = 0, cur = null, curU = 0, setupRec = null, setupU = 0, sheetsRec = null;
    function ensure(m) {
      if (!data[m]) data[m] = { budgets: [], deposits: [], expenses: [], cashins: [], allocationMoves: [], allocations: emptyAlloc(), allocUpdatedAt: 0 };
      return data[m];
    }
    var map = {};
    recs.forEach(function (r) {
      var c = map[r.id];
      if (!c || (Number(r.updatedAt) || 0) >= (Number(c.updatedAt) || 0)) map[r.id] = r;
    });
    Object.keys(map).forEach(function (id) {
      var r = map[id];
      if (r.deleted) { tomb[id] = { kind: r.kind, month: r.month || null, updatedAt: r.updatedAt || 0 }; return; }
      if (r.kind === "categories") { if (r.data && r.data.list) { cats = r.data.list; catU = r.updatedAt || 0; } return; }
      if (r.kind === "currency") { if (r.data && r.data.value) { cur = r.data.value; curU = r.updatedAt || 0; } return; }
      if (r.kind === "setup") { if (r.data && Array.isArray(r.data.users) && r.data.users.length) { setupRec = r.data; setupU = r.updatedAt || 0; } return; }
      if (r.kind === "visalimit") {
        if (r.data && (r.updatedAt || 0) >= (state.visaLimitUpdatedAt || 0)) {
          state.visaLimit = Number(r.data.value) || 0;
          state.visaLimitUpdatedAt = r.updatedAt || 0;
        }
        return;
      }
      if (r.kind === "visadata") {
        if (r.data && (r.updatedAt || 0) >= (state.visaDataUpdatedAt || 0)) {
          state.visaInstallments = Array.isArray(r.data.installments) ? r.data.installments : [];
          state.visaRefunds = Array.isArray(r.data.refunds) ? r.data.refunds : [];
          state.visaDataUpdatedAt = r.updatedAt || 0;
        }
        return;
      }
      if(r.kind === "googleSheets"){sheetsRec=r.data || {};return;}
      if (r.kind === "alloc") { var mdA = ensure(r.month); mdA.allocations = normAlloc(r.data); mdA.allocUpdatedAt = r.updatedAt || 0; return; }
      var md = ensure(r.month);
      if(r.kind === "allocmove"){md.allocationMoves.push(Object.assign({},r.data,{id:r.id,updatedAt:r.updatedAt || 0}));return;}
      var arr = md[r.kind + "s"];
      if (arr) arr.push(Object.assign({}, r.data, { id: r.id, updatedAt: r.updatedAt || 0 }));
    });
    state.googleSheets=sheetsRec || {};
    state.data = data;
    state.tomb = tomb;
    if (cats) { state.categories = cats; state.catUpdatedAt = catU; }
    if (cur) { state.currency = cur; state.curUpdatedAt = curU; }
    if (setupRec && setupU >= (state.setup.updatedAt || 0)) {
      state.setup = { users: setupRec.users, done: setupRec.done !== false, updatedAt: setupU };
    }
    monthData();
  }

  var SYNC={applying:false,lastErr:'',pending:false};
  var cloudStatus={user:null,familyId:'',ready:false,pending:0,online:false,error:''};
  var syncAction=false;
  function syncCfgOk(){return !!(cloudStatus.familyId && cloudStatus.user);}
  function syncMarkDirty(){
    if(SYNC.applying)return;
    if(cloudStatus.ready){try{WalletCloud.schedule(toRecords());}catch(e){toast('Could not queue changes: '+e.message);}}
  }
  function syncNow(){return WalletCloud.flush();}
  function syncStatusText(){
    if(!state.firebaseConfig)return 'Firebase not configured — tap to connect';
    if(cloudStatus.error)return 'Sync error: '+cloudStatus.error;
    if(!cloudStatus.user)return 'Sign in to connect your family wallet';
    if(cloudStatus.phase)return cloudStatus.phase;
    if(!cloudStatus.familyId)return 'Signed in — create or join a wallet';
    if(!cloudStatus.ready)return 'Connecting to Firebase…';
    if(cloudStatus.pending)return cloudStatus.pending+' change(s) waiting to sync';
    return cloudStatus.online?'Firebase live — both phones update automatically':'Offline — showing saved data';
  }
  async function initializeCloud(){
    if(!state.firebaseConfig)return;
    try{await WalletCloud.configure(state.firebaseConfig,{
      initialRecords:toRecords,
      status:function(s){var transition=(cloudStatus.user && cloudStatus.user.uid)!==(s.user && s.user.uid) || cloudStatus.familyId!==s.familyId || cloudStatus.ready!==s.ready || cloudStatus.error!==s.error || cloudStatus.phase!==s.phase || cloudStatus.recordCount!==s.recordCount || cloudStatus.pending!==s.pending;cloudStatus=s;SYNC.pending=!!s.pending;SYNC.lastErr=s.error;var strip=document.querySelector('.sync-strip span:last-child');if(strip)strip.textContent=syncStatusText();if(transition && currentScreen==='sync' && !syncAction)render();},
      records:function(recs){
        var focused=document.activeElement && document.activeElement.id,drafts={};
        document.querySelectorAll('#main input[id], #main textarea[id]').forEach(function(el){if(el.type!=='file' && el.value)drafts[el.id]=el.value;});
        SYNC.applying=true;fromRecords(recs);save();SYNC.applying=false;render();
        Object.keys(drafts).forEach(function(id){var el=$(id);if(el)el.value=drafts[id];});if(focused && $(focused))$(focused).focus();
      }
    });}catch(e){cloudStatus.error=e.message;toast('Firebase: '+e.message);}
  }
  async function performSyncAction(fn){
    if(syncAction)return;syncAction=true;
    try{await fn();}catch(e){toast(e.message || String(e));}
    finally{syncAction=false;if(currentScreen==='sync')render();}
  }
  function exportBackup(){
    var bytes=new TextEncoder().encode(JSON.stringify({format:'mywallet-backup',version:21,state:state},null,2));
    return saveFile('MA7FAZTY-backup.json',bytes,'application/json',u8ToBase64(bytes));
  }
  function restoreBackupFile(file){
    return file.text().then(function(text){
      var obj=JSON.parse(text),incoming=obj.state || obj;
      if(!incoming.data || !incoming.setup)throw new Error('Not a MA7FAZTY backup');
      if(cloudStatus.familyId)throw new Error('Import local data before creating a Firebase family wallet');
      if(!confirm('Restore this backup on this phone? Your current data is saved in a local recovery copy.'))return;
      localStorage.setItem('wallet_v21_before_restore',JSON.stringify(state));
      var config=state.firebaseConfig;state=incoming;state.firebaseConfig=config;state.sync={};
      Object.keys(state.data).forEach(function(m){state.data[m].allocationMoves=state.data[m].allocationMoves || [];});
      save();render();toast('Backup restored');
    });
  }
  function screenSync(main){
    var statusCard=card('Firebase live sync','accent');
    statusCard.appendChild(h('div',{cls:'big-num sm',text:cloudStatus.ready?'Connected':'Setup'}));
    statusCard.appendChild(h('p',{text:syncStatusText()}));
    statusCard.appendChild(h('p',{cls:'hint',text:'MA7FAZTY 2.7 · Project: '+(cloudStatus.projectId || (state.firebaseConfig && state.firebaseConfig.projectId) || 'Not configured')}));
    if(cloudStatus.ready)statusCard.appendChild(h('p',{text:'Shared records loaded: '+cloudStatus.recordCount}));
    if(cloudStatus.user)statusCard.appendChild(btn('Retry wallet connection','soft block',function(){performSyncAction(function(){return WalletCloud.reconnect();});}));
    main.appendChild(statusCard);
    var configCard=card('Firebase project');
    configCard.appendChild(h('p',{cls:'hint',text:'Paste the public Web app config from your Firebase project. It is not a service-account key. Deploy the included family functions and rules first.'}));
    var cf=h('form'),area=h('textarea',{attr:{placeholder:'{"apiKey":"…","projectId":"…","appId":"…","authDomain":"…"}',rows:'5'}});
    area.value=state.firebaseConfig?JSON.stringify(state.firebaseConfig,null,2):'';cf.appendChild(area);
    cf.appendChild(h('button',{cls:'btn primary block',text:'Save Firebase settings',attr:{type:'submit'}}));
    cf.onsubmit=function(ev){ev.preventDefault();performSyncAction(async function(){
      if(cloudStatus.user)throw new Error('Sign out before changing the project settings');
      var cfg=JSON.parse(area.value);if(!cfg.apiKey || !cfg.projectId || !cfg.appId)throw new Error('apiKey, projectId and appId are required');
      state.firebaseConfig=cfg;save();await initializeCloud();toast('Firebase settings saved');
    });};configCard.appendChild(cf);main.appendChild(configCard);
    if(state.firebaseConfig){
      var account=card('Your account');
      if(!cloudStatus.user){
        var email=h('input',{attr:{type:'email',placeholder:'Email',autocomplete:'username'}}),pw=h('input',{attr:{type:'password',placeholder:'Password (at least 8 characters)',autocomplete:'current-password'}});
        account.appendChild(email);account.appendChild(pw);
        ['Sign in','Create account'].forEach(function(label,i){account.appendChild(btn(label,i?'soft block':'primary block',function(){performSyncAction(async function(){if(i && pw.value.length<8)throw new Error('Use at least 8 characters');await WalletCloud.login(email.value.trim(),pw.value,!!i);});}));});
        account.appendChild(btn('Reset password','ghost block',function(){performSyncAction(async function(){await WalletCloud.resetPassword(email.value.trim());toast('Reset email sent');});}));
      }else{
        account.appendChild(h('p',{text:cloudStatus.user.email}));
        account.appendChild(h('p',{cls:'hint',text:'Account ID: '+cloudStatus.user.uid}));
        account.appendChild(btn('Sign out','ghost block',function(){performSyncAction(function(){return WalletCloud.logout();});}));
      }main.appendChild(account);
    }
    if(cloudStatus.user){
      var family=card('Family wallet');
      if(!cloudStatus.familyId){
        family.appendChild(h('p',{cls:'hint',text:'Phone 1 creates a wallet and uploads its current records. Phone 2 joins using the invitation and downloads that wallet.'}));
        family.appendChild(btn('Create family from this phone','primary block',function(){performSyncAction(async function(){var result=await WalletCloud.createFamily(toRecords());state.familyInvite=result;save();toast('Family code: '+result.code);});}));
        var join=h('input',{attr:{type:'text',placeholder:'6-character family code',maxlength:'10'}});family.appendChild(join);
        family.appendChild(btn('Join existing family','soft block',function(){performSyncAction(async function(){
          if(!confirm('Download the family wallet onto this phone? A recovery copy of the current local data will be kept.'))return;
          localStorage.setItem('wallet_v21_before_join',JSON.stringify(state));await WalletCloud.joinFamily(join.value);toast('Family connected');
        });}));
      }else{
        family.appendChild(h('p',{text:'Family: '+cloudStatus.familyId}));
        if(state.familyInvite && state.familyInvite.familyId===cloudStatus.familyId && state.familyInvite.expiresAt>Date.now())family.appendChild(h('p',{cls:'family-code',text:state.familyInvite.code}));
        family.appendChild(h('p',{cls:'hint',text:'Changes synchronize automatically. Allocation entries are separate records, so additions from both phones accumulate.'}));
        family.appendChild(btn('Show / renew invitation','soft block',function(){performSyncAction(async function(){var result=await WalletCloud.invite();state.familyInvite=result;save();toast('Family code: '+result.code);});}));
        family.appendChild(btn('Retry pending changes','ghost block',function(){performSyncAction(function(){return WalletCloud.flush();});}));
      }main.appendChild(family);
    }
    var backup=card('Backup & migration');
    backup.appendChild(btn('Export full JSON backup','soft block',exportBackup));
    var inp=h('input',{attr:{type:'file',accept:'.json,.xlsx'}});inp.onchange=function(){var f=inp.files[0];if(!f)return;performSyncAction(function(){return /\.xlsx$/i.test(f.name)?importLegacyXlsx(f):restoreBackupFile(f);});};
    backup.appendChild(h('p',{cls:'hint',text:'Import a JSON backup or an Excel export from v2.0 before creating the Firebase family. Keep the old APK installed until your data is transferred.'}));
    backup.appendChild(inp);main.appendChild(backup);
  }
  /* ======================= 11. WIRING + BOOT ============================= */

  document.querySelectorAll(".drawer-item[data-screen]").forEach(function (b) {
    b.onclick = function () { go(b.dataset.screen); };
  });
  $("menuBtn").onclick = openDrawer;
  $("drawerOverlay").onclick = closeDrawer;
  $("exportBtnTop").onclick = exportXlsx;
  $("exportXlsx").onclick = function () { closeDrawer(); exportXlsx(); };
  $("exportGoogleSheets").onclick=function(){closeDrawer();go("sheets");};
  $("exportPdf").onclick=function(){closeDrawer();exportPdf();};
  $("exportCsv").onclick = function () { closeDrawer(); exportCsv(); };
  $("fab").onclick = function () { openExpense(); };

  $("monthPrev").onclick = function () { state.month = shiftMonth(state.month, -1); save(); render(); };
  $("monthNext").onclick = function () { state.month = shiftMonth(state.month, 1); save(); render(); };
  $("monthLabel").onclick = function () {
    openDrawer();
    setTimeout(function () { $("monthPicker").focus(); }, 120);
  };

  $("exCancel").onclick = closeExpense;
  $("expenseForm").onsubmit = function (ev) { ev.preventDefault(); saveExpense(false); };
  $("exSaveAdd").onclick = function () { saveExpense(true); };
  $("exMoreToggle").onclick = function () { setMore($("exMoreWrap").classList.contains("hidden")); };
  wireSeg("exPocketSeg", "exPocket", updatePayerInfo);
  wireSeg("exMethodSeg", "exMethod", methodHint);
  wireVoice();
  $("exCatSearch").oninput = function () { renderCategoryChips(null, this.value); };
  $("exCatSearch").onkeydown = function (ev) {
    if (ev.key === "Enter") {
      ev.preventDefault();
      var b = $("exCategoryChips").querySelector(".chip");
      if (b) b.click();
    }
  };
  $("exForOther").onchange = function () {
    $("exOtherNameWrap").classList.toggle("hidden", !this.checked);
  };

  $("monthPicker").onchange = function () { state.month = this.value || thisMonth(); save(); go("left"); };
  $("currencyInput").onchange = function () {
    state.currency = (this.value || "EGP").trim() || "EGP";
    state.curUpdatedAt = Date.now();
    commit("Currency set to " + state.currency);
  };
  $("resetBtn").onclick = function () {
    if (cloudStatus.familyId) { toast("Sign out before erasing local data"); return; }
    if (!confirm("Erase ALL wallet data on this phone?\n\nThis cannot be undone. The sync connection is kept.")) return;
    var keepSync = state.sync;
    localStorage.removeItem(KEY);
    state = load();
    state.sync = keepSync || state.sync;
    save();
    go("left");
  };

  var exitDone = false;
  function appExit() {
    var A = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
    if (A && A.exitApp) { A.exitApp(); return; }
    /* A browser tab cannot close itself — say it once, not twice. */
    if (exitDone) return;
    exitDone = true;
    toast("Saved — safe to close this tab");
    setTimeout(function () { exitDone = false; }, 1000);
  }
  $("saveExitBtn").onclick = function () {
    closeDrawer();
    save();
    if (syncCfgOk() && navigator.onLine) {
      toast("Saving & syncing…");
      /* Cancel the 6 s fallback once the sync settles, or it fires later and
         announces a second "save" that never happened. */
      var exitTimer = setTimeout(appExit, 6000);
      syncNow(true).then(function () { clearTimeout(exitTimer); appExit(); },
                         function () { clearTimeout(exitTimer); appExit(); });
    } else {
      toast(syncCfgOk() ? "Saved (offline — will sync later)" : "Saved");
      setTimeout(appExit, 700);
    }
  };

  applyTheme();
  buildThemeRow();
  render();
  initializeCloud();

  (function hideSplash() {
    var sp = $("splash");
    if (!sp) return;
    setTimeout(function () {
      sp.classList.add("gone");
      setTimeout(function () { if (sp.parentNode) sp.parentNode.removeChild(sp); }, 500);
    }, 600);
  })();

  window.__wallet = {
    exportXlsx: exportXlsx, exportCsv: exportCsv, exportPdf: exportPdf, calc: calc, buildRows: buildRows, buildGoogleSheetsReport: buildGoogleSheetsReport, toCsv: toCsv,
    toRecords: toRecords, fromRecords: fromRecords, mergeRecords: mergeRecords,
    syncNow: syncNow, state: function () { return state; }, go: go, applySetup: applySetup, commit: commit
  };
})();
