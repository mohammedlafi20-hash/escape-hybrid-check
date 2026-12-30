"use strict";

/**
 * محرك سجل المصاريف واستهلاك الوقود وتذكير الزيت — كراجي فورد إسكيب الهجينة (v0.4.0)
 *
 * يلتزم بقواعد مراجعة CTO لسجل المصاريف (car_costs_cto.md + ford_karaji_0.3_report.md):
 * 1. المبالغ بالدينار الأردني بدقة الفلس (أجزاء الألف كأعداد صحيحة، بلا أخطاء الفاصلة العائمة)، تُدخل كما كُتبت وترفض الفاصلة الملتبسة (1,250).
 * 2. قبول الأرقام العربية المشرقية (٠-٩) والفارسية (۰-۹) والفاصلة العشرية العربية (٫).
 * 3. السجل مستقل عن اتصال القطعة وعن رقم الشاصي حتى لا يختفي عند عدم الاتصال أو تغيّر السيارة.
 * 4. حساب كم/لتر بين التفليلات الكاملة فقط مع أطول سلسلة عداد غير متناقصة (LIS)، والمتوسط = مجموع الكيلومترات / مجموع اللترات (ويستثني ما خرج عن 5..40 كم/لتر).
 * 5. حذف تعبئة الوقود حذف ناعم (Soft Delete) يسأل: «هل تمت هذه التعبئة فعلاً؟» لوسم التعبئة التالية بـ missed عند الحاجة ومنع تضخيم كم/لتر بالخطأ.
 * 6. تذكير الزيت (افتراضياً 8,000 كم أو 6 أشهر أيهما أقرب) لا يفترض «مستحق» من الصفر قبل إدخال آخر غيار زيت، ويُعرض باللون الأزرق المعلوماتي فقط.
 * 7. تنسيق النسخ الاحتياطي النصي القياسي #HDCOSTS|1 مع تهريب المحارف والتحقق من سطر END|<count> والدمج الآمن بـ (id, rev, changed, deleted).
 */

