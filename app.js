"use strict";

/**
 * واجهة تطبيق كراجي — فورد إسكيب الهجينة (2005-2008) — الإصدار v0.2.0
 * تدير الاتصال المستمر بقطعة KONNWEI KW906، الفحص الشامل، حفظ القراءات الكاملة محلياً قبل المشاركة،
 * وحفظ التحذيرات الخطيرة لكل سيارة حتى تأكيد الإصلاح.
 */

(function () {
  const Engine = window.FordDiagEngine;
  const DtcDb = window.FordDtcDb;
  const Sensors = window.FordSensors;

  const STORAGE_KEY = "karaji_escape_v1";

  const appState = {
    link: null,
    elm: null,
    connected: false,
    busy: false,
    wakeLock: null,
    activeCarKey: "car_default",
    lastScan: null,
    lastSensorRound: null,
    liveSensorsActive: false,
    liveSensorsStartedAt: 0,
    bleLogs: [],
    store: loadStore()
  };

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

  async function acquireWakeLock() {
    try {
      if ("wakeLock" in navigator && !appState.wakeLock) {
        appState.wakeLock = await navigator.wakeLock.request("screen");
      }
    } catch (_) {}
  }

  async function releaseWakeLock() {
    try {
      if (appState.wakeLock) {
        await appState.wakeLock.release();
        appState.wakeLock = null;
      }
    } catch (_) {}
  }

  // ---- التنقل بين التبويبات ----

  function switchMainTab(tabName) {
    if (tabName !== "sensors" && appState.liveSensorsActive) {
      stopSensorsLive("تم إيقاف التحديث الحي لمغادرة شاشة الحساسات.");
    }
    const allPanels = ["home", "check", "sensors", "costs", "more"];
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
    saveStore();
  }

  function saveScanToLocalHistory(scan, isFullRead) {
    const entry = {
      id: "scan_" + Date.now(),
      timestamp: scan.timestamp,
      type: isFullRead ? "قراءة كاملة" : "فحص شامل",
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
      topTxt.textContent = `تحذير خطير محفوظ لهذه السيارة (${codes}): لا تقُد السيارة قبل إصلاحها في كراج هايبرد. الفحص في وضع P فقط (قراءة فقط).`;
      topBar.classList.remove("hidden");
    } else {
      topTxt.textContent =
        "تنبيه سلامة: الفحص والسيارة واقفة تماماً في وضع P مع رفع فرامل اليد. التطبيق للقراءة فقط.";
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

  async function startSession(linkInstance, autoRunScan = true) {
    if (appState.busy) return;
    appState.busy = true;
    await acquireWakeLock();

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
      await releaseWakeLock();
    } finally {
      appState.busy = false;
      setProgress("");
    }
  }

  async function executeScan(isFullRead) {
    if (appState.busy) return;
    if (!appState.connected || !appState.elm) {
      alert("اتصل بقطعة KONNWEI أولاً (أو شغّل المحاكي).");
      return;
    }

    appState.busy = true;
    await acquireWakeLock();
    try {
      const rec = currentCarRecord();
      const scan = await Engine.performFullScan(appState.elm, {
        includeMode06: true,
        includeFreezeFrame: true,
        driverFlags: rec.driverFlags,
        savedWarnings: rec.savedWarnings,
        onStep: (stepMsg) => setProgress(stepMsg)
      });

      appState.activeCarKey = scan.car.carKey;
      appState.store.activeCarKey = scan.car.carKey;
      recordSeriousWarningsFromScan(scan);

      // إعادة حساب الحكم مع أي تحذيرات محفوظة للسيارة
      const updatedRec = currentCarRecord();
      scan.analysis = Engine.analyzeFindings(
        scan.codesResult.entries,
        scan.live,
        scan.unread,
        updatedRec.driverFlags,
        updatedRec.savedWarnings,
        scan.readiness
      );
      scan.verdict = Engine.buildHomeVerdict(true, scan.analysis, updatedRec.savedWarnings);
      scan.mechanicReport = Engine.buildMechanicReportText(scan);

      appState.lastScan = scan;

      // حفظ النتيجة فوراً على الهاتف قبل أي مشاركة (القاعدة 6 من الدليل)
      saveScanToLocalHistory(scan, isFullRead);

      renderDriverFlags();
      renderPersistentWarningsAndHomeVerdict();
      renderScanResults(scan);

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
    stopSensorsLive();
    if (appState.link) {
      appState.link.close();
    }
    appState.connected = false;
    appState.link = null;
    appState.elm = null;
    await releaseWakeLock();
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
      btnLive.textContent = active
        ? "إيقاف التحديث الحي"
        : "تشغيل التحديث الحي (أثناء الوقوف)";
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
    if (appState.busy || appState.liveSensorsActive) return;
    if (!appState.connected || !appState.elm) {
      alert("اتصل بقطعة KONNWEI أولاً (أو شغّل المحاكي).");
      return;
    }
    appState.busy = true;
    setSensorsLiveUi(false, "جاري القراءة...", "warn");
    el("sensors-toast").textContent = "";
    try {
      const round = await Sensors.readSensorsRound(appState.elm);
      if (round.movingStopped) {
        setSensorsLiveUi(false, "متوقف (السيارة تتحرك)", "danger");
        el("sensors-engine-text").textContent = `تم إيقاف قراءة الحساسات لأن السيارة تتحرك (${round.speedKmh} كم/س). الفحص الحي متاح أثناء الوقوف في P فقط.`;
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
    if (appState.busy) return;
    if (!appState.connected || !appState.elm) {
      alert("اتصل بقطعة KONNWEI أولاً (أو شغّل المحاكي).");
      return;
    }

    appState.liveSensorsActive = true;
    appState.liveSensorsStartedAt = Date.now();
    el("sensors-toast").textContent = "";
    await acquireWakeLock();
    setSensorsLiveUi(true, "تحديث حي نشط", "ok");

    while (appState.liveSensorsActive && appState.connected && appState.elm) {
      // إيقاف تلقائي بعد 15 دقيقة لحماية بطارية 12V
      if (Date.now() - appState.liveSensorsStartedAt > 15 * 60 * 1000) {
        stopSensorsLive("توقف التحديث الحي تلقائياً بعد 15 دقيقة لحماية بطارية 12V.");
        break;
      }
      try {
        const round = await Sensors.readSensorsRound(appState.elm);
        if (!appState.liveSensorsActive) break;
        if (round.movingStopped) {
          stopSensorsLive(
            `توقف التحديث الحي تلقائياً لأن السيارة تحركت (${round.speedKmh} كم/س).`
          );
          setSensorsLiveUi(false, "توقف بسبب الحركة", "danger");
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

  function downloadTextFile(text, filename, mime = "text/plain;charset=utf-8") {
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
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
      const link = new Engine.WebBleLink(appendBleLog, () => {
        stopSensorsLive("انقطع اتصال البلوتوث مع القطعة.");
        appState.connected = false;
        renderConnectionState();
      });
      const origConnect = link.connect.bind(link);
      link.connect = () => origConnect("konnwei");
      startSession(link, true);
    });

    el("btn-connect-all").addEventListener("click", () => {
      const link = new Engine.WebBleLink(appendBleLog, () => {
        stopSensorsLive("انقطع اتصال البلوتوث مع القطعة.");
        appState.connected = false;
        renderConnectionState();
      });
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
      const ok = confirm(
        "هل تم إصلاح عطل الهايبرد فعلياً في كراج مختص؟\nتنبيه: مسح الأكواد وحده دون إصلاح لا يزيل الخطر. اضغط موافق فقط إن أُصلحت السيارة فعلاً."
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

    // النسخ الاحتياطي واستعادته
    el("btn-export-backup").addEventListener("click", () => {
      const json = JSON.stringify(appState.store, null, 2);
      downloadTextFile(
        json,
        `karaji-escape-backup-${new Date().toISOString().slice(0, 10)}.json`,
        "application/json"
      );
      el("backup-toast").textContent = "تم تنزيل النسخة الاحتياطية.";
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
          renderPersistentWarningsAndHomeVerdict();
          renderSavedScansList();
          el("backup-toast").textContent = "تمت استعادة ودمج النسخة الاحتياطية بنجاح.";
        } catch (e) {
          alert("تعذرت قراءة ملف النسخة الاحتياطية: " + (e.message || e));
        }
      };
      reader.readAsText(file);
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    appState.activeCarKey = appState.store.activeCarKey || "car_default";
    ensureCarRecord(appState.activeCarKey);
    checkBrowserSupport();
    renderSensorsSkeleton();
    bindEvents();
    renderConnectionState();
    renderDriverFlags();
    renderPersistentWarningsAndHomeVerdict();
    renderSavedScansList();
  });
})();
