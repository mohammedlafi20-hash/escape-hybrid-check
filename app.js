"use strict";

/**
 * واجهة تطبيق كراجي — فورد إسكيب الهجينة (2005-2008) — الإصدار v0.6.4
 * تدير الاتصال المستمر بقطعة KONNWEI KW906، الفحص الشامل، تسجيل الرحلات والتشخيص الحركي أثناء السير،
 * الحساسات الحية، سجل المصاريف والوقود وتذكير الزيت بالدينار الأردني، وحفظ التحذيرات الخطيرة لكل سيارة.
 */

(function () {
  const Engine = window.FordDiagEngine;
  const DtcDb = window.FordDtcDb;
  const Sensors = window.FordSensors;
  const Trips = window.FordTripRecorder;
  const Costs = window.FordCosts;
  const Mechanic = window.FordMechanicMode;

  const STORAGE_KEY = "karaji_escape_v1";
  const TRIPS_KEY = "karaji_escape_trips_v1";
  const COSTS_KEY = "karaji_escape_costs_v1";
  const COSTS_OLD_KEY = "karaji_escape_costs_old_v1";
  const COSTS_DRAFT_KEY = "karaji_escape_costs_draft_v1";
  const COSTS_META_KEY = "karaji_escape_costs_meta_v1";

  const appState = {
    link: null,
    elm: null,
    connected: false,
    busy: false,
    activeCarKey: "car_default",
    lastScan: null,
    lastSensorRound: null,
    liveSensorsActive: false,
    liveSensorsStartedAt: 0,
    activeTripSession: null,
    viewedTrip: null,
    savedTrips: loadSavedTrips(),
    bleLogs: [],
    store: loadStore(),
    costsLedger: loadCostsLedger(),
    costsMeta: loadCostsMeta(),
    costForm: {
      editingId: null,
      type: "FUEL",
      tankFull: null, // null = لم يُختر بعد (لا افتراضي مسبق)
      fuelInputMode: "L", // "L" لترات أو "P" سعر اللتر
      savingLock: false,
      pendingCandidate: null
    },
    pendingFuelDeleteId: null,
    lastUndoToken: null,
    pendingCostsImport: null,
    sensorsLoop: null, // وعد حلقة الحساسات الحية ما دامت تقرأ
    mechPlan: null
  };

  const mech = Mechanic.createMechanicMode({
    storage: window.localStorage,
    onChange: () => renderMechanicMode()
  });

  function loadSavedTrips() {
    try {
      const raw = localStorage.getItem(TRIPS_KEY);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr : [];
    } catch (_) {
      return [];
    }
  }

  function saveTripsStore() {
    try {
      localStorage.setItem(TRIPS_KEY, JSON.stringify(appState.savedTrips));
      return true;
    } catch (_) {
      return false;
    }
  }

  function loadCostsLedger() {
    try {
      const raw = localStorage.getItem(COSTS_KEY) || localStorage.getItem(COSTS_OLD_KEY);
      if (!raw) return Costs.createDefaultLedger();
      if (raw.startsWith("#HDCOSTS|")) {
        return Costs.parseHdCostsText(raw).ledger;
      }
      return Costs.ensureLedgerShape(JSON.parse(raw));
    } catch (_) {
      return Costs.createDefaultLedger();
    }
  }

  /**
   * حفظ آمن لسجل المصاريف في ملف منفصل عن الفحص، مع الاحتفاظ بالنسخة السابقة كـ .old
   * والتحقق من نجاح الكتابة قبل تأكيد الحفظ للمستخدم.
   */
  function saveCostsLedger() {
    try {
      const prev = localStorage.getItem(COSTS_KEY);
      const serialized = Costs.serializeHdCostsText(appState.costsLedger);
      localStorage.setItem(COSTS_KEY, serialized);
      if (prev) {
        try {
          localStorage.setItem(COSTS_OLD_KEY, prev);
        } catch (_) {}
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  function loadCostsMeta() {
    try {
      const raw = localStorage.getItem(COSTS_META_KEY);
      return raw ? JSON.parse(raw) : { lastExternalCopyMs: 0 };
    } catch (_) {
      return { lastExternalCopyMs: 0 };
    }
  }

  function saveCostsMeta() {
    try {
      localStorage.setItem(COSTS_META_KEY, JSON.stringify(appState.costsMeta));
    } catch (_) {}
  }

  function defaultStore() {
    return {
      schema: 1,
      activeCarKey: "car_default",
      cars: {
        car_default: {
          driverFlags: { stopSeen: false, brakeSeen: false, batt12Seen: false, crashSeen: false },
          savedWarnings: []
        }
      },
      savedScans: [] // أحدث 25 فحصاً محفوظاً على الهاتف
    };
  }

  function loadStore() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultStore();
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return defaultStore();
      parsed.cars = parsed.cars || defaultStore().cars;
      parsed.savedScans = Array.isArray(parsed.savedScans) ? parsed.savedScans : [];
      parsed.activeCarKey = parsed.activeCarKey || "car_default";
      return parsed;
    } catch (_) {
      return defaultStore();
    }
  }

  function saveStore() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(appState.store));
      return true;
    } catch (_) {
      return false;
    }
  }

  function ensureCarRecord(carKey) {
    if (!appState.store.cars[carKey]) {
      appState.store.cars[carKey] = {
        driverFlags: { stopSeen: false, brakeSeen: false, batt12Seen: false, crashSeen: false },
        savedWarnings: []
      };
    }
    return appState.store.cars[carKey];
  }

  function currentCarRecord() {
    return ensureCarRecord(appState.activeCarKey);
  }

  function el(id) {
    return document.getElementById(id);
  }

  function appendBleLog(line) {
    const ts = new Date().toLocaleTimeString("en-GB", { hour12: false });
    appState.bleLogs.push(`[${ts}] ${line}`);
    if (appState.bleLogs.length > 600) {
      appState.bleLogs = appState.bleLogs.slice(-600);
    }
    const box = el("raw-ble-log");
    if (box) {
      box.textContent = appState.bleLogs.join("\n");
      box.scrollTop = box.scrollHeight;
    }
  }

  function setProgress(msg) {
    const banner = el("progress-banner");
    const txt = el("progress-text");
    if (!msg) {
      banner.classList.add("hidden");
      txt.textContent = "";
    } else {
      txt.textContent = msg;
      banner.classList.remove("hidden");
    }
  }

  const keepAwake = window.FordKeepAwake.createKeepAwake({
    nav: navigator,
    doc: document,
    storage: localStorage,
    onChange: renderAwakeStatus
  });

  // لا يُنتظر الطلب حتى لا يؤخر الفحص، وليقع داخل لمسة الزر كما يشترط بعض نسخ WebKit
  function acquireWakeLock() {
    keepAwake.on();
  }

  function releaseWakeLock() {
    keepAwake.off();
  }

  function renderAwakeStatus() {
    const text = {
      held: "",
      tried: "لم يقبل الهاتف الطلب القياسي لإبقاء الشاشة مضاءة، واستُعمل أمر Bluefy ولا يُعلم أثره. راقب الشاشة قبل أن تتحرك.",
      refused: "رفض الهاتف إبقاء الشاشة مضاءة، وقد تنطفئ فينقطع التسجيل. والسيارة واقفة: أوقف وضع الطاقة المنخفضة، واجعل القفل التلقائي «أبداً»."
    }[keepAwake.status()];
    el("trip-awake-status").textContent = text || "";
    el("trip-awake-status").classList.toggle("hidden", !text);
  }

  async function runAwakeTest() {
    const out = el("awake-test-status");
    if (appState.activeTripSession || appState.busy) {
      out.textContent = "انتظر انتهاء العملية الجارية ثم أعد الفحص.";
      return;
    }
    el("btn-awake-test").disabled = true;
    const res = await keepAwake.runTest({
      onTick: (left) => {
        out.textContent = `لا تلمس الهاتف... بقي ${left} ثانية.`;
      }
    });
    el("btn-awake-test").disabled = false;
    out.textContent = res.stayedOn
      ? "بقيت الشاشة مضاءة 75 ثانية. يُعتدّ بهذا إن كان القفل التلقائي دقيقة أو أقل."
      : res.switched
        ? "انطفأت الشاشة أو غادرتَ الصفحة. بُدّلت طريقة Bluefy، فأعد الفحص مرة. فإن انطفأت ثانية فاجعل القفل التلقائي «أبداً» أثناء الرحلة."
        : "انطفأت الشاشة أو غادرتَ الصفحة. اجعل القفل التلقائي «أبداً» أثناء الرحلة.";
  }

  // ---- التنقل بين التبويبات ----

  function switchMainTab(tabName) {
    if (tabName !== "sensors" && appState.liveSensorsActive) {
      stopSensorsLive("تم إيقاف التحديث الحي لمغادرة شاشة الحساسات.");
    }
    const allPanels = ["home", "check", "trip", "sensors", "costs", "more"];
    for (const p of allPanels) {
      const node = el(`tab-${p}`);
      if (node) node.classList.toggle("hidden", p !== tabName);
    }
    document.querySelectorAll(".nav-tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tabName);
    });
    el("btn-more").classList.toggle("active", tabName === "more");
  }

  function switchSubTab(subName) {
    if (subName === "trip") {
      switchMainTab("trip");
      return;
    }
    const subs = ["wrong", "codes", "battery", "selftest", "fullread"];
    for (const s of subs) {
      const node = el(`subtab-${s}`);
      if (node) node.classList.toggle("hidden", s !== subName);
    }
    document.querySelectorAll(".subtab-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.subtab === subName);
    });
  }

  // ---- حفظ التحذيرات الخطيرة وتحديث الأشرطة ----

  function recordSeriousWarningsFromScan(scan) {
    const rec = ensureCarRecord(scan.car.carKey);
    const dateStr = new Date().toLocaleDateString("ar-JO", {
      year: "numeric",
      month: "short",
      day: "numeric"
    });

    for (const ce of scan.codesResult.entries) {
      if (ce.code === "P1000") continue;
      const ex = ce.info.explain;
      const lvl = ex ? ex.driveLevel : ce.info.level === DtcDb.LEVEL.URGENT ? 3 : 2;
      if (lvl >= 3) {
        const exists = rec.savedWarnings.find((w) => w.code === ce.code);
        const item = {
          code: ce.code,
          level: lvl,
          date: dateStr,
          title: `${ce.code}: ${ex ? ex.title : ce.info.text}`,
          drive: ex ? ex.driveText : DtcDb.driveHint(lvl),
          action: ex ? ex.tell : ce.info.hint
        };
        if (exists) {
          Object.assign(exists, item);
        } else {
          rec.savedWarnings.push(item);
        }
      }
    }
    return saveStore();
  }

  function saveScanToLocalHistory(scan, isFullRead, typeLabel) {
    const entry = {
      id: "scan_" + Date.now(),
      timestamp: scan.timestamp,
      type: typeLabel || (isFullRead ? "قراءة كاملة" : "فحص شامل"),
      carSummary: scan.car.summary,
      maskedVin: scan.car.maskedVin,
      verdictTag: scan.verdict.tag,
      headline: scan.verdict.head,
      codes: scan.analysis.distinctCodes,
      mechanicReport: scan.mechanicReport,
      rawCsv: isFullRead ? scan.rawCsv : ""
    };
    appState.store.savedScans.unshift(entry);
    if (appState.store.savedScans.length > 25) {
      appState.store.savedScans = appState.store.savedScans.slice(0, 25);
    }
    saveStore();
    renderSavedScansList();
  }

  // ---- عرض الواجهة ----

  function renderConnectionState() {
    const badge = el("conn-badge");
    if (appState.connected && appState.link) {
      badge.className = "status-badge ok";
      badge.textContent = `متصل: ${appState.link.describe()}`;
      el("connect-controls").classList.add("hidden");
      el("scan-controls").classList.remove("hidden");
    } else {
      badge.className = "status-badge";
      badge.textContent = "غير متصل";
      el("connect-controls").classList.remove("hidden");
      el("scan-controls").classList.add("hidden");
    }
  }

  function renderDriverFlags() {
    const f = currentCarRecord().driverFlags;
    el("chk-stop-seen").checked = Boolean(f.stopSeen);
    el("chk-brake-seen").checked = Boolean(f.brakeSeen);
    el("chk-batt12-seen").checked = Boolean(f.batt12Seen);
    el("chk-crash-seen").checked = Boolean(f.crashSeen);
  }

  function renderPersistentWarningsAndHomeVerdict() {
    const rec = currentCarRecord();
    const warnings = rec.savedWarnings || [];

    // شريط التحذير العلوي الدائم
    const topBar = el("persistent-warning-bar");
    const topTxt = el("persistent-warning-text");
    if (warnings.length > 0) {
      const codes = warnings.map((w) => w.code).join("، ");
      topTxt.textContent = `تحذير خطير محفوظ لهذه السيارة (${codes}): راجع مختص هايبرد ولا تلمس كابلات الجهد العالي البرتقالية. للفحص أثناء السير ابدأ «تسجيل رحلة» قبل التحرك وضع الهاتف جانباً.`;
      topBar.classList.remove("hidden");
    } else {
      topTxt.textContent =
        "تنبيه سلامة: التطبيق للقراءة فقط ما دام وضع الميكانيكي مقفلاً. للفحص أثناء القيادة ابدأ «تسجيل رحلة» قبل التحرك وضع الهاتف جانباً دون الانشغال بالشاشة.";
      topBar.classList.remove("hidden");
    }

    // قائمة التحذيرات المحفوظة في الرئيسية
    const swCard = el("saved-warnings-card");
    const swList = el("saved-warnings-list");
    swList.innerHTML = "";
    if (warnings.length > 0) {
      swCard.classList.remove("hidden");
      for (const w of warnings) {
        const li = document.createElement("li");
        li.className = "note-item-danger";
        li.textContent = `${w.title} (مسجل في ${w.date})`;
        swList.appendChild(li);
      }
    } else {
      swCard.classList.add("hidden");
    }

    // بطاقة الحكم على الرئيسية
    const verdict = appState.lastScan
      ? Engine.buildHomeVerdict(true, appState.lastScan.analysis, warnings)
      : Engine.buildHomeVerdict(false, null, warnings);

    const vCard = el("home-verdict-card");
    vCard.className = `card verdict-card ${verdict.tone}`;
    el("verdict-tag").textContent = verdict.tag;
    el("verdict-head").textContent = verdict.head;
    el("verdict-body").textContent = verdict.body;
  }

  function renderScanResults(scan) {
    if (!scan) return;

    el("car-id-chip").textContent = scan.car.maskedVin
      ? `${scan.car.summary} (${scan.car.maskedVin})`
      : scan.car.summary;

    // 1. ما العطل؟
    const sinceNode = el("since-clear-line");
    if (scan.live && scan.live.km_since_clear !== null) {
      const milPart =
        scan.live.km_with_mil !== null && scan.live.km_with_mil > 0
          ? ` | قطعت السيارة ${Math.round(scan.live.km_with_mil)} كم ولمبة المحرك مضاءة.`
          : "";
      sinceNode.textContent = `عدّاد كمبيوتر المحرك منذ آخر مسح/فصل بطارية: ${Math.round(
        scan.live.km_since_clear
      )} كم و ${scan.live.warmups_since_clear ?? "?"} دورة تسخين${milPart}`;
    } else {
      sinceNode.textContent = "";
    }

    const fBox = el("findings-container");
    fBox.innerHTML = "";
    if (scan.analysis.findings.length === 0) {
      const p = document.createElement("p");
      p.className = "muted-note";
      p.textContent =
        "لم تُسجّل أعطال أو قراءات خارج الحدود في الوحدات المستجيبة. تذكّر أن هذا لا يغني عن الفحص الميكانيكي.";
      fBox.appendChild(p);
    } else {
      scan.analysis.findings.forEach((f, idx) => {
        const div = document.createElement("div");
        div.className = `finding-item lvl-${f.level}`;

        const head = document.createElement("div");
        head.className = "finding-head";

        const title = document.createElement("span");
        title.className = "finding-title";
        title.textContent = `${idx + 1}. ${f.title}`;

        const meta = document.createElement("span");
        meta.className = "finding-meta";
        meta.textContent = f.confidence;

        head.appendChild(title);
        head.appendChild(meta);
        div.appendChild(head);

        const why = document.createElement("p");
        why.className = "finding-line";
        why.innerHTML = `<strong>السبب:</strong> `;
        why.appendChild(document.createTextNode(f.why));
        div.appendChild(why);

        if (f.drive) {
          const drv = document.createElement("p");
          drv.className = "finding-line";
          drv.innerHTML = `<strong>القيادة:</strong> `;
          drv.appendChild(document.createTextNode(f.drive));
          div.appendChild(drv);
        }

        if (f.action) {
          const act = document.createElement("p");
          act.className = "finding-line";
          act.innerHTML = `<strong>الإجراء الأول:</strong> `;
          act.appendChild(document.createTextNode(f.action));
          div.appendChild(act);
        }

        fBox.appendChild(div);
      });
    }

    // اللقطة المجمدة Freeze Frame
    const ffCard = el("freeze-frame-card");
    const ffBody = el("freeze-frame-body");
    if (scan.freezeFrame) {
      ffCard.classList.remove("hidden");
      const ff = scan.freezeFrame;
      ffBody.textContent = `سُجلت اللقطة عند تخزين الكود ${ff.code} — حرارة المحرك وقتها: ${
        ff.coolantC !== null ? ff.coolantC + " °C" : "غير مقروء"
      } | السرعة: ${ff.speedKmh !== null ? ff.speedKmh + " كم/س" : "غير مقروء"} | دوران المحرك: ${
        ff.rpm !== null ? ff.rpm + " rpm" : "غير مقروء"
      }.`;
    } else {
      ffCard.classList.add("hidden");
    }

    // 2. تبويب الأعطال
    const cBox = el("codes-container");
    cBox.innerHTML = "";
    for (const u of scan.codesResult.units) {
      const groupTitle = document.createElement("h3");
      groupTitle.textContent = `[${u.addr}] ${u.ecuName}`;
      cBox.appendChild(groupTitle);

      if (!u.answeredAny) {
        const msg = document.createElement("div");
        msg.className = "finding-item lvl-2";
        msg.textContent = "غير مقروء: لم ترد هذه الوحدة على طلبات الأعطال (أعطالها مجهولة وليست صفراً).";
        cBox.appendChild(msg);
        continue;
      }

      if (u.entries.length === 0) {
        const msg = document.createElement("div");
        const missingOwn = /^7E0|7E1|745$/.test(u.addr) && !u.ownRead;
        msg.className = missingOwn ? "finding-item lvl-2" : "finding-item";
        msg.textContent = missingOwn
          ? "لا توجد أكواد في القائمة القياسية، لكن قائمة فورد الخاصة (1800FF00) لم تُقرأ فلا يُستبعد وجود أكواد هايبرد."
          : "لا توجد أكواد مسجلة في هذه الوحدة (القائمة القياسية وقائمة فورد الخاصة مقروءتان).";
        cBox.appendChild(msg);
        continue;
      }

      for (const ce of u.entries) {
        const card = document.createElement("div");
        card.className =
          "dtc-card" + (ce.info.level === DtcDb.LEVEL.URGENT ? " urgent" : "");

        const top = document.createElement("div");
        top.className = "dtc-top";

        const codeSpan = document.createElement("span");
        codeSpan.className = "dtc-code";
        codeSpan.textContent = ce.subByte ? `${ce.code}-${ce.subByte}` : ce.code;

        const listNames = ce.labels
          .map((l) =>
            l === "stored"
              ? "مخزن"
              : l === "pending"
                ? "معلّق"
                : l === "permanent"
                  ? "دائم"
                  : "قائمة فورد الخاصة"
          )
          .join(" + ");
        const stAr = Engine.statusByteArabic(ce.status);

        const tags = document.createElement("span");
        tags.className = "dtc-tags";
        tags.textContent = `${ce.info.system} | ${listNames}${stAr ? " — " + stAr : ""}`;

        top.appendChild(codeSpan);
        top.appendChild(tags);
        card.appendChild(top);

        const desc = document.createElement("p");
        desc.className = "finding-line";
        desc.innerHTML = `<strong>الوصف:</strong> `;
        desc.appendChild(document.createTextNode(ce.info.text));
        card.appendChild(desc);

        const ex = ce.info.explain;
        if (ex) {
          const drv = document.createElement("p");
          drv.className = "finding-line";
          drv.innerHTML = `<strong>الحكم:</strong> `;
          drv.appendChild(document.createTextNode(`${DtcDb.driveLabel(ex.driveLevel)} — ${ex.driveText}`));
          card.appendChild(drv);

          const details = document.createElement("details");
          details.className = "mechanic-details";
          const sum = document.createElement("summary");
          sum.textContent = "تفاصيل الميكانيكي والأسباب المحتملة والكلفة التقديرية";
          details.appendChild(sum);

          const pOwner = document.createElement("p");
          pOwner.className = "finding-line";
          pOwner.textContent = `ماذا يعني: ${ex.owner} ${ex.reaction}`;
          details.appendChild(pOwner);

          const pTell = document.createElement("p");
          pTell.className = "finding-line";
          pTell.innerHTML = `<strong>قل للميكانيكي:</strong> `;
          pTell.appendChild(document.createTextNode(ex.tell));
          details.appendChild(pTell);

          if (ex.causes && ex.causes.length > 0) {
            const ul = document.createElement("ul");
            ul.className = "causes-list";
            for (const c of ex.causes) {
              const li = document.createElement("li");
              li.textContent = `${c.name} (الاحتمال: ${c.likelihood}) — طريقة التأكد: ${c.confirm}`;
              ul.appendChild(li);
            }
            details.appendChild(ul);
          }

          if (ex.tsb) {
            const pTsb = document.createElement("p");
            pTsb.className = "finding-line";
            pTsb.innerHTML = `<strong>نشرة/استدعاء فورد:</strong> `;
            pTsb.appendChild(document.createTextNode(ex.tsb));
            details.appendChild(pTsb);
          }

          if (ex.costLow !== null && ex.costHigh !== null) {
            const pCost = document.createElement("p");
            pCost.className = "finding-line";
            pCost.innerHTML = `<strong>الكلفة التقديرية (استرشادية):</strong> `;
            pCost.appendChild(
              document.createTextNode(`${ex.costLow} إلى ${ex.costHigh} دينار أردني. ${ex.costNote}`)
            );
            details.appendChild(pCost);
          } else if (ex.costNote) {
            const pCost = document.createElement("p");
            pCost.className = "finding-line";
            pCost.textContent = `الكلفة التقديرية: ${ex.costNote}`;
            details.appendChild(pCost);
          }

          card.appendChild(details);
        } else if (ce.info.hint) {
          const hint = document.createElement("p");
          hint.className = "finding-line";
          hint.innerHTML = `<strong>ما يُفحص أولاً:</strong> `;
          hint.appendChild(document.createTextNode(ce.info.hint));
          card.appendChild(hint);
        }

        cBox.appendChild(card);
      }
    }

    const combAdvice = DtcDb.combinedCodeAdvice(scan.analysis.distinctCodes);
    const combBox = el("combined-advice-box");
    const combList = el("combined-advice-list");
    combList.innerHTML = "";
    if (combAdvice.length > 0) {
      combBox.classList.remove("hidden");
      for (const a of combAdvice) {
        const li = document.createElement("li");
        li.textContent = a;
        combList.appendChild(li);
      }
    } else {
      combBox.classList.add("hidden");
    }

    // 3. البطارية والتبريد
    renderBatteryTab(scan.live);

    // 4. الفحص الذاتي والجاهزية
    renderSelfTestTab(scan.readiness, scan.mode06);

    // 5. القراءة الكاملة
    el("fullread-preview").textContent = scan.mechanicReport;
  }

  function renderBatteryTab(lv) {
    const grid = el("battery-grid");
    grid.innerHTML = "";
    const fmt = (v, d, u) => (v === null || v === undefined ? null : `${v.toFixed(d)} ${u}`);

    const items = [
      ["شحن بطارية الهايبرد (SoC)", lv ? fmt(lv.soc, 1, "%") : null],
      ["فولتية البطارية (745)", lv ? fmt(lv.pack_v, 1, "V") : null],
      ["فولتية البطارية من القير (7E1)", lv ? fmt(lv.pack_v_tcm, 1, "V") : null],
      ["فرق جهد المجموعات", lv ? fmt(lv.mod_delta, 2, "V") : null],
      [
        "حرارة الخلايا (أعلى / متوسط / أدنى)",
        lv && lv.mod_tmax !== null
          ? `${lv.mod_tmax} / ${Math.round(lv.mod_tavg)} / ${lv.mod_tmin} °C`
          : null
      ],
      ["حد تيار الشحن المسموح", lv ? fmt(lv.chg_lim, 1, "A") : null],
      ["حد تيار التفريغ المسموح", lv ? fmt(lv.dis_lim, 1, "A") : null],
      ["حرارة تبريد الإلكترونيات (MECS)", lv ? fmt(lv.mect, 0, "°C") : null],
      ["حرارة ملف محرك الدفع", lv ? fmt(lv.mot_t, 0, "°C") : null],
      ["حرارة ملف المولّد", lv ? fmt(lv.gen_t, 0, "°C") : null],
      ["حرارة زيت القير الهجين (eCVT)", lv ? fmt(lv.tft, 1, "°C") : null],
      ["حرارة سائل تبريد المحرك", lv ? fmt(lv.engine_c, 0, "°C") : null],
      ["سرعة دوران المحرك", lv ? fmt(lv.rpm, 0, "rpm") : null],
      [
        "تصحيح الوقود (قصير / طويل / مجموع)",
        lv && (lv.stft !== null || lv.ltft !== null)
          ? `${lv.stft !== null ? (lv.stft >= 0 ? "+" : "") + lv.stft.toFixed(1) + "%" : "?"} / ${
              lv.ltft !== null ? (lv.ltft >= 0 ? "+" : "") + lv.ltft.toFixed(1) + "%" : "?"
            } / ${
              lv.total_trim !== null
                ? (lv.total_trim >= 0 ? "+" : "") + lv.total_trim.toFixed(1) + "%"
                : "?"
            }`
          : null
      ],
      [
        "فولتية بطارية 12V",
        lv && lv.aux_v !== null
          ? `${lv.aux_v.toFixed(2)} V${lv.aux_from_adapter ? " (من القطعة)" : ""}`
          : null
      ]
    ];

    for (const [label, val] of items) {
      const box = document.createElement("div");
      box.className = "kv-item";
      const spL = document.createElement("span");
      spL.className = "kv-label";
      spL.textContent = label;
      const spV = document.createElement("span");
      if (val === null) {
        spV.className = "kv-value unknown";
        spV.textContent = "غير مقروء";
      } else {
        spV.className = "kv-value";
        spV.textContent = val;
      }
      box.appendChild(spL);
      box.appendChild(spV);
      grid.appendChild(box);
    }

    const notesList = el("battery-notes-list");
    notesList.innerHTML = "";
    const notes = Engine.buildBatteryNotes(lv);
    if (notes.length === 0) {
      const li = document.createElement("li");
      li.className = "muted-note";
      li.textContent = "تعذرت قراءة قيم البطارية؛ تأكد أن السيارة في وضع READY.";
      notesList.appendChild(li);
    } else {
      for (const n of notes) {
        const li = document.createElement("li");
        if (n.tone === "danger") li.className = "note-item-danger";
        else if (n.tone === "warn") li.className = "note-item-warn";
        li.textContent = n.text;
        notesList.appendChild(li);
      }
    }
  }

  function renderSelfTestTab(readiness, mode06) {
    const sum = el("readiness-summary");
    const rBody = el("readiness-tbody");
    rBody.innerHTML = "";

    if (!readiness) {
      sum.textContent = "غير مقروء.";
    } else {
      sum.textContent = `لمبة المحرك (MIL): ${
        readiness.mil ? "مضاءة (ON)" : "مطفأة"
      } | عدد أكواد الانبعاثات المسجلة: ${readiness.count}`;
      for (const m of readiness.monitors) {
        const tr = document.createElement("tr");
        const td1 = document.createElement("td");
        td1.textContent = m.name;
        const td2 = document.createElement("td");
        const badge = document.createElement("span");
        badge.className = "status-badge " + (m.done ? "ok" : "warn");
        badge.textContent = m.done ? "مكتمل" : "غير جاهز بعد";
        td2.appendChild(badge);
        tr.appendChild(td1);
        tr.appendChild(td2);
        rBody.appendChild(tr);
      }
    }

    const mBody = el("mode06-tbody");
    mBody.innerHTML = "";
    if (!mode06 || mode06.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 4;
      td.className = "muted-note";
      td.textContent = "لا توجد نتائج اختبارات قطع (Mode 06) مقروءة.";
      tr.appendChild(td);
      mBody.appendChild(tr);
    } else {
      for (const t of mode06) {
        const tr = document.createElement("tr");

        const tdName = document.createElement("td");
        tdName.textContent = `${t.midName} (#${t.tid.toString(16).toUpperCase().padStart(2, "0")})`;

        const tdVal = document.createElement("td");
        tdVal.className = "mono";
        tdVal.textContent = String(t.value);

        const tdRange = document.createElement("td");
        tdRange.className = "mono";
        tdRange.textContent = t.status === "not_run" ? "—" : `${t.min} .. ${t.max}`;

        const tdRes = document.createElement("td");
        const badge = document.createElement("span");
        if (t.status === "not_run") {
          badge.className = "status-badge";
          badge.textContent = "لم يُختبر بعد";
        } else if (t.status === "pass") {
          badge.className = "status-badge ok";
          badge.textContent = "ضمن النطاق";
        } else {
          badge.className = "status-badge danger";
          badge.textContent = "خارج النطاق (راسب)";
        }
        tdRes.appendChild(badge);

        tr.appendChild(tdName);
        tr.appendChild(tdVal);
        tr.appendChild(tdRange);
        tr.appendChild(tdRes);
        mBody.appendChild(tr);
      }
    }
  }

  function renderSavedScansList() {
    const box = el("saved-scans-list");
    box.innerHTML = "";
    const list = appState.store.savedScans || [];
    if (list.length === 0) {
      const p = document.createElement("p");
      p.className = "muted-note";
      p.textContent = "لا توجد فحوص محفوظة على الهاتف بعد.";
      box.appendChild(p);
      return;
    }

    for (const item of list) {
      const row = document.createElement("div");
      row.className = "saved-scan-row";

      const info = document.createElement("div");
      const dt = new Date(item.timestamp).toLocaleString("ar-JO");
      info.innerHTML = `<strong>${item.type}</strong> — ${dt}<br/><span class="muted-note">${
        item.verdictTag
      } | الأكواد: ${item.codes && item.codes.length ? item.codes.join("، ") : "لا يوجد"}</span>`;

      const btns = document.createElement("div");
      btns.className = "button-row";

      const btnCopy = document.createElement("button");
      btnCopy.type = "button";
      btnCopy.className = "btn btn-secondary btn-sm";
      btnCopy.textContent = "نسخ";
      btnCopy.addEventListener("click", () => {
        const fullTxt =
          item.mechanicReport + (item.rawCsv ? "\n\n--- الردود الخام (CSV) ---\n" + item.rawCsv : "");
        copyTextWithToast(fullTxt, "backup-toast", "تم نسخ الفحص المحفوظ.");
      });

      const btnDl = document.createElement("button");
      btnDl.type = "button";
      btnDl.className = "btn btn-secondary btn-sm";
      btnDl.textContent = "تنزيل";
      btnDl.addEventListener("click", () => {
        const fullTxt =
          item.mechanicReport + (item.rawCsv ? "\n\n--- الردود الخام (CSV) ---\n" + item.rawCsv : "");
        downloadTextFile(
          fullTxt,
          `escape-scan-${item.timestamp.slice(0, 19).replace(/[:T]/g, "-")}.txt`
        );
      });

      btns.appendChild(btnCopy);
      btns.appendChild(btnDl);
      row.appendChild(info);
      row.appendChild(btns);
      box.appendChild(row);
    }
  }

  // ---- إجراءات الاتصال والفحص ----

  function onLinkLost() {
    mech.lock("أُقفل وضع الميكانيكي لانقطاع البلوتوث.");
    stopSensorsLive("انقطع اتصال البلوتوث مع القطعة.");
    appState.connected = false;
    renderConnectionState();
  }

  async function startSession(linkInstance, autoRunScan = true) {
    if (appState.busy) return;
    appState.busy = true;
    mech.lock("أُقفل وضع الميكانيكي لبدء اتصال جديد.");
    acquireWakeLock();

    try {
      if (appState.link) {
        appState.link.close();
      }
      setProgress("جاري الاتصال بقطعة الفحص وتهيئة بروتوكول CAN...");
      await linkInstance.connect();

      const elm = new Engine.Elm327Session(linkInstance, appendBleLog);
      await elm.init("0");

      appState.link = linkInstance;
      appState.elm = elm;
      appState.connected = true;
      renderConnectionState();

      const car = await Engine.readCarIdentity(elm);
      appState.activeCarKey = car.carKey;
      appState.store.activeCarKey = car.carKey;
      ensureCarRecord(car.carKey);
      saveStore();

      renderDriverFlags();
      renderPersistentWarningsAndHomeVerdict();

      if (autoRunScan) {
        appState.busy = false;
        await executeScan(false);
        return;
      }
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      appendBleLog(`[خطأ اتصال] ${msg}`);
      alert(`تعذر الاتصال: ${msg}`);
      if (linkInstance) linkInstance.close();
      appState.connected = false;
      appState.link = null;
      appState.elm = null;
      renderConnectionState();
      releaseWakeLock();
    } finally {
      appState.busy = false;
      setProgress("");
    }
  }

  // يحفظ تحذيرات الفحص الخطيرة ثم يعرضه مع كل تحذير محفوظ للسيارة. تُرجع false إن فشل الحفظ.
  function applyScan(scan) {
    appState.activeCarKey = scan.car.carKey;
    appState.store.activeCarKey = scan.car.carKey;
    const rec = currentCarRecord();
    rec.maskedVin = scan.car.maskedVin; // لربط السيارة بسجل التدقيق قبل أي فحص في الجلسة التالية
    const saved = recordSeriousWarningsFromScan(scan);
    scan.analysis = Engine.analyzeFindings(
      scan.codesResult.entries,
      scan.live,
      scan.unread,
      rec.driverFlags,
      rec.savedWarnings,
      scan.readiness
    );
    scan.verdict = Engine.buildHomeVerdict(true, scan.analysis, rec.savedWarnings);
    scan.clearNote =
      mech.lastClearNote(scan.car.maskedVin) ||
      "لم يُمسح بهذا التطبيق أي كود من هذه السيارة، ولا يُعرف ما مُسح بجهاز آخر.";
    scan.mechanicReport = Engine.buildMechanicReportText(scan);
    appState.lastScan = scan;

    renderDriverFlags();
    renderPersistentWarningsAndHomeVerdict();
    renderScanResults(scan);
    return saved;
  }

  async function executeScan(isFullRead) {
    if (appState.busy) return;
    if (!appState.connected || !appState.elm) {
      alert("اتصل بقطعة KONNWEI أولاً (أو شغّل المحاكي).");
      return;
    }

    appState.busy = true;
    acquireWakeLock();
    try {
      const rec = currentCarRecord();
      const scan = await Engine.performFullScan(appState.elm, {
        includeMode06: true,
        includeFreezeFrame: true,
        driverFlags: rec.driverFlags,
        savedWarnings: rec.savedWarnings,
        onStep: (stepMsg) => setProgress(stepMsg)
      });

      // حفظ النتيجة فوراً على الهاتف قبل أي مشاركة (القاعدة 6 من الدليل)
      applyScan(scan);
      saveScanToLocalHistory(scan, isFullRead);

      if (isFullRead) {
        switchMainTab("check");
        switchSubTab("fullread");
        el("fullread-toast").textContent = "تم حفظ القراءة الكاملة على الهاتف بنجاح.";
      } else {
        switchMainTab("check");
        switchSubTab("wrong");
      }
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      appendBleLog(`[خطأ فحص] ${msg}`);
      alert(`توقف الفحص: ${msg}`);
    } finally {
      appState.busy = false;
      setProgress("");
    }
  }

  async function refreshBatteryOnly() {
    if (appState.busy) return;
    if (!appState.connected || !appState.elm) {
      alert("اتصل بقطعة KONNWEI أولاً.");
      return;
    }
    appState.busy = true;
    setProgress("جاري تحديث قراءات بطارية الهايبرد والتبريد...");
    try {
      const lv = await Engine.readHybridAndEngine(appState.elm);
      if (appState.lastScan) {
        appState.lastScan.live = lv;
      }
      renderBatteryTab(lv);
    } catch (err) {
      alert(`تعذر تحديث القراءات: ${err.message || err}`);
    } finally {
      appState.busy = false;
      setProgress("");
    }
  }

  async function disconnectSession() {
    mech.lock("أُقفل وضع الميكانيكي لقطع الاتصال.");
    stopSensorsLive();
    if (appState.link) {
      appState.link.close();
    }
    appState.connected = false;
    appState.link = null;
    appState.elm = null;
    releaseWakeLock();
    renderConnectionState();
  }

  // ---- شاشة الحساسات الحية (قراءة فقط والسيارة واقفة، بلا أحكام سليم/تالف) ----

  function renderSensorsSkeleton() {
    const container = el("sensors-groups-container");
    if (!container || !Sensors) return;
    container.innerHTML = "";

    for (const grp of Sensors.SENSOR_GROUPS) {
      const card = document.createElement("section");
      card.className = "card";

      const h2 = document.createElement("h2");
      h2.textContent = grp.title;
      card.appendChild(h2);

      const list = document.createElement("div");
      list.className = "sensor-list";

      for (const s of grp.sensors) {
        const item = document.createElement("div");
        item.className = "sensor-item";

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "sensor-summary-btn";
        btn.setAttribute("aria-expanded", "false");

        const colName = document.createElement("div");
        colName.className = "sensor-name-col";
        const spTitle = document.createElement("span");
        spTitle.className = "sensor-title";
        spTitle.textContent = s.name;
        const spReq = document.createElement("span");
        spReq.className = "sensor-req";
        spReq.textContent = `${s.ecu} / ${s.req}`;
        colName.appendChild(spTitle);
        colName.appendChild(spReq);

        const colVal = document.createElement("div");
        colVal.id = `sval-${s.key}`;
        colVal.className = "sensor-val-col unknown";
        colVal.textContent = "غير مقروء";

        const colRange = document.createElement("div");
        colRange.className = "sensor-range-col";
        const spRange = document.createElement("span");
        spRange.textContent = `النطاق: ${s.normalRange}`;
        const spCond = document.createElement("span");
        spCond.className = "sensor-cond";
        spCond.textContent = `الشرط: ${s.condition}`;
        colRange.appendChild(spRange);
        colRange.appendChild(spCond);

        btn.appendChild(colName);
        btn.appendChild(colVal);
        btn.appendChild(colRange);

        const detail = document.createElement("div");
        detail.className = "sensor-detail-box hidden";
        detail.innerHTML =
          `<p class="finding-line"><strong>وظيفة الحساس:</strong> ${s.about}</p>` +
          `<p class="finding-line"><strong>مصدر النطاق المرجعي:</strong> ${s.source}</p>` +
          `<p class="finding-line"><strong>إن كانت القراءة خارج النطاق (الفحوص الأبسط أولاً):</strong> ${s.ifOutside}</p>`;

        btn.addEventListener("click", () => {
          const isHidden = detail.classList.toggle("hidden");
          btn.setAttribute("aria-expanded", isHidden ? "false" : "true");
        });

        item.appendChild(btn);
        item.appendChild(detail);
        list.appendChild(item);
      }

      card.appendChild(list);
      container.appendChild(card);
    }
  }

  function updateSensorsDisplay(round) {
    if (!round || !Sensors) return;
    appState.lastSensorRound = round;

    for (const grp of Sensors.SENSOR_GROUPS) {
      for (const s of grp.sensors) {
        const node = el(`sval-${s.key}`);
        if (!node) continue;
        const formatted = Sensors.formatSensorValue(s, round.values[s.key]);
        if (formatted === null) {
          node.className = "sensor-val-col unknown";
          node.textContent = "غير مقروء";
        } else {
          node.className = "sensor-val-col";
          node.textContent = formatted;
        }
      }
    }

    el("sensors-engine-text").textContent =
      Sensors.describeEngineState(round.values) + " | السيارة واقفة (0 كم/س)";
    const timeStr = new Date(round.timestamp).toLocaleTimeString("en-GB", { hour12: false });
    el("sensors-timing-text").textContent = `آخر قراءة: ${timeStr} (${(
      round.durationMs / 1000
    ).toFixed(1)} ث للدورة)`;
  }

  function setSensorsLiveUi(active, statusLabel, badgeLevel = "neutral") {
    const badge = el("sensors-live-badge");
    const btnLive = el("btn-sensors-live");
    const btnOnce = el("btn-sensors-once");
    if (badge) {
      badge.textContent = statusLabel;
      badge.className = "status-badge" + (badgeLevel !== "neutral" ? ` ${badgeLevel}` : "");
    }
    if (btnLive) {
      btnLive.textContent = active ? "إيقاف التحديث الحي" : "تشغيل التحديث الحي";
      btnLive.className = active ? "btn btn-danger-outline" : "btn btn-secondary";
    }
    if (btnOnce) {
      btnOnce.disabled = active;
    }
  }

  function stopSensorsLive(reasonMsg) {
    appState.liveSensorsActive = false;
    setSensorsLiveUi(false, "متوقف", "neutral");
    if (reasonMsg) {
      const t = el("sensors-toast");
      if (t) t.textContent = reasonMsg;
    }
  }

  async function readSensorsSingle() {
    if (appState.busy || appState.liveSensorsActive || appState.activeTripSession) return;
    if (!appState.connected || !appState.elm) {
      alert("اتصل بقطعة KONNWEI أولاً (أو شغّل المحاكي).");
      return;
    }
    appState.busy = true;
    setSensorsLiveUi(false, "جاري القراءة...", "warn");
    el("sensors-toast").textContent = "";
    try {
      const allowMoving = Boolean(el("chk-sensors-allow-moving").checked);
      const round = await Sensors.readSensorsRound(appState.elm, { allowMoving });
      if (round.movingStopped) {
        const mph = (round.speedKmh / 1.609344).toFixed(0);
        setSensorsLiveUi(false, "متوقف (السيارة تتحرك)", "warn");
        el("sensors-engine-text").textContent = `السيارة تتحرك (${mph} ميل/س | ${round.speedKmh} كم/س). للفحص أثناء القيادة افتح «تسجيل رحلة»، أو فعّل خيار «وضع المرافق» أعلاه إن لم تكن أنت السائق.`;
        return;
      }
      updateSensorsDisplay(round);
      setSensorsLiveUi(false, "قراءة مفردة مكتملة", "ok");
    } catch (err) {
      setSensorsLiveUi(false, "تعذرت القراءة", "danger");
      alert(`تعذرت قراءة الحساسات: ${err.message || err}`);
    } finally {
      appState.busy = false;
    }
  }

  async function toggleSensorsLive() {
    if (appState.liveSensorsActive) {
      stopSensorsLive("تم إيقاف التحديث الحي.");
      return;
    }
    if (appState.busy || appState.activeTripSession || appState.sensorsLoop) return;
    if (!appState.connected || !appState.elm) {
      alert("اتصل بقطعة KONNWEI أولاً (أو شغّل المحاكي).");
      return;
    }

    appState.liveSensorsActive = true;
    appState.liveSensorsStartedAt = Date.now();
    el("sensors-toast").textContent = "";
    acquireWakeLock();
    setSensorsLiveUi(true, "تحديث حي نشط", "ok");

    let loopDone;
    appState.sensorsLoop = new Promise((r) => (loopDone = r));
    try {
      await runSensorsLoop();
    } finally {
      appState.sensorsLoop = null;
      loopDone();
    }
  }

  async function runSensorsLoop() {
    while (appState.liveSensorsActive && appState.connected && appState.elm) {
      // إيقاف تلقائي بعد 15 دقيقة لحماية بطارية 12V
      if (Date.now() - appState.liveSensorsStartedAt > 15 * 60 * 1000) {
        stopSensorsLive("توقف التحديث الحي تلقائياً بعد 15 دقيقة لحماية بطارية 12V.");
        break;
      }
      try {
        const allowMoving = Boolean(el("chk-sensors-allow-moving").checked);
        const round = await Sensors.readSensorsRound(appState.elm, { allowMoving });
        if (!appState.liveSensorsActive) break;
        if (round.movingStopped) {
          const mph = (round.speedKmh / 1.609344).toFixed(0);
          stopSensorsLive(
            `توقف جدول الحساسات لتحرك السيارة (${mph} ميل/س). استخدم «تسجيل رحلة أثناء السير» أو فعّل خيار المرافق.`
          );
          setSensorsLiveUi(false, "توقف بسبب الحركة", "warn");
          break;
        }
        updateSensorsDisplay(round);
      } catch (err) {
        stopSensorsLive(`توقف التحديث الحي بسبب انقطاع القراءة: ${err.message || err}`);
        setSensorsLiveUi(false, "انقطع الاتصال", "danger");
        break;
      }
      // مهلة قصيرة بين الدورات تسمح باستجابة الأزرار
      await new Promise((r) => setTimeout(r, 350));
    }
  }

  function buildSensorsCopyText() {
    if (!appState.lastSensorRound) return "لم تُقرأ الحساسات بعد.";
    const r = appState.lastSensorRound;
    const lines = [
      "=== جدول قراءات حساسات فورد إسكيب الهجينة (2007) ===",
      `التوقيت: ${new Date(r.timestamp).toISOString()}`,
      `الحالة: ${Sensors.describeEngineState(r.values)} | زمن الدورة: ${(r.durationMs / 1000).toFixed(1)} ث`
    ];
    for (const grp of Sensors.SENSOR_GROUPS) {
      lines.push("");
      lines.push(`--- ${grp.title} ---`);
      for (const s of grp.sensors) {
        const val = Sensors.formatSensorValue(s, r.values[s.key]) || "غير مقروء";
        lines.push(`  ${s.name} [${s.ecu}/${s.req}]: ${val}  |  المرجع: ${s.normalRange} (${s.condition})`);
      }
    }
    return lines.join("\n");
  }

  // ---- النسخ والمشاركة والنسخ الاحتياطي ----

  async function copyTextWithToast(text, toastId, msg) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (_) {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    const t = el(toastId);
    if (t) t.textContent = msg;
  }

  // نافذة احتياطية تعرض النص كاملاً مع زر نسخ، لأن متصفحات الآيفون (Bluefy) قد تتجاهل التنزيل المباشر
  function showTextFallback(text, filename) {
    const old = document.getElementById("text-fallback-overlay");
    if (old) old.remove();
    const wrap = document.createElement("div");
    wrap.id = "text-fallback-overlay";
    wrap.setAttribute("dir", "rtl");
    wrap.style.cssText =
      "position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:12px;";
    const box = document.createElement("div");
    box.style.cssText =
      "background:#fff;color:#111;border-radius:12px;padding:14px;width:100%;max-width:640px;max-height:90vh;display:flex;flex-direction:column;gap:8px;";
    const msg = document.createElement("p");
    msg.textContent = `تعذر تنزيل الملف مباشرة في هذا المتصفح. انسخ المحتوى بالزر أدناه والصقه في ملاحظات أو رسالة (اسم الملف المقترح: ${filename}).`;
    const ta = document.createElement("textarea");
    ta.readOnly = true;
    ta.value = text;
    ta.style.cssText = "flex:1;min-height:220px;font-family:monospace;font-size:12px;direction:ltr;";
    const status = document.createElement("div");
    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:8px;";
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "btn btn-primary";
    copy.textContent = "نسخ المحتوى كاملاً";
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(text);
      } catch (_) {
        ta.select();
        ta.setSelectionRange(0, text.length);
        document.execCommand("copy");
      }
      status.textContent = "تم النسخ.";
    });
    const close = document.createElement("button");
    close.type = "button";
    close.className = "btn btn-secondary";
    close.textContent = "إغلاق";
    close.addEventListener("click", () => wrap.remove());
    row.appendChild(copy);
    row.appendChild(close);
    box.appendChild(msg);
    box.appendChild(ta);
    box.appendChild(status);
    box.appendChild(row);
    wrap.appendChild(box);
    document.body.appendChild(wrap);
  }

  async function downloadTextFile(text, filename, mime = "text/plain;charset=utf-8") {
    const isIos = /iPhone|iPad|iPod/i.test(navigator.userAgent || "");
    try {
      const file = new File([text], filename, { type: mime.split(";")[0] });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: filename });
        return;
      }
    } catch (err) {
      if (err && err.name === "AbortError") return; // ألغى المستخدم نافذة المشاركة
    }
    if (isIos) {
      showTextFallback(text, filename);
      return;
    }
    try {
      const blob = new Blob([text], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        a.remove();
        URL.revokeObjectURL(url);
      }, 4000);
    } catch (_) {
      showTextFallback(text, filename);
    }
  }

  function getFullReadExportText() {
    if (!appState.lastScan) return "لا توجد قراءة حالية.";
    return (
      appState.lastScan.mechanicReport +
      "\n\n=== الردود الخام (CSV) ===\n" +
      (appState.lastScan.rawCsv || "")
    );
  }

  async function shareFullRead() {
    if (!appState.lastScan) {
      alert("أجرِ فحصاً أو قراءة كاملة أولاً.");
      return;
    }
    const text = getFullReadExportText();
    if (navigator.share) {
      try {
        await navigator.share({
          title: "قراءة كاملة — فورد إسكيب الهجينة 2007",
          text
        });
        return;
      } catch (_) {}
    }
    await copyTextWithToast(text, "fullread-toast", "تم نسخ القراءة الكاملة والردود الخام للحافظة.");
  }

  function checkBrowserSupport() {
    const notice = el("env-notice");
    const hasBle = Boolean(navigator.bluetooth);
    const isBluefy = /Bluefy/i.test(navigator.userAgent || "");
    if (hasBle) {
      notice.textContent = isBluefy
        ? "متصفح Bluefy جاهز للاتصال المباشر بقطعة KONNWEI. أبقِ الشاشة مضاءة أثناء الفحص."
        : "Web Bluetooth جاهز للاتصال بقطعة KONNWEI.";
    } else {
      notice.textContent =
        "تنبيه: هذا المتصفح لا يدعم البلوتوث على الآيفون. افتح الرابط داخل متصفح Bluefy للاتصال بالقطعة، أو استخدم المحاكي.";
    }
  }

  function bindEvents() {
    // شريط التنقل السفلي + زر المزيد
    document.querySelectorAll(".nav-tab").forEach((btn) => {
      btn.addEventListener("click", () => switchMainTab(btn.dataset.tab));
    });
    el("btn-more").addEventListener("click", () => switchMainTab("more"));

    // التبويبات الفرعية لفحص السيارة
    document.querySelectorAll(".subtab-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchSubTab(btn.dataset.subtab));
    });

    // أزرار الاتصال
    el("btn-connect-konnwei").addEventListener("click", () => {
      const link = new Engine.WebBleLink(appendBleLog, onLinkLost);
      const origConnect = link.connect.bind(link);
      link.connect = () => origConnect("konnwei");
      startSession(link, true);
    });

    el("btn-connect-all").addEventListener("click", () => {
      const link = new Engine.WebBleLink(appendBleLog, onLinkLost);
      const origConnect = link.connect.bind(link);
      link.connect = () => origConnect("all");
      startSession(link, true);
    });

    el("btn-quick-sim").addEventListener("click", () => {
      startSession(new Engine.SimEscape2007Link("faulty_escape2007", appendBleLog), true);
    });

    el("btn-sim-faulty").addEventListener("click", () => {
      startSession(new Engine.SimEscape2007Link("faulty_escape2007", appendBleLog), true);
    });

    el("btn-sim-healthy").addEventListener("click", () => {
      startSession(new Engine.SimEscape2007Link("healthy", appendBleLog), true);
    });

    el("btn-check-car").addEventListener("click", () => {
      stopSensorsLive();
      executeScan(false);
    });
    el("btn-rescan-wrong").addEventListener("click", () => {
      stopSensorsLive();
      executeScan(false);
    });
    el("btn-full-read").addEventListener("click", () => {
      stopSensorsLive();
      executeScan(true);
    });
    el("btn-run-fullread-2").addEventListener("click", () => {
      stopSensorsLive();
      executeScan(true);
    });
    el("btn-refresh-battery").addEventListener("click", refreshBatteryOnly);
    el("btn-disconnect").addEventListener("click", disconnectSession);

    // أزرار شاشة الحساسات
    el("btn-sensors-once").addEventListener("click", readSensorsSingle);
    el("btn-sensors-live").addEventListener("click", toggleSensorsLive);
    el("btn-sensors-copy").addEventListener("click", () => {
      copyTextWithToast(
        buildSensorsCopyText(),
        "sensors-toast",
        "تم نسخ جدول الحساسات والنطاقات المرجعية."
      );
    });

    // ملاحظات السائق
    const onFlagChange = () => {
      const rec = currentCarRecord();
      rec.driverFlags = {
        stopSeen: el("chk-stop-seen").checked,
        brakeSeen: el("chk-brake-seen").checked,
        batt12Seen: el("chk-batt12-seen").checked,
        crashSeen: el("chk-crash-seen").checked
      };
      saveStore();
      if (appState.lastScan) {
        appState.lastScan.analysis = Engine.analyzeFindings(
          appState.lastScan.codesResult.entries,
          appState.lastScan.live,
          appState.lastScan.unread,
          rec.driverFlags,
          rec.savedWarnings,
          appState.lastScan.readiness
        );
        appState.lastScan.verdict = Engine.buildHomeVerdict(
          true,
          appState.lastScan.analysis,
          rec.savedWarnings
        );
        appState.lastScan.mechanicReport = Engine.buildMechanicReportText(appState.lastScan);
        renderScanResults(appState.lastScan);
      }
      renderPersistentWarningsAndHomeVerdict();
    };
    ["chk-stop-seen", "chk-brake-seen", "chk-batt12-seen", "chk-crash-seen"].forEach((id) => {
      el(id).addEventListener("change", onFlagChange);
    });

    // تأكيد إصلاح التحذيرات الخطيرة المحفوظة
    el("btn-mark-repaired").addEventListener("click", () => {
      const clearNote = mech.lastClearNote(currentCarRecord().maskedVin);
      const ok = confirm(
        "هل تم إصلاح عطل الهايبرد فعلياً في كراج مختص؟\nتنبيه: مسح الأكواد وحده دون إصلاح لا يزيل الخطر. اضغط موافق فقط إن أُصلحت السيارة فعلاً." +
          (clearNote ? `\n\nفي سجل التدقيق: ${clearNote}` : "")
      );
      if (!ok) return;
      const rec = currentCarRecord();
      rec.savedWarnings = [];
      saveStore();
      if (appState.lastScan) {
        appState.lastScan.analysis = Engine.analyzeFindings(
          appState.lastScan.codesResult.entries,
          appState.lastScan.live,
          appState.lastScan.unread,
          rec.driverFlags,
          rec.savedWarnings,
          appState.lastScan.readiness
        );
        renderScanResults(appState.lastScan);
      }
      renderPersistentWarningsAndHomeVerdict();
    });

    // نسخ ومشاركة التقارير
    el("btn-copy-mechanic").addEventListener("click", () => {
      if (!appState.lastScan) return;
      copyTextWithToast(
        appState.lastScan.mechanicReport,
        "mechanic-toast",
        "تم نسخ تقرير الميكانيكي (مع حجب رقم الشاصي)."
      );
    });

    el("btn-share-fullread").addEventListener("click", shareFullRead);

    el("btn-copy-fullread").addEventListener("click", () => {
      copyTextWithToast(
        getFullReadExportText(),
        "fullread-toast",
        "تم نسخ القراءة الكاملة والردود الخام."
      );
    });

    el("btn-download-fullread").addEventListener("click", () => {
      if (!appState.lastScan) return;
      downloadTextFile(
        getFullReadExportText(),
        `escape2007-fullread-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.txt`
      );
    });

    // النسخ الاحتياطي العام واستعادته (مع احترام خصوصية المصاريف افتراضياً)
    el("btn-export-backup").addEventListener("click", () => {
      const includeCosts = Boolean(el("chk-include-costs-backup").checked);
      const payload = Object.assign({}, appState.store);
      if (includeCosts) {
        payload.costsTxt = Costs.serializeHdCostsText(appState.costsLedger);
      }
      // إعادة خانة تضمين المصاريف إلى غير مفعّلة بعد التصدير دائماً (لا تُتذكر)
      el("chk-include-costs-backup").checked = false;

      const json = JSON.stringify(payload, null, 2);
      downloadTextFile(
        json,
        `karaji-escape-backup-${new Date().toISOString().slice(0, 10)}.json`,
        "application/json"
      );
      el("backup-toast").textContent = includeCosts
        ? "تم تنزيل النسخة الاحتياطية (مع سجل المصاريف بطلبك)."
        : "تم تنزيل النسخة الاحتياطية للفحوص (بدون المصاريف حفاظاً على الخصوصية).";
    });

    el("input-import-backup").addEventListener("change", (ev) => {
      const file = ev.target.files && ev.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const imported = JSON.parse(String(reader.result));
          if (!imported || typeof imported !== "object" || !imported.cars) {
            throw new Error("ملف غير صالح");
          }
          for (const [ck, cval] of Object.entries(imported.cars)) {
            const target = ensureCarRecord(ck);
            for (const w of cval.savedWarnings || []) {
              if (!target.savedWarnings.some((x) => x.code === w.code)) {
                target.savedWarnings.push(w);
              }
            }
          }
          const existingIds = new Set(appState.store.savedScans.map((s) => s.id));
          for (const sc of imported.savedScans || []) {
            if (!existingIds.has(sc.id)) appState.store.savedScans.push(sc);
          }
          appState.store.savedScans.sort((a, b) =>
            String(b.timestamp).localeCompare(String(a.timestamp))
          );
          saveStore();

          let costsMsg = "";
          if (typeof imported.costsTxt === "string" && imported.costsTxt.startsWith("#HDCOSTS|")) {
            const parsedCosts = Costs.parseHdCostsText(imported.costsTxt);
            const merged = Costs.mergeLedgers(appState.costsLedger, parsedCosts.ledger);
            appState.costsLedger = merged.ledger;
            saveCostsLedger();
            renderCostsAll();
            costsMsg = ` (ودُمج ${merged.added} سجل مصاريف جديد)`;
          }

          renderPersistentWarningsAndHomeVerdict();
          renderSavedScansList();
          el("backup-toast").textContent = `تمت استعادة ودمج النسخة الاحتياطية بنجاح${costsMsg}.`;
        } catch (e) {
          alert("تعذرت قراءة ملف النسخة الاحتياطية: " + (e.message || e));
        } finally {
          ev.target.value = "";
        }
      };
      reader.readAsText(file);
    });

    bindCostsEvents();
  }

  // ==================== قسم سجل المصاريف والوقود والزيت (v0.4) ====================

  function switchCostSubTab(subName) {
    for (const s of ["summary", "add", "history"]) {
      const panel = el(`costsub-${s}`);
      if (panel) panel.classList.toggle("hidden", s !== subName);
    }
    document.querySelectorAll(".cost-subtab-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.costsub === subName);
    });
  }

  function renderCostTypePills() {
    const wrap = el("cost-type-pills");
    if (!wrap) return;
    wrap.innerHTML = "";
    for (const t of Costs.COST_TYPES) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pill-btn" + (appState.costForm.type === t.key ? " active" : "");
      btn.textContent = t.label;
      btn.addEventListener("click", () => {
        appState.costForm.type = t.key;
        renderCostTypePills();
        syncCostFormVisibility();
        saveCostDraft();
      });
      wrap.appendChild(btn);
    }
  }

  function syncCostFormVisibility() {
    const isFuel = appState.costForm.type === "FUEL";
    el("fuel-only-fields").classList.toggle("hidden", !isFuel);

    el("btn-tank-full").classList.toggle("selected", appState.costForm.tankFull === 1);
    el("btn-tank-partial").classList.toggle("selected", appState.costForm.tankFull === 0);

    const isLitres = appState.costForm.fuelInputMode !== "P";
    el("btn-mode-litres").classList.toggle("active", isLitres);
    el("btn-mode-price").classList.toggle("active", !isLitres);
    el("input-fuel-qty-or-price").placeholder = isLitres
      ? "مثال: 28.500 (عدد اللترات)"
      : "مثال: 0.920 (سعر اللتر بالدينار)";

    updateCostLiveHints();
  }

  function updateCostLiveHints() {
    const amtRaw = el("input-cost-amount").value;
    const amtHint = el("amount-words-hint");
    if (!amtRaw.trim()) {
      amtHint.textContent = "أدخل المبلغ كما دُفع (حتى 3 خانات للفلس).";
    } else {
      const parsed = Costs.parseThousandths(amtRaw, { fieldName: "المبلغ", allowZero: true });
      amtHint.textContent = parsed.ok
        ? `المبلغ المقروء: ${Costs.formatJod(parsed.value)} (${Costs.describeJodWords(parsed.value)})`
        : parsed.error;
    }

    if (appState.costForm.type === "FUEL") {
      const fHint = el("fuel-calc-hint");
      const qtyRaw = el("input-fuel-qty-or-price").value;
      const amtParsed = Costs.parseThousandths(amtRaw, { fieldName: "المبلغ", allowZero: true });
      if (!qtyRaw.trim()) {
        fHint.textContent =
          appState.costForm.fuelInputMode === "L"
            ? "الأفضل إدخال اللترات من شاشة المضخة."
            : "سيُحسب عدد اللترات من المبلغ وسعر اللتر.";
      } else {
        const qParsed = Costs.parseThousandths(qtyRaw, {
          fieldName: appState.costForm.fuelInputMode === "L" ? "اللترات" : "سعر اللتر",
          allowZero: false
        });
        if (!qParsed.ok) {
          fHint.textContent = qParsed.error;
        } else if (amtParsed.ok && amtParsed.value > 0) {
          const calc = Costs.computeFuelLitresAndPrice(
            amtParsed.value,
            appState.costForm.fuelInputMode,
            appState.costForm.fuelInputMode === "L" ? qParsed.value : null,
            appState.costForm.fuelInputMode === "P" ? qParsed.value : null
          );
          if (appState.costForm.fuelInputMode === "L" && calc.price) {
            fHint.textContent = `${Costs.formatLitres(calc.litres)} — سعر اللتر المحسوب: ${Costs.formatJod(calc.price)}/لتر`;
          } else if (appState.costForm.fuelInputMode === "P" && calc.litres) {
            fHint.textContent = `سعر اللتر ${Costs.formatJod(calc.price)} — اللترات المحسوبة: نحو ${Costs.formatLitres(calc.litres)}`;
          } else {
            fHint.textContent = "";
          }
        } else {
          fHint.textContent =
            appState.costForm.fuelInputMode === "L"
              ? `الكمية المقروءة: ${Costs.formatLitres(qParsed.value)}`
              : `السعر المقروء: ${Costs.formatJod(qParsed.value)}/لتر`;
        }
      }
    }
  }

  function setNowOnCostDateFields() {
    const nowStr = Costs.formatLocalWhen();
    const [d, t] = nowStr.split(" ");
    el("input-cost-date").value = d;
    el("input-cost-time").value = t;
  }

  function saveCostDraft() {
    // لا نحفظ فوق المسودة إن كنا في وضع تعديل سجل قديم
    if (appState.costForm.editingId) return;
    const draft = {
      type: appState.costForm.type,
      tankFull: appState.costForm.tankFull,
      fuelInputMode: appState.costForm.fuelInputMode,
      amount: el("input-cost-amount").value,
      odo: el("input-cost-odo").value,
      odoUnit: el("select-cost-odo-unit").value,
      qtyOrPrice: el("input-fuel-qty-or-price").value,
      missed: el("chk-fuel-missed").checked,
      date: el("input-cost-date").value,
      time: el("input-cost-time").value,
      what: el("input-cost-what").value,
      codes: el("input-cost-codes").value,
      note: el("input-cost-note").value
    };
    const hasTypedAnything = Boolean(
      draft.amount.trim() ||
        draft.odo.trim() ||
        draft.qtyOrPrice.trim() ||
        draft.what.trim() ||
        draft.note.trim() ||
        draft.tankFull !== null
    );
    try {
      if (hasTypedAnything) {
        localStorage.setItem(COSTS_DRAFT_KEY, JSON.stringify(draft));
        el("cost-draft-badge").classList.remove("hidden");
      } else {
        localStorage.removeItem(COSTS_DRAFT_KEY);
        el("cost-draft-badge").classList.add("hidden");
      }
    } catch (_) {}
  }

  function restoreCostDraftOrReset() {
    try {
      const raw = localStorage.getItem(COSTS_DRAFT_KEY);
      if (raw) {
        const d = JSON.parse(raw);
        appState.costForm.editingId = null;
        appState.costForm.type = Costs.TYPE_MAP[d.type] ? d.type : "FUEL";
        appState.costForm.tankFull = d.tankFull === 1 ? 1 : d.tankFull === 0 ? 0 : null;
        appState.costForm.fuelInputMode = d.fuelInputMode === "P" ? "P" : "L";
        el("input-cost-amount").value = d.amount || "";
        el("input-cost-odo").value = d.odo || "";
        el("select-cost-odo-unit").value = d.odoUnit || appState.costsLedger.car.odoUnit || "mi";
        el("input-fuel-qty-or-price").value = d.qtyOrPrice || "";
        el("chk-fuel-missed").checked = Boolean(d.missed);
        if (d.date) el("input-cost-date").value = d.date;
        else setNowOnCostDateFields();
        if (d.time) el("input-cost-time").value = d.time;
        el("input-cost-what").value = d.what || "";
        el("input-cost-codes").value = d.codes || "";
        el("input-cost-note").value = d.note || "";
        el("cost-form-title").textContent = "تسجيل مصروف جديد";
        el("btn-save-cost-entry").textContent = "حفظ السجل";
        el("cost-draft-badge").classList.remove("hidden");
        renderCostTypePills();
        syncCostFormVisibility();
        return;
      }
    } catch (_) {}
    resetCostForm("FUEL", false);
  }

  function resetCostForm(defaultType = "FUEL", clearDraft = true) {
    appState.costForm.editingId = null;
    appState.costForm.type = defaultType;
    appState.costForm.tankFull = null;
    appState.costForm.fuelInputMode = "L";
    appState.costForm.pendingCandidate = null;
    appState.costForm.savingLock = false;

    el("input-cost-amount").value = "";
    el("input-cost-odo").value = "";
    el("select-cost-odo-unit").value = appState.costsLedger.car.odoUnit || "mi";
    el("input-fuel-qty-or-price").value = "";
    el("chk-fuel-missed").checked = false;
    setNowOnCostDateFields();
    el("input-cost-what").value = "";
    el("input-cost-codes").value = "";
    el("input-cost-note").value = "";
    el("cost-form-error").textContent = "";
    el("odo-sanity-box").classList.add("hidden");
    el("cost-form-title").textContent = "تسجيل مصروف جديد";
    el("btn-save-cost-entry").textContent = "حفظ السجل";
    el("btn-save-cost-entry").disabled = false;

    if (clearDraft) {
      try {
        localStorage.removeItem(COSTS_DRAFT_KEY);
      } catch (_) {}
      el("cost-draft-badge").classList.add("hidden");
    }

    renderCostTypePills();
    syncCostFormVisibility();
  }

  function loadEntryIntoFormForEdit(entry) {
    appState.costForm.editingId = entry.id;
    appState.costForm.type = entry.type;
    appState.costForm.tankFull = entry.type === "FUEL" ? (entry.full ? 1 : 0) : null;
    appState.costForm.fuelInputMode = entry.typed === "P" ? "P" : "L";
    appState.costForm.pendingCandidate = null;

    el("input-cost-amount").value = Costs.formatThousandthsPlain(entry.amount);
    el("input-cost-odo").value = entry.odo !== null && entry.odo !== undefined ? String(entry.odo) : "";
    el("select-cost-odo-unit").value = entry.odoUnit || appState.costsLedger.car.odoUnit || "mi";

    if (entry.type === "FUEL") {
      if (entry.typed === "P" && entry.price) {
        el("input-fuel-qty-or-price").value = Costs.formatThousandthsPlain(entry.price);
      } else if (entry.litres) {
        el("input-fuel-qty-or-price").value = Costs.formatThousandthsPlain(entry.litres);
      } else {
        el("input-fuel-qty-or-price").value = "";
      }
      el("chk-fuel-missed").checked = Boolean(entry.missed);
    } else {
      el("input-fuel-qty-or-price").value = "";
      el("chk-fuel-missed").checked = false;
    }

    const parts = String(entry.when || "").split(/\s+/);
    el("input-cost-date").value = parts[0] || Costs.formatLocalWhen().slice(0, 10);
    el("input-cost-time").value = parts[1] || "12:00";
    el("input-cost-what").value = entry.what || "";
    el("input-cost-codes").value = entry.codes || "";
    el("input-cost-note").value = entry.note || "";
    el("cost-form-error").textContent = "";
    el("cost-form-toast").textContent = "";
    el("odo-sanity-box").classList.add("hidden");
    el("cost-draft-badge").classList.add("hidden");
    el("cost-form-title").textContent = "تعديل سجل محفوظ";
    el("btn-save-cost-entry").textContent = "حفظ التعديلات";

    renderCostTypePills();
    syncCostFormVisibility();
    switchMainTab("costs");
    switchCostSubTab("add");
  }

  function collectCandidateFromCostForm() {
    const errEl = el("cost-form-error");
    errEl.textContent = "";

    const amtRes = Costs.parseThousandths(el("input-cost-amount").value, {
      fieldName: "المبلغ",
      allowZero: true
    });
    if (!amtRes.ok) {
      errEl.textContent = amtRes.error;
      return null;
    }

    const odoRes = Costs.parseOdometer(el("input-cost-odo").value);
    if (!odoRes.ok) {
      errEl.textContent = odoRes.error;
      return null;
    }

    const dateVal = el("input-cost-date").value || Costs.formatLocalWhen().slice(0, 10);
    const timeVal = el("input-cost-time").value || "12:00";
    const when = `${dateVal} ${timeVal}`;

    const candidate = {
      id: appState.costForm.editingId || undefined,
      type: appState.costForm.type,
      when,
      amount: amtRes.value,
      cur: "JOD",
      odo: odoRes.value,
      odoUnit: el("select-cost-odo-unit").value === "km" ? "km" : "mi",
      what: el("input-cost-what").value.trim(),
      codes: el("input-cost-codes").value.trim(),
      note: el("input-cost-note").value.trim()
    };

    if (candidate.type === "FUEL") {
      if (appState.costForm.tankFull !== 0 && appState.costForm.tankFull !== 1) {
        errEl.textContent = "اختر حالة الخزان أولاً: «تفليلة كاملة» أو «تعبئة جزئية» (لا يوجد افتراضي مسبق).";
        return null;
      }
      candidate.full = appState.costForm.tankFull;
      candidate.missed = el("chk-fuel-missed").checked ? 1 : 0;

      const qtyRaw = el("input-fuel-qty-or-price").value;
      if (qtyRaw.trim()) {
        const mode = appState.costForm.fuelInputMode;
        const qRes = Costs.parseThousandths(qtyRaw, {
          fieldName: mode === "L" ? "عدد اللترات" : "سعر اللتر",
          allowZero: false
        });
        if (!qRes.ok) {
          errEl.textContent = qRes.error;
          return null;
        }
        candidate.typed = mode;
        if (mode === "L") candidate.litres = qRes.value;
        else candidate.price = qRes.value;
      }
    }

    return candidate;
  }

  function commitCostCandidate(candidate) {
    if (appState.costForm.savingLock) return;
    appState.costForm.savingLock = true;
    el("btn-save-cost-entry").disabled = true;

    // نأخذ نسخة احتياطية في الذاكرة للتراجع لو امتلأ تخزين الهاتف
    const backupClone = JSON.parse(JSON.stringify(appState.costsLedger));
    const wasEdit = Boolean(candidate.id);
    try {
      const saved = Costs.saveEntry(appState.costsLedger, candidate);
      if (wasEdit) {
        Costs.updateEntryNote(appState.costsLedger, saved.id, candidate.note);
      }
      const wroteOk = saveCostsLedger();
      if (!wroteOk) {
        appState.costsLedger = backupClone;
        el("cost-form-error").textContent =
          "لم يُحفظ السجل: ذاكرة التخزين في المتصفح/الهاتف ممتلئة. بقي النموذج مفتوحاً حتى لا تضيع أرقامك.";
        return;
      }

      const nextType = candidate.type;
      resetCostForm(nextType, true);
      el("cost-form-toast").textContent = wasEdit
        ? `تم حفظ التعديل بنجاح (${Costs.formatJod(saved.amount)}).`
        : `تم حفظ السجل بنجاح (${Costs.formatJod(saved.amount)}).`;
      renderCostsAll();
    } catch (err) {
      appState.costsLedger = backupClone;
      el("cost-form-error").textContent = err.message || String(err);
    } finally {
      appState.costForm.savingLock = false;
      el("btn-save-cost-entry").disabled = false;
    }
  }

  function handleSaveCostClick() {
    el("cost-form-toast").textContent = "";
    const candidate = collectCandidateFromCostForm();
    if (!candidate) return;

    const sanity = Costs.checkOdometerSanity(appState.costsLedger, candidate);
    if (sanity.warn) {
      appState.costForm.pendingCandidate = candidate;
      el("odo-sanity-text").textContent =
        "تنبيه مراجعة العداد: " + sanity.reasons.join(" ") + " هل الرقم كما هو على الطبلون؟";
      el("odo-sanity-box").classList.remove("hidden");
      return;
    }

    commitCostCandidate(candidate);
  }

  // ---- عرض الملخص وتذكير الزيت والوقود والرسوم والتاريخ ----

  function renderCostsAll() {
    const report = Costs.analyzeLedger(appState.costsLedger);
    renderHomeOilBanner(report.oil);
    renderCostsSummary(report);
    renderCostsHistory(report);
    renderCostsBackupMeta();
  }

  function renderHomeOilBanner(oil) {
    const banner = el("home-oil-banner");
    const txt = el("home-oil-banner-text");
    if (!banner || !txt) return;
    if (oil.known && (oil.due || oil.soon)) {
      txt.textContent = `${oil.headline}: ${oil.detail}`;
      banner.classList.remove("hidden");
    } else {
      banner.classList.add("hidden");
    }
  }

  function renderCostsSummary(report) {
    const { ledger, oil, fuel, totals, months12 } = report;

    el("costs-car-title").textContent = `ملخص المصاريف — ${ledger.car.name}`;

    // تذكير الزيت
    el("oil-card-headline").textContent = oil.headline;
    el("oil-card-detail").textContent = oil.detail;
    const badge = el("oil-card-badge");
    badge.className = "status-badge info";
    badge.textContent = !oil.known
      ? "غير محدد بعد"
      : oil.due
        ? "مستحق الآن"
        : oil.soon
          ? "قريباً"
          : `كل ${oil.everyKm.toLocaleString("en-US")} كم / ${oil.everyMonths} أشهر`;

    el("oil-ask-actions").classList.toggle("hidden", oil.state !== "ask_baseline");

    // بطاقات الأرقام الأربع
    el("stat-this-month").textContent = Costs.formatJod(totals.thisMonthFilsJod);
    el("stat-all-time").textContent = Costs.formatJod(totals.totalFilsJod);

    const kmlEl = el("stat-avg-kml");
    const fuelNoteEl = el("stat-fuel-note");
    if (fuel.avgKmPerL !== null) {
      kmlEl.className = "kv-value";
      const mainVal = `${fuel.avgKmPerL.toFixed(1)} كم/لتر (${fuel.avgLPer100Km.toFixed(1)} لتر/100كم)`;
      kmlEl.textContent = mainVal;
      const recentTxt =
        fuel.recent5KmPerL && fuel.validStretches.length > 5
          ? ` — أحدث 5 فترات: ${fuel.recent5KmPerL.toFixed(1)} كم/لتر.`
          : "";
      const sixHint =
        fuel.fullTankCount < 6
          ? ` (مسجّل ${fuel.fullTankCount} تفليلات كاملة؛ تكتمل دقة آخر 5 فترات عند 6 تفليلات كاملة).`
          : ` (من ${fuel.validStretches.length} فترة صحيحة بين تفليلات كاملة).`;
      fuelNoteEl.textContent = `حُسب المتوسط بقسمة مجموع المسافات على مجموع اللترات.${recentTxt}${sixHint}`;
    } else {
      kmlEl.className = "kv-value unknown";
      kmlEl.textContent =
        fuel.fullTankCount === 1
          ? "سُجلت تفليلة البداية — ينتظر التفليلة الكاملة الثانية"
          : "يحتاج تفليلتين كاملتين بعداد منسجم";
      fuelNoteEl.textContent =
        "لحساب كم/لتر بدون أرقام مضللة: سجّل تفليلة كاملة مع العداد كبداية، ثم سيظهر الاستهلاك عند التفليلة الكاملة التالية.";
    }

    const cpkEl = el("stat-cost-per-km");
    if (totals.filsPerKm !== null) {
      cpkEl.className = "kv-value";
      const jodPer100 = Math.round(totals.filsPerKm * 100);
      cpkEl.textContent = `${Math.round(totals.filsPerKm)} فلس/كم (${Costs.formatJod(jodPer100)} لكل 100 كم)`;
    } else {
      cpkEl.className = "kv-value unknown";
      cpkEl.textContent =
        totals.spanKm > 0
          ? `المسافة المسجلة ${Math.round(totals.spanKm)} كم (تظهر بعد 500 كم)`
          : "تظهر بعد تغطية 500 كم بعداد منسجم";
    }

    // ملخص الرحلات المسجلة لفحص استهلاك الوقود (المضخة مقابل المحرك)
    const tripsSumEl = el("fuel-trips-summary");
    const validFuelTrips = (appState.savedTrips || []).filter(
      (tr) => tr.distanceKm >= 0.5 && tr.engineFuelLitres > 0.01
    );
    let tripsEngineKmL = null;
    if (validFuelTrips.length > 0) {
      const sumTripKm = validFuelTrips.reduce((s, tr) => s + tr.distanceKm, 0);
      const sumTripMi = validFuelTrips.reduce((s, tr) => s + tr.distanceMi, 0);
      const sumTripL = validFuelTrips.reduce((s, tr) => s + tr.engineFuelLitres, 0);
      tripsEngineKmL = sumTripL > 0 ? sumTripKm / sumTripL : null;
      const tripsMpg = tripsEngineKmL ? tripsEngineKmL * 2.3521458 : null;
      if (tripsSumEl) {
        tripsSumEl.textContent = `إجمالي الرحلات المسجلة على الهاتف (${validFuelTrips.length} رحلة): ${sumTripMi.toFixed(1)} ميل (${sumTripKm.toFixed(1)} كم) — استهلاك المحرك المحسوب: نحو ${tripsEngineKmL.toFixed(1)} كم/لتر (${tripsMpg.toFixed(1)} MPG).`;
      }
    } else if (tripsSumEl) {
      tripsSumEl.textContent =
        "لم تُسجّل رحلات أثناء السير بعد. سجّل رحلاتك من «فحص السيارة -> تسجيل رحلة» لمقارنة استهلاك المحرك باستهلاك المضخة.";
    }

    // قائمة فترات فحص الوقود
    const stretchesWrap = el("fuel-stretches-list");
    stretchesWrap.innerHTML = "";
    if (fuel.stretches.length === 0) {
      const p = document.createElement("p");
      p.className = "muted-note";
      p.textContent = "لا توجد فترات مكتملة بين تفليلتين كاملتين بعد.";
      stretchesWrap.appendChild(p);
    } else {
      for (const st of fuel.stretches.slice().reverse()) {
        const row = document.createElement("div");
        row.className = "saved-scan-row";
        const right = document.createElement("div");
        right.textContent = `${st.fromWhen.slice(0, 10)} إلى ${st.toWhen.slice(0, 10)} (${(st.distKm / 1.609344).toFixed(0)} ميل / ${st.litresL.toFixed(1)} لتر)`;
        const left = document.createElement("span");
        left.className = "mono";
        const engSide = tripsEngineKmL
          ? `متوسط المحرك المسجل: نحو ${tripsEngineKmL.toFixed(1)} كم/لتر`
          : "المحرك: لا رحلات مسجلة بعد";
        left.textContent = st.validForAverage
          ? `المضخة: ${st.kmPerL.toFixed(1)} كم/لتر | ${engSide}`
          : `${st.kmPerL.toFixed(1)} كم/لتر (مستبعد — راجع القيم)`;
        row.appendChild(right);
        row.appendChild(left);
        stretchesWrap.appendChild(row);
      }
    }

    // شريط التوزيع حسب الفئات الأربع
    const splitBar = el("cost-split-bar");
    const legend = el("cost-group-legend");
    splitBar.innerHTML = "";
    legend.innerHTML = "";
    for (const grp of Costs.COST_GROUPS) {
      const gFils = totals.byGroupFils[grp.key] || 0;
      if (totals.totalFilsJod > 0 && gFils > 0) {
        const seg = document.createElement("div");
        seg.className = `cost-split-seg ${grp.cssClass}`;
        seg.style.width = `${((gFils / totals.totalFilsJod) * 100).toFixed(2)}%`;
        seg.title = `${grp.label}: ${Costs.formatJod(gFils)}`;
        splitBar.appendChild(seg);
      }
      const legItem = document.createElement("div");
      legItem.className = "cost-legend-item";
      const sw = document.createElement("span");
      sw.className = `cost-swatch ${grp.cssClass}`;
      const lbl = document.createElement("span");
      lbl.textContent = `${grp.label}: ${Costs.formatJod(gFils)}`;
      legItem.appendChild(sw);
      legItem.appendChild(lbl);
      legend.appendChild(legItem);
    }

    // الرسم البياني العمودي المكدس لآخر 12 شهراً (يبدأ من الصفر دائماً)
    const chart = el("cost-months-chart");
    chart.innerHTML = "";
    const maxMonthFils = Math.max(1, ...months12.map((m) => m.totalFils));
    for (const m of months12) {
      const colBtn = document.createElement("button");
      colBtn.type = "button";
      colBtn.className = "month-col-btn";
      colBtn.title = `${m.ym}: ${Costs.formatJod(m.totalFils)} (${m.count} سجل)`;
      colBtn.addEventListener("click", () => {
        el("input-history-month").value = m.ym;
        switchCostSubTab("history");
        renderCostsHistory(Costs.analyzeLedger(appState.costsLedger));
      });

      const track = document.createElement("div");
      track.className = "month-bar-track";
      if (m.totalFils > 0) {
        for (const grp of Costs.COST_GROUPS) {
          const v = m.groups[grp.key] || 0;
          if (v <= 0) continue;
          const seg = document.createElement("div");
          seg.className = `month-bar-seg ${grp.cssClass}`;
          seg.style.height = `${Math.max(2, Math.round((v / maxMonthFils) * 110))}px`;
          track.appendChild(seg);
        }
      }

      const lbl = document.createElement("span");
      lbl.className = "month-label";
      lbl.textContent = m.shortLabel;

      colBtn.appendChild(track);
      colBtn.appendChild(lbl);
      chart.appendChild(colBtn);
    }

    // مزامنة حقول الإعدادات
    el("input-cost-car-name").value = ledger.car.name || "";
    el("select-cost-default-unit").value = ledger.car.odoUnit === "km" ? "km" : "mi";
    el("select-oil-base-unit").value = ledger.car.odoUnit === "km" ? "km" : "mi";
    el("input-oil-every-km").value = String(ledger.oilReminder.everyKm || 8000);
    el("input-oil-every-months").value = String(ledger.oilReminder.everyMonths || 6);
  }

  function renderCostsHistory(report) {
    const listEl = el("cost-history-list");
    const sumBadge = el("history-filter-sum");
    if (!listEl) return;

    const q = el("input-history-search").value.trim().toLowerCase();
    const filterType = el("select-history-type").value;
    const filterMonth = el("input-history-month").value; // YYYY-MM

    const newestFirst = report.sortedActive.slice().reverse();
    const filtered = newestFirst.filter((e) => {
      if (filterType !== "ALL" && e.type !== filterType) return false;
      if (filterMonth && !String(e.when || "").startsWith(filterMonth)) return false;
      if (q) {
        const hay = [
          Costs.TYPE_MAP[e.type] ? Costs.TYPE_MAP[e.type].label : e.type,
          e.what,
          e.codes,
          e.note,
          e.when
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const sumFils = filtered.reduce((acc, e) => acc + ((e.cur || "JOD") === "JOD" ? e.amount : 0), 0);
    sumBadge.textContent = `${filtered.length} سجل — ${Costs.formatJod(sumFils)}`;

    listEl.innerHTML = "";
    if (filtered.length === 0) {
      const empty = document.createElement("p");
      empty.className = "muted-note";
      empty.textContent =
        report.sortedActive.length === 0
          ? "لا توجد مصاريف مسجلة بعد. ابدأ بتسجيل تعبئة وقود أو غيار زيت."
          : "لا توجد سجلات تطابق شروط البحث أو التصفية الحالية.";
      listEl.appendChild(empty);
      return;
    }

    for (const e of filtered) {
      const card = document.createElement("article");
      card.className = "cost-entry-card";

      const top = document.createElement("div");
      top.className = "cost-entry-top";

      const title = document.createElement("span");
      title.className = "cost-entry-title";
      const tLabel = Costs.TYPE_MAP[e.type] ? Costs.TYPE_MAP[e.type].label : e.type;
      title.textContent = e.what ? `${tLabel} — ${e.what}` : tLabel;

      const amt = document.createElement("span");
      amt.className = "cost-entry-amount";
      amt.textContent = Costs.formatJod(e.amount);

      top.appendChild(title);
      top.appendChild(amt);
      card.appendChild(top);

      const meta = document.createElement("div");
      meta.className = "cost-entry-meta";
      const dtSpan = document.createElement("span");
      dtSpan.textContent = `التاريخ: ${e.when}`;
      meta.appendChild(dtSpan);

      if (e.odo !== null && e.odo !== undefined) {
        const odoFits = report.fittingOdoIds.has(e.id);
        const odoSpan = document.createElement("span");
        const uLbl = e.odoUnit === "km" ? "كم" : "ميل";
        odoSpan.textContent = odoFits
          ? `العداد: ${e.odo.toLocaleString("en-US")} ${uLbl}`
          : `العداد: ${e.odo.toLocaleString("en-US")} ${uLbl} (غير منسجم مع التسلسل — لم يُحسب للمسافة)`;
        if (!odoFits) odoSpan.className = "note-item-warn";
        meta.appendChild(odoSpan);
      }

      if (e.type === "FUEL") {
        const fSpan = document.createElement("span");
        const tankTxt = e.full ? "تفليلة كاملة" : "تعبئة جزئية";
        const lTxt = e.litres ? ` (${Costs.formatLitres(e.litres)})` : "";
        fSpan.textContent = `${tankTxt}${lTxt}`;
        meta.appendChild(fSpan);
      }

      if (e.codes) {
        const cSpan = document.createElement("span");
        cSpan.textContent = `أكواد: ${e.codes}`;
        meta.appendChild(cSpan);
      }
      card.appendChild(meta);

      // نتيجة كم/لتر لتعبئات الوقود
      if (e.type === "FUEL" && report.fuel.fuelResultsById[e.id]) {
        const fRes = report.fuel.fuelResultsById[e.id];
        const fLine = document.createElement("div");
        fLine.className = "field-hint";
        fLine.textContent = `استهلاك الوقود: ${fRes.label}`;
        card.appendChild(fLine);
      }

      // الملاحظة العربية في سطر مستقل باتجاه تلقائي دون خلط مع الأرقام
      if (e.note) {
        const noteP = document.createElement("p");
        noteP.className = "cost-entry-note";
        noteP.textContent = e.note;
        card.appendChild(noteP);
      }

      const actions = document.createElement("div");
      actions.className = "button-row";

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "btn btn-secondary btn-sm";
      editBtn.textContent = "تعديل";
      editBtn.addEventListener("click", () => loadEntryIntoFormForEdit(e));

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn btn-danger-outline btn-sm";
      delBtn.textContent = "حذف";
      delBtn.addEventListener("click", () => initiateDeleteCostEntry(e));

      actions.appendChild(editBtn);
      actions.appendChild(delBtn);
      card.appendChild(actions);

      listEl.appendChild(card);
    }
  }

  function initiateDeleteCostEntry(entry) {
    if (entry.type === "FUEL") {
      appState.pendingFuelDeleteId = entry.id;
      el("fuel-delete-modal").classList.remove("hidden");
      el("fuel-delete-modal").scrollIntoView({ behavior: "smooth", block: "nearest" });
      return;
    }
    executeCostSoftDelete(entry.id, false);
  }

  function executeCostSoftDelete(entryId, didFillHappen) {
    const token = Costs.softDeleteEntry(appState.costsLedger, entryId, { didFillHappen });
    el("fuel-delete-modal").classList.add("hidden");
    appState.pendingFuelDeleteId = null;
    if (!token) return;
    if (!saveCostsLedger()) {
      alert("تعذر حفظ التغيير في ذاكرة المتصفح.");
      return;
    }
    appState.lastUndoToken = token;
    el("cost-undo-text").textContent = didFillHappen
      ? "حُذفت التعبئة ووُسمت التعبئة التالية بوجود تعبئة غير مسجلة لحماية دقة كم/لتر."
      : "تم حذف السجل.";
    el("cost-undo-bar").classList.remove("hidden");
    renderCostsAll();
  }

  function renderCostsBackupMeta() {
    const badge = el("last-external-copy-badge");
    if (!badge) return;
    const ts = appState.costsMeta.lastExternalCopyMs || 0;
    if (!ts) {
      badge.textContent = "لم تُحفظ نسخة خارجية بعد";
    } else {
      const days = Math.max(0, Math.floor((Date.now() - ts) / 86400000));
      badge.textContent =
        days === 0
          ? "آخر نسخة خارجية: اليوم"
          : `آخر نسخة خارجية: منذ ${days} يوم`;
    }
  }

  function markExternalCopyDone() {
    appState.costsMeta.lastExternalCopyMs = Date.now();
    saveCostsMeta();
    renderCostsBackupMeta();
  }

  function bindCostsEvents() {
    // اختصارات الرئيسية
    el("btn-home-add-fuel").addEventListener("click", () => {
      resetCostForm("FUEL", false);
      appState.costForm.type = "FUEL";
      renderCostTypePills();
      syncCostFormVisibility();
      switchMainTab("costs");
      switchCostSubTab("add");
    });

    el("btn-home-open-costs").addEventListener("click", () => {
      switchMainTab("costs");
      switchCostSubTab("summary");
    });

    el("btn-home-oil-open").addEventListener("click", () => {
      switchMainTab("costs");
      switchCostSubTab("summary");
    });

    // التبويبات الفرعية للمصاريف
    document.querySelectorAll(".cost-subtab-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchCostSubTab(btn.dataset.costsub));
    });

    // أزرار بطاقة الزيت والإعدادات
    el("btn-oil-enter-last").addEventListener("click", () => {
      el("oil-baseline-box").classList.remove("hidden");
    });
    el("btn-cancel-oil-baseline").addEventListener("click", () => {
      el("oil-baseline-box").classList.add("hidden");
    });
    el("btn-oil-dont-know").addEventListener("click", () => {
      appState.costsLedger.car.oilUnknownAck = true;
      saveCostsLedger();
      renderCostsAll();
    });
    el("btn-save-oil-baseline").addEventListener("click", () => {
      const d = el("input-oil-base-date").value;
      if (!d) {
        alert("اختر تاريخ آخر غيار زيت أولاً.");
        return;
      }
      const odoRes = Costs.parseOdometer(el("input-oil-base-odo").value);
      if (!odoRes.ok) {
        alert(odoRes.error);
        return;
      }
      appState.costsLedger.car.oilBaselineDate = d;
      appState.costsLedger.car.oilBaselineOdo = odoRes.value;
      appState.costsLedger.car.oilBaselineUnit =
        el("select-oil-base-unit").value === "km" ? "km" : "mi";
      appState.costsLedger.car.oilUnknownAck = false;
      saveCostsLedger();
      el("oil-baseline-box").classList.add("hidden");
      renderCostsAll();
    });

    el("btn-add-full-oil-entry").addEventListener("click", () => {
      el("oil-baseline-box").classList.add("hidden");
      resetCostForm("OIL", false);
      appState.costForm.type = "OIL";
      renderCostTypePills();
      syncCostFormVisibility();
      switchCostSubTab("add");
    });

    el("btn-quick-new-fuel").addEventListener("click", () => {
      appState.costForm.editingId = null;
      appState.costForm.type = "FUEL";
      renderCostTypePills();
      syncCostFormVisibility();
      switchCostSubTab("add");
    });

    el("btn-quick-new-oil").addEventListener("click", () => {
      appState.costForm.editingId = null;
      appState.costForm.type = "OIL";
      renderCostTypePills();
      syncCostFormVisibility();
      switchCostSubTab("add");
    });

    el("btn-toggle-cost-settings").addEventListener("click", () => {
      el("cost-settings-box").classList.toggle("hidden");
    });

    el("btn-save-cost-settings").addEventListener("click", () => {
      const name = el("input-cost-car-name").value.trim() || "فورد إسكيب 2007 هجينة";
      const unit = el("select-cost-default-unit").value === "km" ? "km" : "mi";
      const kmVal = parseInt(Costs.normalizeDigits(el("input-oil-every-km").value), 10);
      const moVal = parseInt(Costs.normalizeDigits(el("input-oil-every-months").value), 10);
      if (!Number.isFinite(kmVal) || kmVal < 1000 || kmVal > 30000) {
        alert("أدخل مسافة غيار زيت معقولة بين 1,000 و 30,000 كم.");
        return;
      }
      if (!Number.isFinite(moVal) || moVal < 1 || moVal > 24) {
        alert("أدخل مدة غيار زيت معقولة بين 1 و 24 شهراً.");
        return;
      }
      appState.costsLedger.car.name = name;
      appState.costsLedger.car.odoUnit = unit;
      appState.costsLedger.oilReminder.everyKm = kmVal;
      appState.costsLedger.oilReminder.everyMonths = moVal;
      appState.costsLedger.oilReminder.rev = (appState.costsLedger.oilReminder.rev || 1) + 1;
      appState.costsLedger.oilReminder.changed = Date.now();
      saveCostsLedger();
      el("select-cost-odo-unit").value = unit;
      el("cost-settings-toast").textContent = "تم حفظ الإعدادات.";
      renderCostsAll();
    });

    // نموذج إضافة/تعديل المصروف
    el("btn-tank-full").addEventListener("click", () => {
      appState.costForm.tankFull = 1;
      syncCostFormVisibility();
      saveCostDraft();
    });
    el("btn-tank-partial").addEventListener("click", () => {
      appState.costForm.tankFull = 0;
      syncCostFormVisibility();
      saveCostDraft();
    });

    el("btn-mode-litres").addEventListener("click", () => {
      appState.costForm.fuelInputMode = "L";
      syncCostFormVisibility();
      saveCostDraft();
    });
    el("btn-mode-price").addEventListener("click", () => {
      appState.costForm.fuelInputMode = "P";
      syncCostFormVisibility();
      saveCostDraft();
    });

    [
      "input-cost-amount",
      "input-cost-odo",
      "input-fuel-qty-or-price",
      "input-cost-date",
      "input-cost-time",
      "input-cost-what",
      "input-cost-codes",
      "input-cost-note"
    ].forEach((id) => {
      el(id).addEventListener("input", () => {
        updateCostLiveHints();
        saveCostDraft();
      });
    });

    el("select-cost-odo-unit").addEventListener("change", saveCostDraft);
    el("chk-fuel-missed").addEventListener("change", saveCostDraft);

    el("btn-save-cost-entry").addEventListener("click", handleSaveCostClick);
    el("btn-reset-cost-form").addEventListener("click", () => {
      el("cost-form-toast").textContent = "";
      resetCostForm(appState.costForm.type, true);
    });

    el("btn-confirm-odo-save").addEventListener("click", () => {
      el("odo-sanity-box").classList.add("hidden");
      if (appState.costForm.pendingCandidate) {
        commitCostCandidate(appState.costForm.pendingCandidate);
      }
    });
    el("btn-cancel-odo-save").addEventListener("click", () => {
      el("odo-sanity-box").classList.add("hidden");
      appState.costForm.pendingCandidate = null;
      el("input-cost-odo").focus();
    });

    // البحث والتصفية والحذف والتراجع في السجل
    ["input-history-search", "select-history-type", "input-history-month"].forEach((id) => {
      el(id).addEventListener("input", () =>
        renderCostsHistory(Costs.analyzeLedger(appState.costsLedger))
      );
      el(id).addEventListener("change", () =>
        renderCostsHistory(Costs.analyzeLedger(appState.costsLedger))
      );
    });

    el("btn-clear-history-filters").addEventListener("click", () => {
      el("input-history-search").value = "";
      el("select-history-type").value = "ALL";
      el("input-history-month").value = "";
      renderCostsHistory(Costs.analyzeLedger(appState.costsLedger));
    });

    el("btn-fuel-del-happened").addEventListener("click", () => {
      if (appState.pendingFuelDeleteId) {
        executeCostSoftDelete(appState.pendingFuelDeleteId, true);
      }
    });
    el("btn-fuel-del-mistake").addEventListener("click", () => {
      if (appState.pendingFuelDeleteId) {
        executeCostSoftDelete(appState.pendingFuelDeleteId, false);
      }
    });
    el("btn-fuel-del-cancel").addEventListener("click", () => {
      appState.pendingFuelDeleteId = null;
      el("fuel-delete-modal").classList.add("hidden");
    });

    el("btn-cost-undo").addEventListener("click", () => {
      if (!appState.lastUndoToken) return;
      if (Costs.undoSoftDelete(appState.costsLedger, appState.lastUndoToken)) {
        saveCostsLedger();
        appState.lastUndoToken = null;
        el("cost-undo-bar").classList.add("hidden");
        renderCostsAll();
      }
    });

    // النسخ الاحتياطي النصي #HDCOSTS|1 والدمج
    el("btn-download-costs-txt").addEventListener("click", () => {
      const txt = Costs.serializeHdCostsText(appState.costsLedger);
      const ym = Costs.formatLocalWhen().slice(0, 7);
      downloadTextFile(txt, `car_costs_${ym}.txt`, "text/plain;charset=utf-8");
      markExternalCopyDone();
      el("costs-backup-toast").textContent = `تم تنزيل ملف المصاريف car_costs_${ym}.txt`;
    });

    el("btn-share-costs-txt").addEventListener("click", async () => {
      const txt = Costs.serializeHdCostsText(appState.costsLedger);
      const ym = Costs.formatLocalWhen().slice(0, 7);
      if (navigator.share) {
        try {
          await navigator.share({
            title: `سجل مصاريف السيارة (${ym})`,
            text: txt
          });
          markExternalCopyDone();
          return;
        } catch (_) {}
      }
      await copyTextWithToast(
        txt,
        "costs-backup-toast",
        "تم نسخ ملف المصاريف النصي (#HDCOSTS) للحافظة لإرساله لنفسك."
      );
      markExternalCopyDone();
    });

    el("input-import-costs-txt").addEventListener("change", (ev) => {
      const file = ev.target.files && ev.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = Costs.parseHdCostsText(String(reader.result));
          if (parsed.higherSchema) {
            alert("هذا الملف كُتب بإصدار أحدث من التطبيق؛ لا يمكن الكتابة فوقه بهذا الإصدار.");
            return;
          }
          const prev = Costs.previewImportLedger(parsed.ledger);
          appState.pendingCostsImport = parsed.ledger;
          const warnParts = [];
          if (parsed.incompleteEnd) {
            warnParts.push("تنبيه: سطر النهاية END مفقود أو غير مطابق؛ قد يكون الملف مقطوعاً.");
          }
          if (parsed.damagedCount > 0) {
            warnParts.push(`تنبيه: تعذر قراءة ${parsed.damagedCount} سطر تالف (لن يدخل في المجموع).`);
          }
          el("costs-import-preview-text").textContent =
            `يحتوي الملف على ${prev.activeCount} سجل نشط بإجمالي ${Costs.formatJod(prev.totalFils)} (من ${prev.firstDate} إلى ${prev.lastDate}). ` +
            (warnParts.length ? warnParts.join(" ") : "الملف سليم ومكتمل.");
          el("costs-import-preview-box").classList.remove("hidden");
        } catch (err) {
          alert("تعذرت قراءة ملف المصاريف: " + (err.message || err));
        } finally {
          ev.target.value = "";
        }
      };
      reader.readAsText(file);
    });

    el("btn-confirm-costs-merge").addEventListener("click", () => {
      if (!appState.pendingCostsImport) return;
      const merged = Costs.mergeLedgers(appState.costsLedger, appState.pendingCostsImport);
      appState.costsLedger = merged.ledger;
      if (!saveCostsLedger()) {
        alert("تعذر حفظ الدمج في ذاكرة المتصفح.");
        return;
      }
      appState.pendingCostsImport = null;
      el("costs-import-preview-box").classList.add("hidden");
      el("costs-backup-toast").textContent = `تم الدمج بنجاح: أُضيف ${merged.added} سجل جديد، وحُدّث ${merged.updated} سجل.`;
      renderCostsAll();
    });

    el("btn-cancel-costs-merge").addEventListener("click", () => {
      appState.pendingCostsImport = null;
      el("costs-import-preview-box").classList.add("hidden");
    });

    bindTripEvents();
    bindMechanicEvents();
  }

  // ==================== وضع الميكانيكي المقفل وسجل التدقيق (v0.6) ====================

  let mechTimer = null;

  function mechToast(msg) {
    el("mech-toast").textContent = msg || "";
  }

  // واصلة غير قاطعة حتى لا ينكسر الكود وحالته (P0AA7-60) على سطرين
  // وعزل اتجاه «745 P0AA7» والتاريخ حتى لا ينقلب ترتيبهما داخل السطر العربي
  const keepCodes = (text) =>
    text
      .replace(/([PCBU][0-9A-F]{4})-([0-9A-F]{2})/g, "$1\u2011$2")
      .replace(/\b7[0-9A-F]{2} [PCBU][0-9A-F]{4}|\d{4}-\d\d-\d\d \d\d:\d\d(:\d\d)? UTC/g, "\u2066$&\u2069");

  function addLine(box, text, className = "finding-line") {
    const p = document.createElement("p");
    p.className = className;
    p.textContent = keepCodes(text);
    box.appendChild(p);
  }

  function renderMechanicCountdown() {
    const ms = mech.remainingMs(); // تُقفل الوضع بنفسها إن انتهت المدة
    if (ms <= 0) return;
    const sec = Math.ceil(ms / 1000);
    const clock = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
    el("mechanic-bar-text").textContent = `وضع الميكانيكي مفتوح — يُقفل بعد ${clock}`;
  }

  function dropMechPlan() {
    appState.mechPlan = null;
    el("mech-plan-box").classList.add("hidden");
    el("mech-clear-word").value = "";
  }

  function renderMechanicMode() {
    const open = mech.isOpen();
    el("mechanic-bar").classList.toggle("hidden", !open);
    el("mech-locked").classList.toggle("hidden", open);
    el("mech-open").classList.toggle("hidden", !open);
    const badge = el("mech-status-badge");
    badge.className = open ? "status-badge danger" : "status-badge";
    badge.textContent = open ? "مفتوح" : "مقفل";

    const pin = mech.hasPin();
    el("mech-unlock-pin-wrap").classList.toggle("hidden", !pin);
    el("btn-mech-pin-remove").classList.toggle("hidden", !pin);
    el("mech-pin-state").textContent = pin ? "الرمز مفعّل." : "لا يوجد رمز.";

    const tcm = mech.isTransaxleEnabled();
    el("chk-mech-tcm").disabled = !tcm;
    if (!tcm) el("chk-mech-tcm").checked = false;
    el("mech-tcm-row").classList.toggle("hidden", tcm);

    clearInterval(mechTimer);
    mechTimer = null;
    if (open) {
      renderMechanicCountdown();
      mechTimer = setInterval(renderMechanicCountdown, 1000);
    } else {
      dropMechPlan();
      el("mech-unlock-word").value = "";
      el("mech-unlock-pin").value = "";
      el("mech-tcm-word").value = "";
      if (mech.lockReason()) mechToast(mech.lockReason());
    }
  }

  function renderMechPlan(plan) {
    const body = el("mech-plan-body");
    body.innerHTML = "";
    for (const u of plan.units) {
      addLine(body, `سيُمسح من ${u.unit.name} [${u.unit.addr}]: ${u.display.join("، ")}`, "mech-plan-codes");
    }
    for (const s of plan.skipped) addLine(body, `لن يُمسح ${s.unit.name} [${s.unit.addr}]: ${s.reason}`);
    const ul = document.createElement("ul");
    ul.className = "note-list";
    for (const w of plan.warnings) {
      const li = document.createElement("li");
      li.className = "note-item-warn";
      li.textContent = keepCodes(w);
      ul.appendChild(li);
    }
    body.appendChild(ul);
    const hasWork = plan.units.length > 0;
    if (!hasWork) addLine(body, "لا يوجد ما يُمسح، ولم يُرسل أي أمر مسح.");
    el("mech-confirm-row").classList.toggle("hidden", !hasWork);
    el("mech-clear-word").value = "";
    el("mech-plan-box").classList.remove("hidden");
  }

  function renderMechResult(out) {
    const body = el("mech-result-body");
    body.innerHTML = "";
    const list = (codes) => (codes === null ? "غير مقروء" : codes.length ? codes.join("، ") : "لا يوجد");
    const labels = {
      ACCEPTED: "قُبل المسح",
      REFUSED: "رُفض المسح",
      NO_ANSWER: "لا رد — النتيجة مجهولة",
      NOT_SENT: "لم يُرسل"
    };
    for (const r of out.results) {
      const div = document.createElement("div");
      div.className = r.outcome === "ACCEPTED" ? "finding-item" : "finding-item lvl-2";
      addLine(div, `${r.unit.name} [${r.unit.addr}]: ${labels[r.outcome]}`, "finding-title");
      addLine(div, r.message);
      addLine(div, `قبل المسح: ${list(r.before)}`);
      if (r.outcome !== "NOT_SENT") {
        addLine(div, `زال بعد إعادة القراءة: ${list(r.cleared)}`);
        addLine(div, `بقي أو عاد فوراً: ${list(r.remaining)}`);
        if (r.appeared && r.appeared.length) addLine(div, `ظهر جديداً: ${list(r.appeared)}`);
      }
      body.appendChild(div);
    }
    if (out.anySent) {
      addLine(body, `أكواد بطارية الهايبرد (745) بعد المسح: ${list(out.battery)}. لا يمسحها هذا التطبيق.`);
      addLine(body, "الخطوة التالية: أطفئ السيارة، ثم أعدها إلى READY، ثم افحصها من جديد. الكود الذي يعود عطله قائم.");
      addLine(body, "التحذيرات المحفوظة باقية، ولا تزول إلا بزر «تم إصلاحها في الكراج» بعد إصلاح فعلي.");
    }
    if (!out.auditOk) {
      addLine(body, "تنبيه: تعذر حفظ بعض السطور في سجل التدقيق لامتلاء التخزين. انسخ هذه النتيجة الآن.", "error-line");
    }
    el("mech-result-box").classList.remove("hidden");
  }

  function renderMechRecords() {
    el("mech-audit-view").textContent = mech.audit.exportText();
    const box = el("mech-snapshots-list");
    box.innerHTML = "";
    const keys = mech.snapshotKeys();
    if (keys.length === 0) addLine(box, "لا توجد لقطات محفوظة بعد.", "muted-note");
    for (const key of keys) {
      const row = document.createElement("div");
      row.className = "saved-scan-row";
      const stamp = key.slice(Mechanic.SNAPSHOT_PREFIX.length);
      addLine(row, `لقطة ${stamp.slice(0, 10)} ${stamp.slice(11, 19).replace(/-/g, ":")} UTC`);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-secondary btn-sm";
      btn.textContent = "تصدير";
      btn.addEventListener("click", () =>
        downloadTextFile(mech.readSnapshot(key) || "", `escape2007-before_clear_${stamp}.txt`)
      );
      row.appendChild(btn);
      box.appendChild(row);
    }
  }

  // غلاف موحّد: يحجز القطعة ويوقف الحساسات وينتظر آخر قراءة لها قبل أي خطوة
  async function runMechanicStep(work) {
    if (appState.busy) {
      mechToast("انتظر انتهاء العملية الجارية ثم أعد المحاولة.");
      return;
    }
    if (!appState.connected || !appState.elm) {
      mechToast("اتصل بقطعة KONNWEI أولاً (أو شغّل المحاكي).");
      return;
    }
    appState.busy = true;
    el("btn-mech-prepare").disabled = true;
    el("btn-mech-execute").disabled = true;
    el("btn-mech-after").disabled = true;
    mechToast("");
    try {
      stopSensorsLive();
      if (appState.sensorsLoop) await appState.sensorsLoop;
      acquireWakeLock();
      const rec = currentCarRecord();
      await work({
        isTripActive: () => Boolean(appState.activeTripSession),
        scanOptions: { driverFlags: rec.driverFlags, savedWarnings: rec.savedWarnings },
        onStep: setProgress
      });
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      appendBleLog(`[وضع الميكانيكي] ${msg}`);
      mechToast(msg);
    } finally {
      appState.busy = false;
      el("btn-mech-prepare").disabled = false;
      el("btn-mech-execute").disabled = false;
      el("btn-mech-after").disabled = false;
      setProgress("");
      renderMechRecords();
    }
  }

  function prepareMechanicClear() {
    const units = [];
    if (el("chk-mech-engine").checked) units.push("ENGINE");
    if (el("chk-mech-tcm").checked) units.push("TRANSAXLE");
    dropMechPlan();
    el("mech-result-box").classList.add("hidden");
    return runMechanicStep(async (opts) => {
      const plan = await mech.prepareClearPlan(
        appState.elm,
        Object.assign(opts, { units, persistWarnings: applyScan })
      );
      appState.mechPlan = plan;
      renderMechPlan(plan);
      mechToast("حُفظت اللقطة على الهاتف. راجع الخطة قبل التأكيد.");
    });
  }

  function executeMechanicClear() {
    return runMechanicStep(async (opts) => {
      const ticket = mech.confirmClearTicket(appState.mechPlan, el("mech-clear-word").value);
      dropMechPlan();
      const out = await mech.executeClearTicket(appState.elm, ticket, opts);
      if (out.afterScan) {
        applyScan(out.afterScan);
        saveScanToLocalHistory(out.afterScan, true, "فحص بعد المسح");
      }
      renderMechResult(out);
    });
  }

  // قراءة فقط: يقارن أكواد الآن بلقطة ما قبل المسح ويحفظ النتيجة مع الفحوص
  function runAfterRepairCheck() {
    const body = el("mech-after-body");
    body.classList.add("hidden");
    return runMechanicStep(async ({ scanOptions, onStep }) => {
      const elm = appState.elm;
      const scan = await Engine.performFullScan(elm, Object.assign({ onStep }, scanOptions));
      applyScan(scan);
      const rec = currentCarRecord();
      const res = mech.afterRepairCheck(scan, {
        simulated: elm.link instanceof Engine.SimEscape2007Link,
        savedWarnings: rec.savedWarnings,
        driverFlags: rec.driverFlags
      });
      scan.mechanicReport = `${res.text}\n\n${scan.mechanicReport}`;
      saveScanToLocalHistory(scan, true, "فحص ما بعد الإصلاح");

      body.innerHTML = "";
      const box = document.createElement("div");
      box.className = { PASS: "finding-item", FAIL: "finding-item lvl-4" }[res.level] || "finding-item lvl-2";
      addLine(box, res.label, "finding-title");
      for (const r of res.reasons) addLine(box, r);
      for (const f of res.figures) addLine(box, f, "muted-note");
      body.appendChild(box);
      body.classList.remove("hidden");
      mechToast("حُفظت النتيجة مع الفحوص المحفوظة.");
    });
  }

  function bindMechanicEvents() {
    // أخطاء الإدخال تظهر في سطر البطاقة نفسه
    const guarded = (fn) => () => {
      try {
        mechToast("");
        fn();
      } catch (err) {
        mechToast(err.message || String(err));
      }
    };
    el("btn-mech-unlock").addEventListener(
      "click",
      guarded(() => mech.unlock(el("mech-unlock-word").value, el("mech-unlock-pin").value))
    );
    el("btn-mechanic-lock").addEventListener("click", () => mech.lock());
    el("btn-mech-tcm").addEventListener(
      "click",
      guarded(() => {
        mech.enableTransaxle(el("mech-tcm-word").value);
        el("chk-mech-tcm").checked = true;
      })
    );
    el("btn-mech-prepare").addEventListener("click", prepareMechanicClear);
    el("btn-mech-execute").addEventListener("click", executeMechanicClear);
    el("btn-mech-cancel").addEventListener("click", dropMechPlan);
    el("btn-mech-after").addEventListener("click", runAfterRepairCheck);
    el("btn-awake-test").addEventListener("click", runAwakeTest);

    el("btn-mech-pin-save").addEventListener(
      "click",
      guarded(() => {
        mech.setPin(el("mech-pin-new").value);
        el("mech-pin-new").value = "";
        renderMechanicMode();
        mechToast("حُفظ الرمز.");
      })
    );
    el("btn-mech-pin-remove").addEventListener("click", () => {
      mech.removePin();
      renderMechanicMode();
      mechToast("أُزيل الرمز.");
    });

    el("btn-mech-audit-copy").addEventListener("click", () =>
      copyTextWithToast(mech.audit.exportText(), "mech-audit-toast", "تم نسخ سجل التدقيق.")
    );
    el("btn-mech-audit-download").addEventListener("click", () =>
      downloadTextFile(mech.audit.exportText(), `escape2007-audit_log-${new Date().toISOString().slice(0, 10)}.txt`)
    );
    window.addEventListener("pagehide", () => mech.lock("أُقفل وضع الميكانيكي لإغلاق الصفحة."));
  }

  // ==================== قسم تسجيل الرحلات والفحص أثناء السير (v0.5) ====================

  function openTripRecorderScreen() {
    stopSensorsLive();
    switchMainTab("trip");
  }

  function createKonnweiLink() {
    const link = new Engine.WebBleLink(appendBleLog, onLinkLost);
    const origConnect = link.connect.bind(link);
    link.connect = () => origConnect("konnwei");
    return link;
  }

  function updateTripLiveDisplay(upd) {
    const s = upd.sample;
    const v = s.values;
    el("trip-live-meta").textContent = `${upd.samplesCount} عينة | ${Math.round(upd.elapsedSec)} ث`;

    if (v.speed_mph !== null) {
      el("trip-live-speed").textContent = `${v.speed_mph.toFixed(1)} mph (${Math.round(v.speed_kmh)} كم/س)`;
    } else {
      el("trip-live-speed").textContent = "غير مقروء";
    }
    el("trip-live-dist").textContent = `المسافة: ${upd.distanceMi.toFixed(2)} ميل (${upd.distanceKm.toFixed(2)} كم)`;

    const shown = (x) => (typeof x === "number" ? `${x.toFixed(0)}%` : "غير مقروء");
    const pedal = v.pedal !== null ? v.pedal : v.pedal_e;
    el("trip-live-throttle").textContent = `الدعسة ${shown(pedal)} | الثروتل: المطلوبة ${shown(v.throttle_cmd)}، الفعلية ${shown(v.throttle)}`;

    el("trip-live-delta").textContent =
      v.mod_delta !== null ? `${v.mod_delta.toFixed(2)} V` : "غير مقروء";
    const socStr = v.soc !== null ? `${v.soc.toFixed(1)}%` : "—";
    const pvStr = v.pack_v !== null ? `${v.pack_v.toFixed(1)}V` : "—";
    el("trip-live-soc").textContent = `الشحن: ${socStr} | الجهد: ${pvStr}`;

    const disStr = v.dis_lim !== null ? v.dis_lim.toFixed(0) : "—";
    const chgStr = v.chg_lim !== null ? v.chg_lim.toFixed(0) : "—";
    el("trip-live-limits").textContent = `${disStr} / ${chgStr} A`;
    el("trip-live-btemp").textContent =
      v.mod_tmax !== null
        ? `حرارة الخلايا: أعلى ${Math.round(v.mod_tmax)}°C / متوسط ${Math.round(v.mod_tavg)}°C`
        : "حرارة الخلايا: غير مقروء";

    el("trip-live-mect").textContent = v.mect !== null ? `${Math.round(v.mect)} °C` : "غير مقروء";

    const ectStr = v.ect !== null ? `${Math.round(v.ect)}°C` : "—";
    const rpmStr = v.rpm !== null ? `${Math.round(v.rpm)} rpm` : "—";
    el("trip-live-engine").textContent = `${ectStr} | ${rpmStr}`;
    el("trip-live-aux").textContent = v.aux_v !== null ? `شحن 12V: ${v.aux_v.toFixed(2)} V` : "شحن 12V: —";

    if (v.total_trim !== null) {
      const sign = v.total_trim > 0 ? "+" : "";
      el("trip-live-trim").textContent = `${sign}${v.total_trim.toFixed(1)} %`;
    } else {
      el("trip-live-trim").textContent = "— %";
    }

    if (upd.fast) {
      el("trip-live-soc").textContent = `الجهد: ${pvStr} | الشحن لا يُطلب في الوضع السريع`;
      el("trip-live-limits").textContent = `${disStr} A`;
      el("trip-live-engine").textContent = rpmStr;
      for (const id of ["trip-live-btemp", "trip-live-mect", "trip-live-aux", "trip-live-trim"]) {
        el(id).textContent = "لا يُطلب في الوضع السريع";
      }
    }
  }

  function recordPersistentWarningsFromTrip(tripRec) {
    const rec = currentCarRecord();
    const dateStr = new Date().toLocaleDateString("ar-JO", {
      year: "numeric",
      month: "short",
      day: "numeric"
    });
    let changed = false;

    for (const hw of tripRec.persistentHeatWarnings || []) {
      const exists = rec.savedWarnings.find((w) => w.code === hw.code);
      const item = Object.assign({ date: dateStr }, hw);
      if (exists) Object.assign(exists, item);
      else rec.savedWarnings.push(item);
      changed = true;
    }

    if (changed) {
      saveStore();
      renderPersistentWarningsAndHomeVerdict();
    }
  }

  // إن لم يكن متصلاً بعد، نتصل بقطعة KONNWEI تلقائياً دون الحاجة للرجوع للرئيسية!
  async function ensureTripConnection(toast) {
    if (appState.connected && appState.elm) return true;
    if (!navigator.bluetooth) {
      alert("افتح الرابط في متصفح Bluefy على الآيفون للاتصال بقطعة KONNWEI، أو جرّب زر محاكي الرحلة من شاشة (المزيد ...).");
      return false;
    }
    toast.textContent = "جاري الاتصال بقطعة KONNWEI...";
    await startSession(createKonnweiLink(), false);
    if (appState.connected && appState.elm) return true;
    toast.textContent = "لم يكتمل الاتصال بالقطعة؛ أعد المحاولة.";
    return false;
  }

  async function runThrottleCheck() {
    const out = el("throttle-check-status");
    if (appState.activeTripSession || appState.busy) {
      out.textContent = "انتظر انتهاء العملية الجارية ثم أعد الفحص.";
      return;
    }
    acquireWakeLock();
    el("btn-throttle-check").disabled = true;
    try {
      if (!(await ensureTripConnection(out))) return;
      appState.busy = true;
      stopSensorsLive();
      if (appState.sensorsLoop) await appState.sensorsLoop;
      out.textContent = "جاري سؤال السيارة...";
      const res = await Trips.checkThrottleReadings(appState.elm, {
        onReady: () => {
          out.textContent = "الآن: دس دعسة البنزين ببطء إلى آخرها ثم ارفع، وكرر حتى تظهر النتيجة (نحو 15 ثانية).";
        }
      });
      const sim = appState.elm.link instanceof Engine.SimEscape2007Link ? "محاكي، وليست سيارتك:\n" : "";
      out.textContent = sim + Trips.throttleCheckText(res);
    } catch (err) {
      out.textContent = err.message || String(err);
    } finally {
      appState.busy = false;
      el("btn-throttle-check").disabled = false;
      releaseWakeLock();
    }
  }

  async function startTripRecording(opts = {}) {
    const setupToast = el("trip-setup-toast");
    if (appState.activeTripSession) {
      if (setupToast) setupToast.textContent = "تسجيل الرحلة يعمل بالفعل في الأسفل.";
      return;
    }
    if (appState.busy) {
      if (setupToast) {
        setupToast.textContent = "انتظر ثواني قليلة حتى تنتهي قراءة الفحص الجارية ثم اضغط «بدء تسجيل الرحلة الآن».";
      }
      return;
    }

    stopSensorsLive();
    if (setupToast) setupToast.textContent = "";
    acquireWakeLock(); // قبل الاتصال، وما زالت لمسة الزر نافذة

    if (!(await ensureTripConnection(setupToast))) return;

    const modeVal = opts.forceMode || el("select-trip-mode").value;
    const watchParked = modeVal === "watch";
    const fast = modeVal === "fast";
    const note = opts.forceNote !== undefined ? opts.forceNote : el("input-trip-note").value;

    appState.busy = true;
    try {
      acquireWakeLock();

      el("trip-status-badge").className = "status-badge ok";
      el("trip-status-badge").textContent = watchParked ? "مراقبة نشطة" : "يسجّل أثناء السير";
      el("btn-trip-start").disabled = true;
      el("trip-active-card").classList.remove("hidden");
      el("trip-live-headline").textContent = watchParked
        ? "جاري المراقبة المتصلة أثناء الوقوف..."
        : "جاري تسجيل الرحلة أثناء السير (اترك الهاتف جانباً)...";
      el("btn-trip-stop").textContent = "إيقاف التسجيل وإصدار التقرير التشخيصي";
      el("trip-live-toast").textContent = "جاري قراءة أكواد البداية وتجهيز العينات الحية...";
      el("trip-live-events-count").textContent = "العلامات والأحداث: 0";
      el("trip-live-meta").textContent = "0 عينة | 0 ث";
      el("trip-live-throttle").textContent = "الدعسة والثروتل: لم تُقرأ بعد";

      const session = new Trips.TripSession(appState.elm, {
        note,
        watchParked,
        fast,
        codeEverySec: opts.codeEverySec,
        samplePauseMs: opts.samplePauseMs,
        maxSamples: opts.maxSamples || 0,
        onUpdate: (upd) => {
          updateTripLiveDisplay(upd);
          if (upd.samplesCount === 1) {
            el("trip-live-toast").textContent = "بدأ تسجيل العينات الحية بنجاح — يمكنك التحرك الآن بأمان.";
          }
          if (opts.onSampleHook) opts.onSampleHook(upd);
        },
        onEvent: (ev) => {
          el("trip-live-events-count").textContent = `العلامات والأحداث: ${session.events.length}`;
          el("trip-live-toast").textContent = `[${ev.t} ث] ${ev.detail}`;
        }
      });

      appState.activeTripSession = session;

      const completed = await session.run();
      appState.viewedTrip = completed;

      // حفظ أحدث 15 رحلة مسجلة على الهاتف
      appState.savedTrips.unshift(completed);
      if (appState.savedTrips.length > 15) {
        appState.savedTrips = appState.savedTrips.slice(0, 15);
      }
      saveTripsStore();
      recordPersistentWarningsFromTrip(completed);

      renderTripReport(completed);
      renderSavedTripsList();
      renderCostsAll(); // لتحديث ملخص فحص الوقود من الرحلات
    } catch (err) {
      alert("حدث خطأ أثناء تسجيل الرحلة: " + (err.message || err));
    } finally {
      appState.activeTripSession = null;
      appState.busy = false;
      el("btn-trip-start").disabled = false;
      el("trip-active-card").classList.add("hidden");
      el("trip-status-badge").className = "status-badge";
      el("trip-status-badge").textContent = "جاهز للتسجيل";
      releaseWakeLock();
    }
  }

  function renderTripReport(trip) {
    if (!trip) return;
    appState.viewedTrip = trip;
    const card = el("trip-result-card");
    card.classList.remove("hidden");

    el("trip-result-title").textContent = trip.watchParked
      ? "تقرير المراقبة المتصلة أثناء الوقوف"
      : "تقرير التشخيص الحركي للرحلة (تحت الحمل)";
    el("trip-result-summary-badge").textContent = `${trip.samplesCount} عينة | ${trip.distanceMi.toFixed(2)} ميل (${trip.durationSec} ث)`;

    const vis = el("trip-findings-visual");
    vis.innerHTML = "";

    for (const u of trip.urgentFindings || []) {
      const div = document.createElement("div");
      div.className = "finding-item lvl-4";
      const p = document.createElement("p");
      p.className = "finding-line";
      p.textContent = u;
      div.appendChild(p);
      vis.appendChild(div);
    }

    for (const w of trip.loadWarnings || []) {
      const div = document.createElement("div");
      div.className = "finding-item lvl-2";
      const p = document.createElement("p");
      p.className = "finding-line";
      p.textContent = w;
      div.appendChild(p);
      vis.appendChild(div);
    }

    for (const f of trip.plainFacts || []) {
      const div = document.createElement("div");
      div.className = "finding-item";
      const p = document.createElement("p");
      p.className = "finding-line";
      p.textContent = f;
      div.appendChild(p);
      vis.appendChild(div);
    }

    el("trip-report-preview").textContent = trip.reportText || "";
  }

  function renderSavedTripsList() {
    const wrap = el("saved-trips-list");
    if (!wrap) return;
    wrap.innerHTML = "";
    const list = appState.savedTrips || [];
    if (list.length === 0) {
      const p = document.createElement("p");
      p.className = "muted-note";
      p.textContent = "لا توجد رحلات مسجلة على الهاتف بعد.";
      wrap.appendChild(p);
      return;
    }

    for (const tr of list) {
      const row = document.createElement("div");
      row.className = "saved-scan-row";

      const info = document.createElement("div");
      const dt = tr.startedIso ? tr.startedIso.slice(0, 16).replace("T", " ") : "";
      const kmlTxt = tr.engineKmPerL ? ` | ${tr.engineKmPerL} كم/لتر (${tr.engineMpg} MPG)` : "";
      info.textContent = `${dt} — ${tr.distanceMi.toFixed(2)} ميل (${tr.samplesCount} عينة، ${tr.durationSec} ث)${kmlTxt}`;

      const btns = document.createElement("div");
      btns.className = "button-row";

      const viewBtn = document.createElement("button");
      viewBtn.type = "button";
      viewBtn.className = "btn btn-secondary btn-sm";
      viewBtn.textContent = "عرض التقرير";
      viewBtn.addEventListener("click", () => {
        renderTripReport(tr);
        el("trip-result-card").scrollIntoView({ behavior: "smooth", block: "start" });
      });

      const csvBtn = document.createElement("button");
      csvBtn.type = "button";
      csvBtn.className = "btn btn-secondary btn-sm";
      csvBtn.textContent = "CSV";
      csvBtn.addEventListener("click", () => {
        const stamp = (tr.startedIso || "").slice(0, 19).replace(/[:T]/g, "-");
        downloadTextFile(tr.dataCsv || "", `escape2007-trip-${stamp}_data.csv`, "text/csv;charset=utf-8");
      });

      btns.appendChild(viewBtn);
      btns.appendChild(csvBtn);
      row.appendChild(info);
      row.appendChild(btns);
      wrap.appendChild(row);
    }
  }

  async function runSimulatedDriveTrip() {
    const simLink = new Engine.SimEscape2007Link("faulty_escape2007", appendBleLog);
    simLink.delayMs = 4;
    await startSession(simLink, false);
    openTripRecorderScreen();

    // محاكاة تسارع واقعي على فورد إسكيب 2007: ارتفاع السرعة إلى 48 ميل/س وتباعد مجموعات البطارية تحت الحمل إلى 1.45V
    simLink.speedKmh = 35;
    simLink.simOverrides = { rpm: 1850, loadPct: 55, mafGs: 14.2, modDeltaV: 0.35, disLimA: 48, mectC: 34, ectC: 64 };

    await startTripRecording({
      forceMode: "drive",
      forceNote: "رحلة محاكاة تحت التسارع لاختبار توازن البطارية والعزل",
      samplePauseMs: 80,
      maxSamples: 8,
      onSampleHook: (upd) => {
        if (upd.samplesCount === 3) {
          // محاكاة طلوع مرتفع: تباعد المجموعات يقفز إلى 1.45V وحد التفريغ يهبط إلى 12A
          simLink.speedKmh = 78; // ~48.5 mph
          simLink.simOverrides = {
            rpm: 2650,
            loadPct: 78,
            mafGs: 26.5,
            modDeltaV: 1.45,
            disLimA: 12,
            mectC: 42,
            ectC: 67,
            modTempsHex: "62491146422B44" // 30 / 28 / 26 C
          };
        } else if (upd.samplesCount === 6) {
          simLink.speedKmh = 50;
          simLink.simOverrides = {
            rpm: 1600,
            loadPct: 40,
            mafGs: 11.0,
            modDeltaV: 0.25,
            disLimA: 42,
            mectC: 41,
            ectC: 68,
            modTempsHex: "62491146422B44"
          };
        }
      }
    });
    simLink.speedKmh = 0;
    simLink.simOverrides = {};
  }

  function bindTripEvents() {
    el("btn-connect-and-trip").addEventListener("click", async () => {
      openTripRecorderScreen();
      await startTripRecording({ forceMode: "drive" });
    });
    el("btn-home-start-trip").addEventListener("click", openTripRecorderScreen);
    el("btn-wrong-goto-trip").addEventListener("click", openTripRecorderScreen);
    el("btn-sensors-goto-trip").addEventListener("click", openTripRecorderScreen);
    el("btn-sim-drive-trip").addEventListener("click", runSimulatedDriveTrip);
    el("btn-force-reload").addEventListener("click", () => {
      window.location.href = window.location.pathname + "?r=" + Date.now();
    });

    el("btn-trip-start").addEventListener("click", () => startTripRecording());
    el("btn-throttle-check").addEventListener("click", runThrottleCheck);

    el("btn-trip-marker").addEventListener("click", () => {
      if (!appState.activeTripSession) return;
      appState.activeTripSession.addMarker();
      el("trip-live-toast").textContent = "تم تسجيل علامة السائق؛ ستظهر مع القراءات اللحظية في التقرير.";
    });

    el("btn-trip-stop").addEventListener("click", () => {
      if (!appState.activeTripSession) return;
      const count = appState.activeTripSession.requestStop();
      if (count === 1) {
        el("btn-trip-stop").textContent = "جاري قراءة أكواد النهاية... (اضغط مرة ثانية للإيقاف الفوري)";
        el("trip-live-toast").textContent = "جاري إنهاء العينة وقراءة أكواد نهاية الرحلة...";
      } else {
        el("trip-live-toast").textContent = "تم طلب الإيقاف الفوري وتخطي قراءة أكواد النهاية.";
      }
    });

    el("btn-copy-trip-report").addEventListener("click", () => {
      if (!appState.viewedTrip) return;
      copyTextWithToast(
        appState.viewedTrip.reportText,
        "trip-report-toast",
        "تم نسخ تقرير الرحلة التشخيصي للحافظة."
      );
    });

    el("btn-share-trip").addEventListener("click", async () => {
      if (!appState.viewedTrip) return;
      if (navigator.share) {
        try {
          await navigator.share({
            title: "تقرير رحلة — كراجي فورد إسكيب الهجينة",
            text: appState.viewedTrip.reportText
          });
          return;
        } catch (_) {}
      }
      await copyTextWithToast(
        appState.viewedTrip.reportText,
        "trip-report-toast",
        "تم نسخ تقرير الرحلة التشخيصي للحافظة."
      );
    });

    el("btn-download-trip-csv").addEventListener("click", () => {
      if (!appState.viewedTrip) return;
      const stamp = (appState.viewedTrip.startedIso || "").slice(0, 19).replace(/[:T]/g, "-");
      downloadTextFile(
        appState.viewedTrip.dataCsv || "",
        `escape2007-trip-${stamp}_data.csv`,
        "text/csv;charset=utf-8"
      );
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    appState.activeCarKey = appState.store.activeCarKey || "car_default";
    ensureCarRecord(appState.activeCarKey);
    checkBrowserSupport();
    renderSensorsSkeleton();
    restoreCostDraftOrReset();
    bindEvents();
    renderConnectionState();
    renderDriverFlags();
    renderPersistentWarningsAndHomeVerdict();
    renderSavedScansList();
    renderSavedTripsList();
    renderCostsAll();
    renderMechanicMode();
    renderMechRecords();
  });
})();