(function (root) {
  const KM_PER_MILE = 1.609344;
  const SCHEMA_VERSION = 1;

  const COST_TYPES = [
    { key: "FUEL", label: "تعبئة وقود", group: "fuel" },
    { key: "OIL", label: "غيار زيت المحرك", group: "service" },
    { key: "SERVICE", label: "صيانة دورية (فلاتر/إطارات/12V/سوائل)", group: "service" },
    { key: "REPAIR", label: "إصلاح عطل", group: "repair" },
    { key: "WASH", label: "غسيل وعناية", group: "other" },
    { key: "PAPERS", label: "ترخيص وتأمين وأوراق", group: "other" },
    { key: "OTHER", label: "مصروف آخر", group: "other" }
  ];

  const TYPE_MAP = Object.fromEntries(COST_TYPES.map((t) => [t.key, t]));

  const COST_GROUPS = [
    { key: "fuel", label: "الوقود", cssClass: "cost-grp-fuel" },
    { key: "service", label: "الزيت والصيانة", cssClass: "cost-grp-service" },
    { key: "repair", label: "الإصلاحات", cssClass: "cost-grp-repair" },
    { key: "other", label: "غسيل وترخيص وأخرى", cssClass: "cost-grp-other" }
  ];

  // ---- تطبيع الأرقام العربية وتحويل الوحدات الدقيقة ----

  function normalizeDigits(str) {
    if (str === null || str === undefined) return "";
    return String(str)
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
      .replace(/\u066B/g, ".") // الفاصلة العشرية العربية ٫
      .trim();
  }

  /**
   * يحوّل نصاً عشرياً (حتى 3 خانات عشرية) إلى عدد صحيح بأجزاء الألف (فلس أو ملليلتر).
   * يرفض الفاصلة العادية (,) أو العربية (، / ٬) منعاً لالتباس 1,250 في الدينار الأردني.
   */
  function parseThousandths(rawInput, opts = {}) {
    const allowZero = opts.allowZero !== false;
    const fieldName = opts.fieldName || "القيمة";
    const s = normalizeDigits(rawInput);

    if (!s) {
      return { ok: false, error: `أدخل ${fieldName}.` };
    }
    if (/[,،\u066C]/.test(s)) {
      return {
        ok: false,
        error: `لا تستخدم الفاصلة في ${fieldName} منعاً للالتباس؛ استعمل النقطة العشرية مثل 1.250`
      };
    }
    if (s.startsWith("-")) {
      return { ok: false, error: `${fieldName} لا يقبل قيمة سالبة.` };
    }
    const m = /^(\d+)(?:\.(\d{1,3}))?$/.exec(s);
    if (!m) {
      if (/^\d+\.\d{4,}$/.test(s)) {
        return { ok: false, error: `${fieldName} يقبل حتى 3 خانات عشرية فقط (فلس / مل).` };
      }
      return { ok: false, error: `صيغة ${fieldName} غير صحيحة.` };
    }
    const whole = parseInt(m[1], 10);
    const fracStr = (m[2] || "").padEnd(3, "0");
    const frac = parseInt(fracStr, 10);
    if (!Number.isSafeInteger(whole) || whole > 1000000) {
      return { ok: false, error: `${fieldName} خارج النطاق المعقول.` };
    }
    const value = whole * 1000 + frac;
    if (!allowZero && value === 0) {
      return { ok: false, error: `${fieldName} يجب أن يكون أكبر من صفر.` };
    }
    return { ok: true, value };
  }

  function parseOdometer(rawInput) {
    const s = normalizeDigits(rawInput).replace(/\s+/g, "");
    if (!s) return { ok: true, value: null };
    if (/[,،\u066C.]/.test(s)) {
      return { ok: false, error: "أدخل قراءة العداد كرقم صحيح بدون فواصل أو كسور." };
    }
    if (!/^\d+$/.test(s)) {
      return { ok: false, error: "قراءة العداد يجب أن تحتوي أرقاماً صحيحة فقط." };
    }
    const val = parseInt(s, 10);
    if (val <= 0 || val > 2000000) {
      return { ok: false, error: "قراءة العداد خارج النطاق المعقول (1 إلى 2,000,000)." };
    }
    return { ok: true, value: val };
  }

  function formatJod(fils, withUnit = true) {
    if (typeof fils !== "number" || !Number.isFinite(fils)) return "—";
    const sign = fils < 0 ? "-" : "";
    const abs = Math.abs(Math.round(fils));
    const dinars = Math.floor(abs / 1000);
    const rem = String(abs % 1000).padStart(3, "0");
    return `${sign}${dinars}.${rem}${withUnit ? " د.أ" : ""}`;
  }

  function describeJodWords(fils) {
    if (typeof fils !== "number" || !Number.isFinite(fils) || fils < 0) return "";
    const dinars = Math.floor(fils / 1000);
    const rem = fils % 1000;
    if (dinars === 0 && rem === 0) return "0 دينار (مجاني)";
    if (dinars > 0 && rem > 0) return `${dinars} دينار و ${rem} فلس`;
    if (dinars > 0) return `${dinars} دينار صافٍ`;
    return `${rem} فلس`;
  }

  function formatThousandthsPlain(val, trimTrailing = false) {
    if (typeof val !== "number" || !Number.isFinite(val)) return "";
    const whole = Math.floor(Math.abs(Math.round(val)) / 1000);
    const frac = String(Math.abs(Math.round(val)) % 1000).padStart(3, "0");
    const out = `${val < 0 ? "-" : ""}${whole}.${frac}`;
    return trimTrailing ? out.replace(/\.?0+$/, "") : out;
  }

  function formatLitres(ml, withUnit = true) {
    if (typeof ml !== "number" || !Number.isFinite(ml) || ml <= 0) return "—";
    const l = (ml / 1000).toFixed(2);
    return withUnit ? `${l} لتر` : l;
  }

  function odoToKm(odo, unit) {
    if (typeof odo !== "number" || !Number.isFinite(odo) || odo <= 0) return null;
    return unit === "mi" ? odo * KM_PER_MILE : odo;
  }

  function kmToUnit(km, unit) {
    if (typeof km !== "number" || !Number.isFinite(km)) return null;
    return unit === "mi" ? km / KM_PER_MILE : km;
  }

  function formatLocalWhen(dateObj = new Date()) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, "0");
    const d = String(dateObj.getDate()).padStart(2, "0");
    const hh = String(dateObj.getHours()).padStart(2, "0");
    const mm = String(dateObj.getMinutes()).padStart(2, "0");
    return `${y}-${m}-${d} ${hh}:${mm}`;
  }

  function parseWhenToDays(whenStr) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{2}):(\d{2}))?/.exec(String(whenStr || "").trim());
    if (!m) return null;
    const y = parseInt(m[1], 10);
    const mo = parseInt(m[2], 10) - 1;
    const d = parseInt(m[3], 10);
    const utcMs = Date.UTC(y, mo, d);
    return utcMs / 86400000;
  }

  function addMonthsToWhenDate(whenStr, months) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(whenStr || "").trim());
    if (!m) return null;
    const y = parseInt(m[1], 10);
    const mo = parseInt(m[2], 10) - 1;
    const d = parseInt(m[3], 10);
    const targetMonthIndex = mo + months;
    const ty = y + Math.floor(targetMonthIndex / 12);
    const tmo = ((targetMonthIndex % 12) + 12) % 12;
    const maxDay = new Date(Date.UTC(ty, tmo + 1, 0)).getUTCDate();
    const td = Math.min(d, maxDay);
    return `${ty}-${String(tmo + 1).padStart(2, "0")}-${String(td).padStart(2, "0")}`;
  }

  function generateEntryId(nowMs = Date.now()) {
    const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
    let suffix = "";
    for (let i = 0; i < 4; i++) {
      suffix += chars[Math.floor(Math.random() * chars.length)];
    }
    return `${nowMs}_${suffix}`;
  }

  // ---- البنية الافتراضية للسجل ----

  function createDefaultLedger() {
    return {
      schema: SCHEMA_VERSION,
      car: {
        num: 1,
        name: "فورد إسكيب 2007 هجينة",
        currency: "JOD",
        odoUnit: "mi", // الافتراضي بالميل مع إمكانية تغييره في الإعدادات
        linkedFolder: "escape_2007",
        oilUnknownAck: false,
        oilBaselineDate: "",
        oilBaselineOdo: null,
        oilBaselineUnit: "mi"
      },
      oilReminder: {
        id: "rem_oil",
        rev: 1,
        what: "OIL",
        everyKm: 8000,
        everyMonths: 6,
        fromEntry: "",
        on: 1,
        changed: 0,
        deleted: 0
      },
      entries: [],
      damagedLines: []
    };
  }

  function ensureLedgerShape(raw) {
    const def = createDefaultLedger();
    if (!raw || typeof raw !== "object") return def;
    return {
      schema: typeof raw.schema === "number" ? raw.schema : SCHEMA_VERSION,
      car: Object.assign({}, def.car, raw.car || {}),
      oilReminder: Object.assign({}, def.oilReminder, raw.oilReminder || {}),
      entries: Array.isArray(raw.entries) ? raw.entries : [],
      damagedLines: Array.isArray(raw.damagedLines) ? raw.damagedLines : []
    };
  }

  // ---- حساب اللترات أو سعر اللتر عند الإضافة والتعديل ----

  function computeFuelLitresAndPrice(amountFils, typedMode, litresMl, priceFils) {
    if (typedMode === "L" && typeof litresMl === "number" && litresMl > 0) {
      const computedPrice = amountFils > 0 ? Math.round((amountFils * 1000) / litresMl) : null;
      return { litres: litresMl, price: computedPrice, typed: "L" };
    }
    if (typedMode === "P" && typeof priceFils === "number" && priceFils > 0) {
      const computedLitres = amountFils > 0 ? Math.round((amountFils * 1000) / priceFils) : null;
      return { litres: computedLitres, price: priceFils, typed: "P" };
    }
    return {
      litres: typeof litresMl === "number" && litresMl > 0 ? litresMl : null,
      price: typeof priceFils === "number" && priceFils > 0 ? priceFils : null,
      typed: ""
    };
  }

  // ---- الترتيب الزمني وسلسلة العداد الصحيحة (LIS) ----

  function splitWhen(whenStr) {
    const s = String(whenStr || "").trim();
    const parts = s.split(/\s+/);
    return {
      date: parts[0] || "0000-00-00",
      time: parts[1] || "00:00"
    };
  }

  function sortActiveEntriesChronologically(entries) {
    const active = entries.filter((e) => !e.deleted || e.deleted === 0);
    return active.slice().sort((a, b) => {
      const wa = splitWhen(a.when);
      const wb = splitWhen(b.when);
      if (wa.date !== wb.date) return wa.date.localeCompare(wb.date);
      const oka = odoToKm(a.odo, a.odoUnit);
      const okb = odoToKm(b.odo, b.odoUnit);
      if (oka !== null && okb !== null && oka !== okb) {
        return oka - okb;
      }
      if (wa.time !== wb.time) return wa.time.localeCompare(wb.time);
      if ((a.created || 0) !== (b.created || 0)) return (a.created || 0) - (b.created || 0);
      return String(a.id).localeCompare(String(b.id));
    });
  }

  /**
   * يستخرج أطول سلسلة غير متناقصة لقراءات العداد (Longest Non-Decreasing Subsequence).
   * أي قراءة شاذة (مثلاً رقم زائد بالخطأ 1271860 بدل 127186) تُستبعد وحدها دون إفساد ما بعدها.
   */
  function findFittingOdometerIds(sortedActive) {
    const withOdo = [];
    for (const e of sortedActive) {
      const km = odoToKm(e.odo, e.odoUnit);
      if (km !== null) {
        withOdo.push({ id: e.id, km });
      }
    }
    const n = withOdo.length;
    if (n === 0) return new Set();

    const dp = new Array(n).fill(1);
    const prev = new Array(n).fill(-1);

    for (let i = 0; i < n; i++) {
      for (let j = 0; j < i; j++) {
        if (withOdo[j].km <= withOdo[i].km + 1e-6) {
          // عند التساوي نفضّل الأحدث لتماسك السلسلة
          if (dp[j] + 1 >= dp[i]) {
            dp[i] = dp[j] + 1;
            prev[i] = j;
          }
        }
      }
    }

    let bestLen = 0;
    let bestIdx = -1;
    for (let i = 0; i < n; i++) {
      if (dp[i] >= bestLen) {
        bestLen = dp[i];
        bestIdx = i;
      }
    }

    const fitting = new Set();
    let cur = bestIdx;
    while (cur !== -1) {
      fitting.add(withOdo[cur].id);
      cur = prev[cur];
    }
    return fitting;
  }

  /**
   * يفحص قراءة العداد قبل الحفظ لتنبيه المالك إن كانت أقل من قراءة سابقة أو أعلى من قراءة لاحقة
   * أو تزيد بمعدل يتجاوز 1,500 كم/يوم. المالك يستطيع الحفظ رغم التنبيه إن أراد.
   */
  function checkOdometerSanity(ledger, candidate) {
    if (candidate.odo === null || candidate.odo === undefined) return { warn: false, reasons: [] };
    const candKm = odoToKm(candidate.odo, candidate.odoUnit);
    if (candKm === null) return { warn: false, reasons: [] };

    const tempEntry = {
      id: candidate.id || "__candidate__",
      when: candidate.when,
      odo: candidate.odo,
      odoUnit: candidate.odoUnit,
      created: candidate.created || Date.now(),
      deleted: 0
    };
    const others = (ledger.entries || []).filter(
      (e) => (!e.deleted || e.deleted === 0) && e.id !== tempEntry.id && odoToKm(e.odo, e.odoUnit) !== null
    );
    if (others.length === 0) return { warn: false, reasons: [] };

    const allSorted = sortActiveEntriesChronologically([...others, tempEntry]);
    const idx = allSorted.findIndex((e) => e.id === tempEntry.id);
    const reasons = [];

    if (idx > 0) {
      const prev = allSorted[idx - 1];
      const prevKm = odoToKm(prev.odo, prev.odoUnit);
      if (candKm + 1e-6 < prevKm) {
        reasons.push(
          `القراءة أقل من سجل سابق بتاريخ ${splitWhen(prev.when).date} (${prev.odo} ${prev.odoUnit === "mi" ? "ميل" : "كم"}).`
        );
      } else {
        const d1 = parseWhenToDays(prev.when);
        const d2 = parseWhenToDays(tempEntry.when);
        if (d1 !== null && d2 !== null) {
          const days = Math.max(1, d2 - d1);
          if ((candKm - prevKm) / days > 1500) {
            reasons.push("الفرق عن القراءة السابقة يتجاوز 1,500 كم في اليوم الواحد (تحقق من عدم زيادة رقم بالخطأ).");
          }
        }
      }
    }

    if (idx < allSorted.length - 1) {
      const next = allSorted[idx + 1];
      const nextKm = odoToKm(next.odo, next.odoUnit);
      if (candKm - 1e-6 > nextKm) {
        reasons.push(
          `القراءة أعلى من سجل لاحق بتاريخ ${splitWhen(next.when).date} (${next.odo} ${next.odoUnit === "mi" ? "ميل" : "كم"}).`
        );
      }
    }

    return { warn: reasons.length > 0, reasons };
  }

  // ---- إضافة وتعديل وحذف السجلات (مع فخ حذف الوقود والتراجع) ----

  function saveEntry(ledger, input) {
    const now = typeof input.nowMs === "number" ? input.nowMs : Date.now();
    const type = TYPE_MAP[input.type] ? input.type : "OTHER";
    const when = String(input.when || formatLocalWhen(new Date(now))).trim();
    if (!/^\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?$/.test(when)) {
      throw new Error("صيغة التاريخ والوقت غير صالحة (المطلوب YYYY-MM-DD HH:mm).");
    }
    const normalizedWhen = when.length === 10 ? `${when} 12:00` : when;

    if (typeof input.amount !== "number" || input.amount < 0 || !Number.isInteger(input.amount)) {
      throw new Error("المبلغ يجب أن يكون عدداً صحيحاً بالفلس أكبر من أو يساوي صفراً.");
    }

    let litres = null;
    let price = null;
    let typed = "";
    let full = 0;
    let missed = 0;

    if (type === "FUEL") {
      if (input.full !== 0 && input.full !== 1) {
        throw new Error("اختر حالة الخزان: «تفليلة كاملة» أو «تعبئة جزئية».");
      }
      full = input.full;
      missed = input.missed ? 1 : 0;
      const calc = computeFuelLitresAndPrice(
        input.amount,
        input.typed || "",
        input.litres,
        input.price
      );
      litres = calc.litres;
      price = calc.price;
      typed = calc.typed;
    }

    const odo = typeof input.odo === "number" && input.odo > 0 ? Math.round(input.odo) : null;
    const odoUnit = input.odoUnit === "km" ? "km" : input.odoUnit === "mi" ? "mi" : ledger.car.odoUnit || "mi";

    const existingIdx = input.id ? ledger.entries.findIndex((e) => e.id === input.id) : -1;
    if (existingIdx >= 0) {
      const old = ledger.entries[existingIdx];
      // عند التعديل، إذا لم يُمرَّر وضع إدخال جديد للوقود نعيد حساب الحقل غير المدخل من المبلغ الجديد
      let finalLitres = litres;
      let finalPrice = price;
      let finalTyped = typed;
      if (type === "FUEL" && !input.typed && old.typed) {
        const recalc = computeFuelLitresAndPrice(
          input.amount,
          old.typed,
          old.typed === "L" ? (litres || old.litres) : null,
          old.typed === "P" ? (price || old.price) : null
        );
        finalLitres = recalc.litres;
        finalPrice = recalc.price;
        finalTyped = recalc.typed;
      }

      const updated = Object.assign({}, old, {
        rev: (old.rev || 1) + 1,
        type,
        when: normalizedWhen,
        amount: input.amount,
        cur: input.cur || old.cur || ledger.car.currency || "JOD",
        odo,
        odoUnit,
        litres: type === "FUEL" ? finalLitres : null,
        price: type === "FUEL" ? finalPrice : null,
        typed: type === "FUEL" ? finalTyped : "",
        full: type === "FUEL" ? full : 0,
        missed: type === "FUEL" ? missed : 0,
        what: String(input.what || "").trim(),
        codes: String(input.codes || "").trim(),
        changed: now
      });
      ledger.entries[existingIdx] = updated;
      return updated;
    }

    const createdEntry = {
      id: input.forceId || generateEntryId(now),
      rev: 1,
      type,
      when: normalizedWhen,
      amount: input.amount,
      cur: input.cur || ledger.car.currency || "JOD",
      odo,
      odoUnit,
      litres: type === "FUEL" ? litres : null,
      price: type === "FUEL" ? price : null,
      typed: type === "FUEL" ? typed : "",
      full: type === "FUEL" ? full : 0,
      missed: type === "FUEL" ? missed : 0,
      what: String(input.what || "").trim(),
      codes: String(input.codes || "").trim(),
      src: input.src || "app",
      created: now,
      changed: now,
      deleted: 0,
      note: String(input.note || "").trim()
    };
    if (input.note !== undefined) {
      createdEntry.note = String(input.note || "").trim();
    }
    ledger.entries.push(createdEntry);
    return createdEntry;
  }

  function updateEntryNote(ledger, entryId, noteText, nowMs = Date.now()) {
    const entry = ledger.entries.find((e) => e.id === entryId);
    if (!entry) return null;
    entry.note = String(noteText || "").trim();
    entry.rev = (entry.rev || 1) + 1;
    entry.changed = nowMs;
    return entry;
  }

  /**
   * حذف ناعم مع معالجة فخ حذف تعبئة الوقود:
   * didFillHappen = true -> التعبئة تمت في الواقع لكن السطر حُذف؛ نوسم التعبئة النشطة التالية بـ missed = 1
   * حتى لا يُحسب بنزين أقل لمسافة أطول ويعطي كم/لتر مضللاً.
   * يعيد كائن undoToken يسمح بالتراجع الكامل.
   */
  function softDeleteEntry(ledger, entryId, opts = {}) {
    const now = typeof opts.nowMs === "number" ? opts.nowMs : Date.now();
    const didFillHappen = Boolean(opts.didFillHappen);
    const target = ledger.entries.find((e) => e.id === entryId && (!e.deleted || e.deleted === 0));
    if (!target) return null;

    let markedNextFuelId = null;
    let prevNextMissed = 0;

    if (target.type === "FUEL" && didFillHappen) {
      const sortedFuel = sortActiveEntriesChronologically(ledger.entries).filter((e) => e.type === "FUEL");
      const idx = sortedFuel.findIndex((e) => e.id === target.id);
      if (idx >= 0 && idx + 1 < sortedFuel.length) {
        const nextFuel = ledger.entries.find((e) => e.id === sortedFuel[idx + 1].id);
        if (nextFuel) {
          markedNextFuelId = nextFuel.id;
          prevNextMissed = nextFuel.missed ? 1 : 0;
          if (!nextFuel.missed) {
            nextFuel.missed = 1;
            nextFuel.rev = (nextFuel.rev || 1) + 1;
            nextFuel.changed = now;
          }
        }
      }
    }

    target.deleted = now;
    target.rev = (target.rev || 1) + 1;
    target.changed = now;

    return {
      entryId: target.id,
      markedNextFuelId,
      prevNextMissed
    };
  }

  function undoSoftDelete(ledger, undoToken, nowMs = Date.now()) {
    if (!undoToken || !undoToken.entryId) return false;
    const target = ledger.entries.find((e) => e.id === undoToken.entryId);
    if (!target) return false;

    target.deleted = 0;
    target.rev = (target.rev || 1) + 1;
    target.changed = nowMs;

    if (undoToken.markedNextFuelId) {
      const nextFuel = ledger.entries.find((e) => e.id === undoToken.markedNextFuelId);
      if (nextFuel) {
        nextFuel.missed = undoToken.prevNextMissed ? 1 : 0;
        nextFuel.rev = (nextFuel.rev || 1) + 1;
        nextFuel.changed = nowMs;
      }
    }
    return true;
  }

  // ---- الحسابات الشاملة: كم/لتر، التكلفة لكل كم، الشهور، وتذكير الزيت ----

  function computeFuelConsumption(sortedActive, fittingOdoIds) {
    const fuelResultsById = {};
    const stretches = []; // الفترات بين تفليلتين كاملتين

    let anchor = null; // آخر تفليلة كاملة بعداد منسجم
    let accLitresMl = 0;
    let brokenReason = "";
    let usedPriceDerivedLitres = false;
    let fullTankCount = 0;

    for (const e of sortedActive) {
      if (e.type !== "FUEL") continue;
      if (e.full === 1) fullTankCount++;

      const odoFits = fittingOdoIds.has(e.id);
      const odoKm = odoFits ? odoToKm(e.odo, e.odoUnit) : null;

      if (!anchor) {
        if (e.full === 1 && odoFits) {
          anchor = e;
          accLitresMl = 0;
          brokenReason = "";
          usedPriceDerivedLitres = false;
          fuelResultsById[e.id] = {
            kind: "start",
            label: "بداية قياس (أول تفليلة كاملة بعداد منسجم)"
          };
        } else if (e.full === 1 && e.odo !== null && !odoFits) {
          fuelResultsById[e.id] = {
            kind: "odo_mismatch",
            label: "قراءة العداد لا تنسجم مع التسلسل — لم تُستخدم للمسافة"
          };
        } else {
          fuelResultsById[e.id] = {
            kind: "before_start",
            label: "قبل أول تفليلة كاملة بعداد"
          };
        }
        continue;
      }

      // نحن بعد تفليلة بداية (anchor)
      if (e.missed === 1) {
        brokenReason = "نقص تعبئة سابقة غير مسجلة";
      }
      if (!e.litres || e.litres <= 0) {
        brokenReason = brokenReason || "اللترات غير معروفة";
      } else {
        accLitresMl += e.litres;
        if (e.typed === "P") usedPriceDerivedLitres = true;
      }

      if (e.full !== 1) {
        fuelResultsById[e.id] = {
          kind: "partial",
          label: brokenReason
            ? `تعبئة جزئية (${brokenReason})`
            : "تعبئة جزئية — تُجمع لتراتها مع التفليلة الكاملة القادمة"
        };
        continue;
      }

      // وصلنا لتفليلة كاملة (e.full === 1)
      if (!odoFits) {
        // تفليلة كاملة بدون عداد منسجم: لتراتها تبقى ضمن الفترة وتستمر الفترة للتفليلة الكاملة التالية!
        fuelResultsById[e.id] = {
          kind: e.odo !== null ? "odo_mismatch" : "full_no_odo",
          label:
            e.odo !== null
              ? "تفليلة كاملة لكن العداد غير منسجم — ضُمّت لتراتها للفترة التالية"
              : "تفليلة كاملة بدون عداد — ضُمّت لتراتها للفترة التالية"
        };
        continue;
      }

      // تفليلة كاملة مع عداد منسجم -> نهاية الفترة وبداية الفترة التالية
      if (brokenReason) {
        fuelResultsById[e.id] = {
          kind: "reset",
          label: `لا رقم لهذه الفترة (${brokenReason}) — بداية قياس جديدة`
        };
      } else {
        const startKm = odoToKm(anchor.odo, anchor.odoUnit);
        const distKm = odoKm - startKm;
        const litresL = accLitresMl / 1000;
        if (distKm <= 0 || litresL <= 0) {
          fuelResultsById[e.id] = {
            kind: "invalid",
            label: "المسافة صفر — راجع قراءة العداد (بداية جديدة)"
          };
        } else {
          const kmPerL = distKm / litresL;
          const outOfRange = kmPerL < 5 || kmPerL > 40;
          const stretch = {
            fromId: anchor.id,
            toId: e.id,
            fromWhen: anchor.when,
            toWhen: e.when,
            distKm,
            litresL,
            kmPerL,
            lPer100Km: 100 / kmPerL,
            validForAverage: !outOfRange,
            litresFromPrice: usedPriceDerivedLitres
          };
          stretches.push(stretch);
          fuelResultsById[e.id] = outOfRange
            ? {
                kind: "outlier",
                kmPerL,
                distKm,
                litresL,
                label: `${kmPerL.toFixed(1)} كم/لتر — خارج النطاق المعقول (5–40)، راجع القيم (مستبعد من المتوسط)`
              }
            : {
                kind: "valid",
                kmPerL,
                lPer100Km: 100 / kmPerL,
                distKm,
                litresL,
                litresFromPrice: usedPriceDerivedLitres,
                label: `${kmPerL.toFixed(1)} كم/لتر (${(100 / kmPerL).toFixed(1)} لتر/100كم)${
                  usedPriceDerivedLitres ? " — اللترات محسوبة من السعر" : ""
                }`
              };
        }
      }

      // تصبح هذه التفليلة الكاملة نقطة البداية للفترة التالية
      anchor = e;
      accLitresMl = 0;
      brokenReason = "";
      usedPriceDerivedLitres = false;
    }

    const validStretches = stretches.filter((s) => s.validForAverage);
    const recentFive = validStretches.slice(-5);

    const totalValidKm = validStretches.reduce((s, x) => s + x.distKm, 0);
    const totalValidLitres = validStretches.reduce((s, x) => s + x.litresL, 0);
    const avgKmPerL = totalValidLitres > 0 ? totalValidKm / totalValidLitres : null;

    const recent5Km = recentFive.reduce((s, x) => s + x.distKm, 0);
    const recent5Litres = recentFive.reduce((s, x) => s + x.litresL, 0);
    const recent5KmPerL = recent5Litres > 0 ? recent5Km / recent5Litres : null;

    return {
      fullTankCount,
      stretches,
      validStretches,
      fuelResultsById,
      avgKmPerL,
      avgLPer100Km: avgKmPerL ? 100 / avgKmPerL : null,
      recent5KmPerL,
      hasSixFullTanks: validStretches.length >= 5 && fullTankCount >= 6
    };
  }

  function estimateDailyKmRate(fittingEntries, todayDays) {
    if (fittingEntries.length < 2) return null;
    // نفضّل قراءات آخر 90 يوماً بشرط وجود فارق 14 يوماً على الأقل
    const recent = fittingEntries.filter((e) => {
      const d = parseWhenToDays(e.when);
      return d !== null && todayDays - d <= 90 && todayDays - d >= -1;
    });
    if (recent.length >= 2) {
      const firstD = parseWhenToDays(recent[0].when);
      const lastD = parseWhenToDays(recent[recent.length - 1].when);
      const span = lastD - firstD;
      const diffKm =
        odoToKm(recent[recent.length - 1].odo, recent[recent.length - 1].odoUnit) -
        odoToKm(recent[0].odo, recent[0].odoUnit);
      if (span >= 14 && diffKm >= 0 && diffKm / span <= 1500) {
        return diffKm / span;
      }
    }
    // وإلا نستخدم كامل السجل إن كان الفارق يوماً أو أكثر
    const first = fittingEntries[0];
    const last = fittingEntries[fittingEntries.length - 1];
    const d1 = parseWhenToDays(first.when);
    const d2 = parseWhenToDays(last.when);
    if (d1 !== null && d2 !== null && d2 - d1 >= 1) {
      const diffKm = odoToKm(last.odo, last.odoUnit) - odoToKm(first.odo, first.odoUnit);
      if (diffKm >= 0 && diffKm / (d2 - d1) <= 1500) {
        return diffKm / (d2 - d1);
      }
    }
    return null;
  }

  function computeOilStatus(ledger, sortedActive, fittingOdoIds, todayStr) {
    const rem = ledger.oilReminder || {};
    const everyKm = rem.everyKm > 0 ? rem.everyKm : 8000;
    const everyMonths = rem.everyMonths > 0 ? rem.everyMonths : 6;
    const dashUnit = ledger.car.odoUnit === "km" ? "km" : "mi";
    const unitLabel = dashUnit === "mi" ? "ميل" : "كم";

    // البحث عن أحدث سجل غيار زيت نشط
    const oilEntries = sortedActive.filter((e) => e.type === "OIL");
    const lastOilEntry = oilEntries.length > 0 ? oilEntries[oilEntries.length - 1] : null;

    let baseDate = "";
    let baseOdoKm = null;

    if (lastOilEntry) {
      baseDate = splitWhen(lastOilEntry.when).date;
      if (fittingOdoIds.has(lastOilEntry.id)) {
        baseOdoKm = odoToKm(lastOilEntry.odo, lastOilEntry.odoUnit);
      } else if (lastOilEntry.odo) {
        baseOdoKm = odoToKm(lastOilEntry.odo, lastOilEntry.odoUnit);
      }
    } else if (ledger.car.oilBaselineDate) {
      baseDate = splitWhen(ledger.car.oilBaselineDate).date;
      if (ledger.car.oilBaselineOdo) {
        baseOdoKm = odoToKm(
          ledger.car.oilBaselineOdo,
          ledger.car.oilBaselineUnit || dashUnit
        );
      }
    }

    // قاعدة CTO الصارمة: قبل إدخال أي غيار زيت، لا نعرض «مستحق» ولا نحسب من الصفر أبداً
    if (!baseDate) {
      return {
        known: false,
        state: ledger.car.oilUnknownAck ? "unknown_ack" : "ask_baseline",
        due: false,
        soon: false,
        headline: ledger.car.oilUnknownAck
          ? "تذكير الزيت بانتظار تسجيل الغيار القادم"
          : "متى كان آخر غيار زيت؟",
        detail: ledger.car.oilUnknownAck
          ? "ابحث عن ملصق الزيت على إطار الباب أو الزجاج الأمامي، أو سجّل غيار الزيت القادم عند إجرائه ليبدأ التذكير تلقائياً."
          : "أدخل تاريخ وعداد آخر غيار زيت لتفعيل التذكير (لا يفترض التطبيق استحقاق الزيت من الصفر)."
      };
    }

    const nowDateStr = todayStr || formatLocalWhen().slice(0, 10);
    const todayDays = parseWhenToDays(nowDateStr);
    const dueDateStr = addMonthsToWhenDate(baseDate, everyMonths);
    const dueDays = parseWhenToDays(dueDateStr);
    const daysLeft = dueDays !== null && todayDays !== null ? Math.round(dueDays - todayDays) : null;

    const fittingEntries = sortedActive.filter((e) => fittingOdoIds.has(e.id));
    const latestOdoEntry = fittingEntries.length > 0 ? fittingEntries[fittingEntries.length - 1] : null;

    let kmLeft = null;
    let kmIsEstimate = false;
    let staleOdo = false;
    let dueOdoInDashUnit = null;

    if (baseOdoKm !== null) {
      const dueOdoKm = baseOdoKm + everyKm;
      dueOdoInDashUnit = Math.round(kmToUnit(dueOdoKm, dashUnit));

      if (latestOdoEntry) {
        const lastOdoDays = parseWhenToDays(latestOdoEntry.when);
        const daysSinceOdo =
          todayDays !== null && lastOdoDays !== null ? Math.max(0, todayDays - lastOdoDays) : 0;
        const latestKm = odoToKm(latestOdoEntry.odo, latestOdoEntry.odoUnit);

        if (daysSinceOdo > 45) {
          staleOdo = true;
        } else if (daysSinceOdo === 0) {
          kmLeft = Math.round(dueOdoKm - latestKm);
          kmIsEstimate = false;
        } else {
          const rate = estimateDailyKmRate(fittingEntries, todayDays);
          if (rate !== null) {
            const estCurrentKm = latestKm + rate * daysSinceOdo;
            kmLeft = Math.round(dueOdoKm - estCurrentKm);
            kmIsEstimate = true;
          } else {
            kmLeft = Math.round(dueOdoKm - latestKm);
            kmIsEstimate = true;
          }
        }
      }
    }

    const dateDue = daysLeft !== null && daysLeft <= 0;
    const kmDue = kmLeft !== null && kmLeft <= 0;
    const isDue = dateDue || kmDue;

    const dateSoon = !isDue && daysLeft !== null && daysLeft <= 14;
    const kmSoon = !isDue && kmLeft !== null && kmLeft <= 500;
    const isSoon = dateSoon || kmSoon;

    const parts = [];
    if (dueOdoInDashUnit !== null) {
      if (staleOdo) {
        parts.push(`الاستحقاق عند عداد ${dueOdoInDashUnit.toLocaleString("en-US")} ${unitLabel} (أدخل قراءة عداد حديثة؛ مرّ أكثر من 45 يوماً)`);
      } else if (kmLeft !== null) {
        const prefix = kmIsEstimate ? "نحو " : "";
        if (kmLeft <= 0) {
          parts.push(
            `تجاوزت مسافة الغيار بـ ${prefix}${Math.abs(kmLeft).toLocaleString("en-US")} كم (الاستحقاق عند ${dueOdoInDashUnit.toLocaleString("en-US")} ${unitLabel})`
          );
        } else {
          parts.push(
            `عند عداد ${dueOdoInDashUnit.toLocaleString("en-US")} ${unitLabel} (بقي ${prefix}${kmLeft.toLocaleString("en-US")} كم)`
          );
        }
      } else {
        parts.push(`عند عداد ${dueOdoInDashUnit.toLocaleString("en-US")} ${unitLabel}`);
      }
    }

    if (dueDateStr) {
      if (daysLeft !== null && daysLeft <= 0) {
        parts.push(`حلّ موعد ${dueDateStr} (منذ ${Math.abs(daysLeft)} يوم)`);
      } else if (daysLeft !== null) {
        parts.push(`أو بتاريخ ${dueDateStr} (بقي ${daysLeft} يوم)`);
      }
    }

    return {
      known: true,
      state: isDue ? "due" : isSoon ? "soon" : "ok",
      due: isDue,
      soon: isSoon,
      baseDate,
      dueDateStr,
      daysLeft,
      kmLeft,
      kmIsEstimate,
      staleOdo,
      dueOdoInDashUnit,
      dashUnit,
      everyKm,
      everyMonths,
      headline: isDue
        ? "حان موعد غيار زيت المحرك"
        : isSoon
          ? "اقترب موعد غيار زيت المحرك"
          : "موعد غيار الزيت القادم",
      detail: parts.join(" — ")
    };
  }

  function analyzeLedger(rawLedger, opts = {}) {
    const ledger = ensureLedgerShape(rawLedger);
    const todayStr = opts.todayStr || formatLocalWhen().slice(0, 10);
    const currentYm = todayStr.slice(0, 7);

    const sortedActive = sortActiveEntriesChronologically(ledger.entries);
    const fittingOdoIds = findFittingOdometerIds(sortedActive);
    const fuel = computeFuelConsumption(sortedActive, fittingOdoIds);
    const oil = computeOilStatus(ledger, sortedActive, fittingOdoIds, todayStr);

    // المجاميع حسب العملة والفئة والشهر
    let totalFilsJod = 0;
    let thisMonthFilsJod = 0;
    const byTypeFils = {};
    const byGroupFils = { fuel: 0, service: 0, repair: 0, other: 0 };
    for (const t of COST_TYPES) byTypeFils[t.key] = 0;

    // بناء آخر 12 شهراً للرسم البياني العمودي المكدس من خط الصفر
    const [cy, cm] = currentYm.split("-").map((n) => parseInt(n, 10));
    const months12 = [];
    const monthMap = {};
    for (let offset = 11; offset >= 0; offset--) {
      const totalMonths = cy * 12 + (cm - 1) - offset;
      const y = Math.floor(totalMonths / 12);
      const m = (totalMonths % 12) + 1;
      const ym = `${y}-${String(m).padStart(2, "0")}`;
      const bucket = {
        ym,
        shortLabel: `${m}/${String(y).slice(2)}`,
        totalFils: 0,
        groups: { fuel: 0, service: 0, repair: 0, other: 0 },
        count: 0
      };
      months12.push(bucket);
      monthMap[ym] = bucket;
    }

    for (const e of sortedActive) {
      if ((e.cur || "JOD") !== "JOD") continue;
      totalFilsJod += e.amount;
      const tInfo = TYPE_MAP[e.type] || TYPE_MAP.OTHER;
      byTypeFils[tInfo.key] = (byTypeFils[tInfo.key] || 0) + e.amount;
      byGroupFils[tInfo.group] = (byGroupFils[tInfo.group] || 0) + e.amount;

      const ym = splitWhen(e.when).date.slice(0, 7);
      if (ym === currentYm) thisMonthFilsJod += e.amount;
      if (monthMap[ym]) {
        monthMap[ym].totalFils += e.amount;
        monthMap[ym].groups[tInfo.group] += e.amount;
        monthMap[ym].count += 1;
      }
    }

    // التكلفة لكل كم (تتطلب مسافة لا تقل عن 500 كم بين أول وآخر عداد منسجم)
    const fittingEntries = sortedActive.filter((e) => fittingOdoIds.has(e.id));
    let spanKm = 0;
    let filsPerKm = null;
    if (fittingEntries.length >= 2) {
      const firstKm = odoToKm(fittingEntries[0].odo, fittingEntries[0].odoUnit);
      const lastKm = odoToKm(
        fittingEntries[fittingEntries.length - 1].odo,
        fittingEntries[fittingEntries.length - 1].odoUnit
      );
      spanKm = Math.max(0, lastKm - firstKm);
      if (spanKm >= 500) {
        filsPerKm = totalFilsJod / spanKm;
      }
    }

    return {
      ledger,
      sortedActive,
      fittingOdoIds,
      fuel,
      oil,
      totals: {
        activeCount: sortedActive.length,
        totalFilsJod,
        thisMonthFilsJod,
        currentYm,
        byTypeFils,
        byGroupFils,
        spanKm,
        filsPerKm
      },
      months12
    };
  }

  // ---- تنسيق الملف النصي القياسي #HDCOSTS|1 والدمج الآمن (car_costs_cto.md §1 & §3) ----

  function escapeField(val) {
    if (val === null || val === undefined) return "";
    return String(val)
      .replace(/\\/g, "\\\\")
      .replace(/\|/g, "\\p")
      .replace(/\n/g, "\\n")
      .replace(/\r/g, "\\r");
  }

  function unescapeField(raw) {
    if (!raw) return "";
    let out = "";
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (ch === "\\" && i + 1 < raw.length) {
        const next = raw[i + 1];
        if (next === "\\") out += "\\";
        else if (next === "p") out += "|";
        else if (next === "n") out += "\n";
        else if (next === "r") out += "\r";
        else out += next;
        i++;
      } else {
        out += ch;
      }
    }
    return out;
  }

  function serializeHdCostsText(rawLedger) {
    const ledger = ensureLedgerShape(rawLedger);
    const lines = [];
    lines.push(`#HDCOSTS|${SCHEMA_VERSION}`);
    const c = ledger.car;
    lines.push(
      [
        "C",
        c.num || 1,
        escapeField(c.name || "فورد إسكيب 2007 هجينة"),
        escapeField(c.currency || "JOD"),
        c.odoUnit === "km" ? "km" : "mi",
        escapeField(c.linkedFolder || "escape_2007"),
        escapeField(c.oilBaselineDate || ""),
        c.oilBaselineOdo !== null && c.oilBaselineOdo !== undefined ? c.oilBaselineOdo : "",
        c.oilBaselineUnit === "km" ? "km" : "mi",
        c.oilUnknownAck ? 1 : 0
      ].join("|")
    );

    let eCount = 0;
    for (const e of ledger.entries) {
      eCount++;
      lines.push(
        [
          "E",
          escapeField(e.id),
          e.rev || 1,
          escapeField(e.type || "OTHER"),
          escapeField(e.when || ""),
          typeof e.amount === "number" ? e.amount : 0,
          escapeField(e.cur || "JOD"),
          e.odo !== null && e.odo !== undefined ? e.odo : "",
          e.odoUnit === "km" ? "km" : "mi",
          e.litres !== null && e.litres !== undefined ? e.litres : "",
          e.price !== null && e.price !== undefined ? e.price : "",
          escapeField(e.typed || ""),
          e.full ? 1 : 0,
          e.missed ? 1 : 0,
          escapeField(e.what || ""),
          escapeField(e.codes || ""),
          escapeField(e.src || "app"),
          e.created || 0,
          e.changed || 0,
          e.deleted || 0,
          escapeField(e.note || "")
        ].join("|")
      );
    }

    const r = ledger.oilReminder;
    if (r) {
      lines.push(
        [
          "R",
          escapeField(r.id || "rem_oil"),
          r.rev || 1,
          escapeField(r.what || "OIL"),
          r.everyKm || 8000,
          r.everyMonths || 6,
          escapeField(r.fromEntry || ""),
          r.on ? 1 : 0,
          r.changed || 0,
          r.deleted || 0
        ].join("|")
      );
    }

    // الحفاظ على أي سطور تالفة سابقة كما هي دون إتلافها
    for (const dmg of ledger.damagedLines || []) {
      lines.push(dmg);
    }

    lines.push(`END|${eCount}`);
    return lines.join("\n") + "\n";
  }

  function parseHdCostsText(text) {
    const rawLines = String(text || "")
      .replace(/^\uFEFF/, "")
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0);

    if (rawLines.length === 0 || !rawLines[0].startsWith("#HDCOSTS|")) {
      throw new Error("الملف ليس ملف مصاريف كراجي صالحاً (#HDCOSTS).");
    }

    const headerParts = rawLines[0].split("|");
    const schema = parseInt(headerParts[1], 10);
    if (!Number.isFinite(schema) || schema < 1) {
      throw new Error("رقم إصدار ملف المصاريف غير صالح.");
    }

    const ledger = createDefaultLedger();
    ledger.schema = schema;
    const higherSchema = schema > SCHEMA_VERSION;

    let expectedEndCount = null;
    let parsedEntriesCount = 0;

    for (let i = 1; i < rawLines.length; i++) {
      const line = rawLines[i];
      const parts = line.split("|");
      const tag = parts[0];

      if (tag === "C" && parts.length >= 6) {
        ledger.car.num = parseInt(parts[1], 10) || 1;
        ledger.car.name = unescapeField(parts[2]) || ledger.car.name;
        ledger.car.currency = unescapeField(parts[3]) || "JOD";
        ledger.car.odoUnit = parts[4] === "km" ? "km" : "mi";
        ledger.car.linkedFolder = unescapeField(parts[5]) || "escape_2007";
        if (parts.length >= 10) {
          ledger.car.oilBaselineDate = unescapeField(parts[6]) || "";
          ledger.car.oilBaselineOdo = parts[7] ? parseInt(parts[7], 10) || null : null;
          ledger.car.oilBaselineUnit = parts[8] === "km" ? "km" : "mi";
          ledger.car.oilUnknownAck = parts[9] === "1";
        }
      } else if (tag === "E") {
        if (parts.length < 21) {
          ledger.damagedLines.push(line);
          continue;
        }
        const id = unescapeField(parts[1]);
        const rev = parseInt(parts[2], 10);
        const type = unescapeField(parts[3]);
        const when = unescapeField(parts[4]);
        const amount = parseInt(parts[5], 10);
        if (!id || !Number.isFinite(rev) || !Number.isFinite(amount) || amount < 0 || !when) {
          ledger.damagedLines.push(line);
          continue;
        }
        ledger.entries.push({
          id,
          rev,
          type: TYPE_MAP[type] ? type : "OTHER",
          when,
          amount,
          cur: unescapeField(parts[6]) || "JOD",
          odo: parts[7] !== "" ? parseInt(parts[7], 10) || null : null,
          odoUnit: parts[8] === "km" ? "km" : "mi",
          litres: parts[9] !== "" ? parseInt(parts[9], 10) || null : null,
          price: parts[10] !== "" ? parseInt(parts[10], 10) || null : null,
          typed: unescapeField(parts[11]),
          full: parts[12] === "1" ? 1 : 0,
          missed: parts[13] === "1" ? 1 : 0,
          what: unescapeField(parts[14]),
          codes: unescapeField(parts[15]),
          src: unescapeField(parts[16]) || "import",
          created: parseInt(parts[17], 10) || 0,
          changed: parseInt(parts[18], 10) || 0,
          deleted: parseInt(parts[19], 10) || 0,
          note: unescapeField(parts.slice(20).join("|"))
        });
        parsedEntriesCount++;
      } else if (tag === "R" && parts.length >= 10) {
        ledger.oilReminder = {
          id: unescapeField(parts[1]) || "rem_oil",
          rev: parseInt(parts[2], 10) || 1,
          what: unescapeField(parts[3]) || "OIL",
          everyKm: parseInt(parts[4], 10) || 8000,
          everyMonths: parseInt(parts[5], 10) || 6,
          fromEntry: unescapeField(parts[6]),
          on: parts[7] === "1" ? 1 : 0,
          changed: parseInt(parts[8], 10) || 0,
          deleted: parseInt(parts[9], 10) || 0
        };
      } else if (tag === "END" && parts.length >= 2) {
        expectedEndCount = parseInt(parts[1], 10);
      } else {
        ledger.damagedLines.push(line);
      }
    }

    const incompleteEnd = expectedEndCount === null || expectedEndCount !== parsedEntriesCount;
    return {
      ledger,
      higherSchema,
      incompleteEnd,
      expectedEndCount,
      parsedEntriesCount,
      damagedCount: ledger.damagedLines.length
    };
  }

  function previewImportLedger(importedLedger) {
    const active = (importedLedger.entries || []).filter((e) => !e.deleted || e.deleted === 0);
    const deletedCount = (importedLedger.entries || []).length - active.length;
    const sorted = sortActiveEntriesChronologically(importedLedger.entries || []);
    const byType = {};
    let totalFils = 0;
    for (const e of active) {
      byType[e.type] = (byType[e.type] || 0) + e.amount;
      totalFils += e.amount;
    }
    return {
      activeCount: active.length,
      deletedCount,
      totalFils,
      byType,
      firstDate: sorted.length > 0 ? splitWhen(sorted[0].when).date : "—",
      lastDate: sorted.length > 0 ? splitWhen(sorted[sorted.length - 1].when).date : "—"
    };
  }

  /**
   * دمج نسختين من السجل (Merge — لا يوجد مسح شامل أبداً):
   * - نفس المعرّف id: المحذوف يبقى محذوفاً دائماً (حتى لا تعيد نسخة قديمة سجلاً حذفه المالك)،
   *   وإلا يفوز الأعلى rev، ثم الأحدث changed.
   */
  function mergeLedgers(targetRaw, incomingRaw) {
    const target = ensureLedgerShape(targetRaw);
    const incoming = ensureLedgerShape(incomingRaw);

    const map = new Map();
    for (const e of target.entries) {
      map.set(e.id, Object.assign({}, e));
    }

    let added = 0;
    let updated = 0;

    for (const inc of incoming.entries) {
      const cur = map.get(inc.id);
      if (!cur) {
        map.set(inc.id, Object.assign({}, inc));
        added++;
        continue;
      }
      // المحذوف يبقى محذوفاً دائماً
      const curDel = cur.deleted && cur.deleted > 0;
      const incDel = inc.deleted && inc.deleted > 0;
      if (curDel && !incDel) {
        continue;
      }
      if (incDel && !curDel) {
        map.set(inc.id, Object.assign({}, inc));
        updated++;
        continue;
      }
      if ((inc.rev || 1) > (cur.rev || 1)) {
        map.set(inc.id, Object.assign({}, inc));
        updated++;
      } else if ((inc.rev || 1) === (cur.rev || 1) && (inc.changed || 0) > (cur.changed || 0)) {
        map.set(inc.id, Object.assign({}, inc));
        updated++;
      }
    }

    target.entries = Array.from(map.values());

    if ((incoming.oilReminder.rev || 1) > (target.oilReminder.rev || 1)) {
      target.oilReminder = Object.assign({}, incoming.oilReminder);
    }
    if (!target.car.oilBaselineDate && incoming.car.oilBaselineDate) {
      target.car.oilBaselineDate = incoming.car.oilBaselineDate;
      target.car.oilBaselineOdo = incoming.car.oilBaselineOdo;
      target.car.oilBaselineUnit = incoming.car.oilBaselineUnit;
    }

    return { ledger: target, added, updated };
  }

  const api = {
    KM_PER_MILE,
    SCHEMA_VERSION,
    COST_TYPES,
    TYPE_MAP,
    COST_GROUPS,
    normalizeDigits,
    parseThousandths,
    parseOdometer,
    formatJod,
    describeJodWords,
    formatThousandthsPlain,
    formatLitres,
    odoToKm,
    kmToUnit,
    formatLocalWhen,
    createDefaultLedger,
    ensureLedgerShape,
    computeFuelLitresAndPrice,
    sortActiveEntriesChronologically,
    findFittingOdometerIds,
    checkOdometerSanity,
    saveEntry,
    updateEntryNote,
    softDeleteEntry,
    undoSoftDelete,
    analyzeLedger,
    serializeHdCostsText,
    parseHdCostsText,
    previewImportLedger,
    mergeLedgers
  };

  root.FordCosts = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
