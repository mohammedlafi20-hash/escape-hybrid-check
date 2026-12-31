"use strict";

/**
 * وضع الميكانيكي المقفل وسجل التدقيق — كراجي فورد إسكيب الهجينة (2005-2008) — الإصدار v0.6.1
 *
 * تسلسل المسح: فتح الوضع بكلمة MECHANIC، ثم لقطة كاملة محفوظة (prepareClearPlan)،
 * ثم كتابة CLEAR (confirmClearTicket)، ثم إرسال الخدمة 04 مرة واحدة لكل وحدة (executeClearTicket).
 * الإرسال نفسه في Elm327Session.writeOnce وحدها، وكل شك قبل الإرسال يمنعه.
 * الأصل: reference/fordtool_1.3_java/core/WriteGate.java وAuditLog.java، والفروق المقصودة مدوّنة في CLAUDE.md القسم 5.
 */

(function (root) {
  const Engine =
    root.FordDiagEngine ||
    (typeof require === "function" ? require("./diag-engine.js") : null);

  const AUDIT_KEY = "karaji_escape_audit_v1";
  const SNAPSHOT_PREFIX = "karaji_escape_before_clear_";
  const PIN_KEY = "karaji_escape_mechanic_pin_v1";
  const MAX_SNAPSHOTS = 20;

  const UNLOCK_WORD = "MECHANIC";
  const TCM_WORD = "TCM";
  const CLEAR_WORD = "CLEAR";

  const OPEN_MS = 30 * 60 * 1000;
  const TICKET_MS = 10 * 60 * 1000;
  const LOW_VOLTS = 12.0;
  const UNREAD = "غير مقروء";

  const AUDIT_HEADER =
    "time | version | maskedVin | event | unit | request | reply | codes_before | codes_after | note";

  const UNITS = Object.freeze({
    ENGINE: Object.freeze({
      id: "ENGINE",
      addr: "7E0",
      request: "04",
      experimental: false,
      name: "كمبيوتر المحرك والقدرة (PCM)"
    }),
    TRANSAXLE: Object.freeze({
      id: "TRANSAXLE",
      addr: "7E1",
      request: "04",
      experimental: true,
      name: "كمبيوتر القير الهجين والعواكس (TCM)"
    })
  });

  const BATTERY_NOTE =
    "كمبيوتر بطارية الهايبرد (745) لا يُمسح من هذا التطبيق: لا يقبل الخدمة القياسية 04، ومسحه يحتاج FORScan أو Ford IDS. ستبقى أكواده كما هي.";

  const NRC_AR = {
    0x10: "رفض عام دون ذكر السبب.",
    0x11: "الوحدة لا تدعم خدمة المسح القياسية.",
    0x12: "الوحدة لا تدعم هذه الصيغة من الطلب.",
    0x13: "صيغة الطلب أو طوله غير صحيح.",
    0x21: "الوحدة مشغولة الآن. انتظر دقيقة ثم حضّر لقطة جديدة.",
    0x22: "الظرف الحالي لا يسمح بالمسح. إن كانت السيارة في وضع READY أو المحرك دائراً، فأطفئها وافتح السويتش على ON دون تشغيل المحرك. وإن كانت على ON فجرّب READY. ثم حضّر لقطة جديدة.",
    0x31: "الطلب خارج النطاق المسموح في هذه الوحدة.",
    0x33: "الوحدة تطلب تصريحاً أمنياً، ولن يحاول التطبيق تجاوزه.",
    0x7e: "الخدمة غير متاحة في جلسة التشخيص الحالية.",
    0x7f: "الخدمة غير متاحة في جلسة التشخيص الحالية."
  };

  function nrcArabic(nrc) {
    const hex = "0x" + nrc.toString(16).toUpperCase().padStart(2, "0");
    return `${hex}: ${NRC_AR[nrc] || "سبب رفض غير معرّف لدى التطبيق."}`;
  }

  function normalizePin(raw) {
    return String(raw || "")
      .trim()
      .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
  }

  // ما تراه القائمة الدائمة (0A) وحدها لا تمحوه الخدمة 04، بل تمحوه السيارة بعد دورات قيادة سليمة
  const permanentOnly = (e) => e.labels.length === 1 && e.labels[0] === "permanent";
  // P1000 يعني أن الفحوص الذاتية لم تكتمل، وليس عطلاً يُمسح أو يعود
  const faultEntries = (u) => u.entries.filter((e) => e.code !== "P1000" && !permanentOnly(e));
  const faultCodes = (u) => faultEntries(u).map((e) => e.code);
  const withStatus = (u) => faultEntries(u).map((e) => (e.subByte ? `${e.code}-${e.subByte}` : e.code));
  const codeText = (list) => (list === null ? UNREAD : list.length > 0 ? list.join(",") : "لا يوجد");
  const unitFullyRead = (u) => Boolean(u && u.answeredAny && u.storedOk && u.ownRead && !u.pendingLost);

  // ---- اللقطة المجمدة كاملة: يمحوها المسح بلا رجعة، فتُحفظ كل قيمها المدعومة خاماً ومفسَّرة ----

  const pct = (d) => (d[0] * 100) / 255;
  const trim = (d) => (d[0] * 100) / 128 - 100;
  const temp = (d) => d[0] - 40;
  const word = (d) => d[0] * 256 + d[1];
  const FREEZE_PIDS = {
    0x04: ["حمل المحرك", "%", 1, pct],
    0x05: ["حرارة سائل التبريد", "C", 1, temp],
    0x06: ["تصحيح الوقود القصير", "%", 1, trim],
    0x07: ["تصحيح الوقود الطويل", "%", 1, trim],
    0x0b: ["ضغط مجمع السحب", "kPa", 1, (d) => d[0]],
    0x0c: ["دوران المحرك", "rpm", 2, (d) => word(d) / 4],
    0x0d: ["السرعة", "كم/س", 1, (d) => d[0]],
    0x0e: ["توقيت الإشعال", "درجة", 1, (d) => d[0] / 2 - 64],
    0x0f: ["حرارة هواء السحب", "C", 1, temp],
    0x10: ["تدفق الهواء MAF", "غ/ث", 2, (d) => word(d) / 100],
    0x11: ["فتحة الخانق", "%", 1, pct],
    0x1f: ["زمن الدوران منذ التشغيل", "ث", 2, word],
    0x2e: ["أمر صمام تطهير البخار", "%", 1, pct],
    0x2f: ["مستوى الوقود", "%", 1, pct],
    0x33: ["الضغط الجوي", "kPa", 1, (d) => d[0]],
    0x42: ["جهد وحدة التحكم", "V", 2, (d) => word(d) / 1000],
    0x43: ["الحمل المطلق", "%", 2, (d) => (word(d) * 100) / 255],
    0x45: ["الخانق النسبي", "%", 1, pct],
    0x46: ["حرارة الجو", "C", 1, temp]
  };

  async function readFullFreezeFrame(elm) {
    await elm.setEcu("7E0");
    const pids = [];
    for (let base = 0; base < 0x100; base += 0x20) {
      const r = await elm.query("01" + base.toString(16).toUpperCase().padStart(2, "0"), 4000);
      if (r.length < 6 || r[0] !== 0x41 || r[1] !== base) break;
      for (let n = 0; n < 31; n++) {
        if (r[2 + (n >> 3)] & (0x80 >> (n & 7))) pids.push(base + n + 1);
      }
      if ((r[5] & 1) === 0) break;
    }
    const lines = [];
    for (const pid of pids) {
      if (pid === 0x01 || pid === 0x02) continue; // الجاهزية وكود اللقطة محفوظان في موضعهما
      const req = "02" + pid.toString(16).toUpperCase().padStart(2, "0") + "00";
      const r = await elm.query(req, 3000);
      if (r.length < 4 || r[0] !== 0x42 || r[1] !== pid || r[2] !== 0) continue;
      const data = r.slice(3);
      const def = FREEZE_PIDS[pid];
      const shown = def && data.length >= def[2] ? `${def[0]}: ${def[3](data).toFixed(2)} ${def[1]}` : "غير مفسَّر";
      lines.push(`${req}: ${data.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join(" ")} | ${shown}`);
    }
    return lines;
  }

  // ---- سجل التدقيق: إضافة فقط، ولا توجد دالة حذف أو تعديل ----

  function createAuditLog(storage, nowFn) {
    // يُحجب أي رقم شاصي كامل لو تسرّب إلى أي حقل، وتُزال فواصل الأعمدة والأسطر
    const field = (v) =>
      String(v === null || v === undefined || v === "" ? "-" : v)
        .replace(/[\r\n|]+/g, " / ")
        .replace(/\b([A-HJ-NPR-Z0-9]{11})[A-HJ-NPR-Z0-9]{6}\b/g, "$1******");

    function read() {
      return storage.getItem(AUDIT_KEY) || "";
    }

    // تُرجع true فقط إذا قُرئ السطر من التخزين بعد كتابته
    function append(row) {
      try {
        const line = [
          new Date(nowFn()).toISOString(),
          Engine.APP_VERSION,
          row.maskedVin || UNREAD,
          row.event,
          row.unit,
          row.request,
          row.reply,
          row.before,
          row.after,
          row.note
        ]
          .map(field)
          .join(" | ");
        const prev = read();
        const next = prev ? `${prev}\n${line}` : line;
        storage.setItem(AUDIT_KEY, next);
        return read() === next;
      } catch (_) {
        return false;
      }
    }

    function rows() {
      return read()
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const f = line.split(" | ");
          return {
            time: f[0],
            maskedVin: f[2],
            event: f[3],
            unit: f[4],
            reply: f[6],
            note: f[9] || "",
            simulated: (f[9] || "").startsWith("محاكي")
          };
        });
    }

    /**
     * آخر مسح لهذه السيارة: وقته، والوحدات التي مُسحت معه خلال دقيقتين، وهل قبلته وحدة منها.
     * الرفض ليس مسحاً فلا يحجب مسحاً قبله، والرد المجهول يُعدّ مسحاً محتملاً. وتُستثنى تجارب المحاكي.
     */
    function lastClear(maskedVin) {
      const vin = maskedVin || UNREAD;
      const all = rows().filter((r) => r.maskedVin === vin && !r.simulated);
      const clears = [];
      all.forEach((r, i) => {
        const next = all[i + 1];
        if (r.event === "RESULT" && r.reply.startsWith("ACCEPTED")) clears.push({ r, sure: true });
        else if (r.event === "RESULT" && r.reply.startsWith("NO_ANSWER")) clears.push({ r, sure: false });
        // سطر INTENT لا تليه نتيجته: أُغلقت الصفحة أثناء الإرسال، فالمصير مجهول
        else if (r.event === "INTENT" && !(next && ["RESULT", "BLOCKED"].includes(next.event))) {
          clears.push({ r, sure: false });
        }
      });
      if (clears.length === 0) return null;
      const at = (c) => Date.parse(c.r.time);
      const newest = clears.reduce((x, y) => (at(y) >= at(x) ? y : x));
      const session = clears.filter((c) => at(newest) - at(c) <= 2 * 60 * 1000);
      return {
        time: newest.r.time,
        units: [...new Set(session.map((c) => c.r.unit))],
        sure: session.some((c) => c.sure)
      };
    }

    return Object.freeze({
      append,
      rows,
      lastClear,
      exportText: () => `${AUDIT_HEADER}\n${read()}`
    });
  }

  // ---- وضع الميكانيكي ----

  function createMechanicMode({ storage, nowFn = () => Date.now(), onChange = () => {} }) {
    const audit = createAuditLog(storage, nowFn);
    const livePlans = new WeakSet();
    const liveTickets = new WeakMap(); // التذكرة -> خطتها، وتُزال عند بدء التنفيذ
    let openedAt = null;
    let lockEpoch = 0;
    let tcmEnabled = false;
    let lockReason = "";

    function lock(reason = "أُقفل وضع الميكانيكي.") {
      lockEpoch += 1; // يبطل كل خطة وتذكرة صدرت من قبل
      const wasOpen = openedAt !== null;
      openedAt = null;
      tcmEnabled = false;
      if (wasOpen) {
        lockReason = reason;
        onChange();
      }
    }

    function remainingMs() {
      if (openedAt === null) return 0;
      const passed = nowFn() - openedAt;
      if (passed < 0 || passed >= OPEN_MS) {
        lock("أُقفل وضع الميكانيكي تلقائياً لانتهاء مدته (30 دقيقة).");
        return 0;
      }
      return OPEN_MS - passed;
    }

    const isOpen = () => remainingMs() > 0;

    function requireOpen(epoch) {
      if (!isOpen()) throw new Error("وضع الميكانيكي مقفل.");
      if (epoch !== undefined && epoch !== lockEpoch) {
        throw new Error("أُقفل وضع الميكانيكي بعد تحضير هذه اللقطة؛ حضّر لقطة جديدة.");
      }
    }

    function hashPin(pin, salt) {
      let h = 0x811c9dc5;
      for (const ch of `${salt}:${pin}`) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
      return h.toString(16).padStart(8, "0");
    }

    const hasPin = () => Boolean(storage.getItem(PIN_KEY));

    function setPin(raw) {
      const pin = normalizePin(raw);
      if (!/^\d{4,8}$/.test(pin)) throw new Error("الرمز من 4 إلى 8 أرقام.");
      const salt = Math.random().toString(36).slice(2, 10);
      storage.setItem(PIN_KEY, `${salt}:${hashPin(pin, salt)}`);
    }

    // بلا طلب الرمز القديم عمداً: الرمز يمنع الفتح سهواً ولا يُقصد به حبس المالك
    function removePin() {
      storage.removeItem(PIN_KEY);
    }

    function unlock(word, pin) {
      if (String(word || "").trim() !== UNLOCK_WORD) {
        throw new Error(`اكتب ${UNLOCK_WORD} بحروف إنجليزية كبيرة لفتح الوضع.`);
      }
      const saved = storage.getItem(PIN_KEY);
      if (saved) {
        const [salt, hash] = saved.split(":");
        if (hashPin(normalizePin(pin), salt) !== hash) throw new Error("الرمز غير صحيح.");
      }
      lockEpoch += 1;
      openedAt = nowFn();
      tcmEnabled = false;
      lockReason = "";
      onChange();
    }

    function enableTransaxle(word) {
      requireOpen();
      if (String(word || "").trim() !== TCM_WORD) {
        throw new Error(`اكتب ${TCM_WORD} لتفعيل مسح كمبيوتر القير (تجريبي).`);
      }
      tcmEnabled = true;
      onChange();
    }

    // السرعة غير المقروءة ليست صفراً: لا يمر إلا رد صحيح قيمته 0
    async function requireStandstill(elm) {
      await elm.setEcu("7E0");
      const r = await elm.query("010D", 3500);
      if (r.length < 3 || r[0] !== 0x41 || r[1] !== 0x0d) {
        throw new Error("السرعة غير مقروءة، فلا يمكن التأكد أن السيارة واقفة. لا مسح قبل قراءتها.");
      }
      if (r[2] !== 0) {
        throw new Error(`السيارة تتحرك (${r[2]} كم/س). لا مسح إلا وهي واقفة تماماً.`);
      }
    }

    function requireReady(elm, opts) {
      if (opts.isTripActive && opts.isTripActive()) {
        throw new Error("أوقف تسجيل الرحلة أولاً؛ لا مسح أثناء التسجيل.");
      }
      if (!elm) throw new Error("اتصل بالقطعة أولاً.");
      if (!elm.can11) throw new Error("المسح متاح على بروتوكول CAN 11-bit فقط.");
      if (!elm.craOk) {
        throw new Error("القطعة لا تدعم فلتر الرد ATCRA، فلا يمكن التأكد أن الرد من الوحدة المقصودة.");
      }
    }

    async function readPortVolts(elm) {
      const m = /(\d+(?:\.\d+)?)/.exec((await elm.cmd("ATRV", 3000)).join(" "));
      const v = m ? parseFloat(m[1]) : NaN;
      return v >= 6 && v <= 17.5 ? v : null;
    }

    function snapshotKeys() {
      const keys = [];
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (k && k.startsWith(SNAPSHOT_PREFIX)) keys.push(k);
      }
      return keys.sort().reverse(); // الأحدث أولاً، لأن المفتاح ينتهي بالوقت
    }

    function saveSnapshot(scan, freezeLines, simulated) {
      const key = SNAPSHOT_PREFIX + new Date(nowFn()).toISOString().replace(/[:.]/g, "-");
      const text =
        `=== لقطة ما قبل المسح${simulated ? " (محاكي)" : ""} ===\n${scan.mechanicReport}\n\n` +
        // سطور CODE وUNREAD بصيغة الأصل، تُقرأ آلياً
        scan.codesResult.entries.map((e) => `CODE|${e.addr}|${e.code}|${e.labels.join("/")}\n`).join("") +
        scan.unread.map((u) => `UNREAD|${u}\n`).join("") +
        `\n--- الجاهزية وMode 06 ---\n${JSON.stringify({ readiness: scan.readiness, mode06: scan.mode06 })}\n\n` +
        `--- اللقطة المجمدة لكمبيوتر المحرك ---\n` +
        `${
          scan.freezeFrame
            ? `الكود: ${scan.freezeFrame.code}\n${freezeLines.join("\n")}`
            : "لم تُقرأ لقطة مجمدة من كمبيوتر المحرك."
        }\n\n` +
        `--- الردود الخام (CSV) ---\n${scan.rawCsv}`;
      storage.setItem(key, text);
      if (storage.getItem(key) !== text) throw new Error("لم تُقرأ اللقطة بعد حفظها.");
      for (const old of snapshotKeys().slice(MAX_SNAPSHOTS)) storage.removeItem(old);
      return key;
    }

    /**
     * opts: { units, isTripActive, persistWarnings(scan) => true, scanOptions, onStep }
     * ترمي خطأً في كل حالة منع. وإن لم يبق ما يُمسح أرجعت خطة units فيها فارغة.
     */
    async function prepareClearPlan(elm, opts = {}) {
      requireOpen();
      const epoch = lockEpoch;
      const onStep = opts.onStep || (() => {});
      const wanted = (opts.units || ["ENGINE"]).map((id) => UNITS[id]);
      if (wanted.length === 0 || wanted.some((u) => !u)) throw new Error("اختر وحدة مسموحاً بمسحها.");
      if (wanted.some((u) => u.experimental) && !tcmEnabled) {
        throw new Error(`مسح كمبيوتر القير تجريبي، ويلزمه كتابة ${TCM_WORD} أولاً.`);
      }
      requireReady(elm, opts);

      onStep("التأكد أن السيارة واقفة...");
      await requireStandstill(elm);
      const volts = await readPortVolts(elm);

      const scan = await Engine.performFullScan(
        elm,
        Object.assign({}, opts.scanOptions, { includeMode06: true, includeFreezeFrame: true, onStep })
      );
      // سيارة لم تُعرف لا يُمسح منها شيء، ولو عدّتها شاشات القراءة إسكيب افتراضاً
      if (!scan.car.isEscapeHybrid || ["car_unknown", "car_default"].includes(scan.car.carKey)) {
        throw new Error("لم يتأكد التطبيق أن السيارة فورد إسكيب هجينة (لا رقم شاصي ولا رد من كمبيوتر القير)، فلا مسح.");
      }
      let freezeLines = [];
      if (scan.freezeFrame) {
        onStep("قراءة اللقطة المجمدة كاملة لأن المسح يمحوها...");
        freezeLines = await readFullFreezeFrame(elm);
      }
      requireReady(elm, opts);
      requireOpen(epoch);

      onStep("حفظ التحذيرات واللقطة وسجل التدقيق...");
      const simulated = elm.link instanceof Engine.SimEscape2007Link;
      const byAddr = {};
      for (const u of scan.codesResult.units) byAddr[u.addr] = u;

      const units = [];
      const skipped = [];
      for (const unit of wanted) {
        const u = byAddr[unit.addr];
        const skip = (reason) => skipped.push({ unit, reason });
        if (!u || !u.answeredAny) skip("لم تردّ على طلب الأكواد، فأكوادها غير مقروءة.");
        else if (!unitFullyRead(u)) skip("قُرئ بعض قوائم أكوادها دون بعض، وقد يمحو المسح كوداً لم تره.");
        else if (faultCodes(u).length === 0) skip("لا توجد فيها أكواد تُمسح.");
        else units.push(Object.freeze({ unit, codes: faultCodes(u), display: withStatus(u) }));
      }

      const u745 = byAddr["745"];
      const battery = u745 && u745.answeredAny ? withStatus(u745) : null;
      const warnings = [
        "المسح لا يُصلح شيئاً. لا تلمس كابلات الجهد العالي البرتقالية، ولا تعدّ السيارة آمنة لاختفاء الكود.",
        "يمحو المسح اللقطة المجمدة (Freeze Frame) ونتائج الفحوص الذاتية، ويعيد الجاهزية وعدّاد المسافة منذ المسح إلى الصفر، وقد يصفّر تعلّم خليط الوقود. وقد حُفظت نسخة منها في اللقطة.",
        `${BATTERY_NOTE} (أكواده الآن: ${codeText(battery).replace(/,/g, "، ")})`
      ];
      const danger = [...new Set(units.flatMap((x) => x.codes))].filter((c) => {
        const ex = Engine.explainDtc(c);
        return ex && ex.driveLevel >= 4;
      });
      if (danger.length > 0) {
        const hv = danger.some((c) => Engine.HV_DANGER_CODES.includes(c));
        warnings.unshift(
          `خطر: ${danger.join("، ")} ${hv ? "عطل جهد عالٍ" : "عطل يمنع القيادة"}. محو الكود لا يزيل الخطر، وقد يسمح للسيارة بالعمل من جديد وهي معطوبة. لا تقُدها${hv ? " ولا تلمس الكابلات البرتقالية" : ""} حتى يجد مختص السبب ويصلحه، ولا تمسح إلا بعد الإصلاح.`
        );
      }
      const hybridGaps = scan.unread.filter((u) => /^(7E1|745)/.test(u));
      if (hybridGaps.length > 0) {
        warnings.push(
          `بعض أكواد الهايبرد غير مقروءة (${hybridGaps.join("، ")}). إن ظهر تحذير Stop safely now أو المثلث الأحمر فاقرأ السيارة بـ FORScan قبل المسح.`
        );
      }
      if (volts === null) warnings.push("جهد بطارية 12V من منفذ القطعة غير مقروء.");
      else if (volts < LOW_VOLTS) {
        warnings.push(`جهد بطارية 12V منخفض (${volts.toFixed(1)}V، أقل من 12.0V). الأكواد التي يسببها ضعف هذه البطارية تعود فوراً، فاشحنها أو افحصها أولاً.`);
      }
      if (units.some((x) => x.unit.experimental)) {
        warnings.push("مسح كمبيوتر القير (7E1) تجريبي، ولم يُجرَّب على سيارتك من قبل.");
      }

      warnings.push(
        "أبقِ السيارة على P مع فرامل اليد. إن رفضت الوحدة فأعد المحاولة مرة واحدة في الحالة الأخرى: السويتش على ON دون تشغيل، أو READY."
      );

      // الحفظ كله قبل عرض المسح، وأي إخفاق فيه يمنع المسح
      if (typeof opts.persistWarnings !== "function" || opts.persistWarnings(scan) !== true) {
        throw new Error("تعذر حفظ التحذيرات الخطيرة على الهاتف، فلن يُعرض المسح.");
      }
      let snapshotKey;
      try {
        snapshotKey = saveSnapshot(scan, freezeLines, simulated);
      } catch (_) {
        throw new Error("تعذر حفظ لقطة ما قبل المسح على الهاتف، فلن يُعرض المسح. أفرغ مساحة ثم أعد المحاولة.");
      }
      const simTag = simulated ? "محاكي؛ " : "";
      const allRead = scan.codesResult.units
        .map((u) => `${u.addr}: ${codeText(u.answeredAny ? withStatus(u) : null)}`)
        .join("؛ ");
      const saved = audit.append({
        maskedVin: scan.car.maskedVin,
        event: "SNAPSHOT",
        unit: wanted.map((u) => u.addr).join("+"),
        before: allRead,
        note: `${simTag}${snapshotKey}`
      });
      if (!saved) throw new Error("تعذرت الكتابة في سجل التدقيق، فلن يُعرض المسح.");

      const plan = Object.freeze({
        elm,
        epoch,
        scan,
        units: Object.freeze(units),
        skipped,
        warnings,
        battery,
        volts,
        simTag,
        snapshotKey,
        maskedVin: scan.car.maskedVin,
        expiresAt: nowFn() + TICKET_MS
      });
      if (units.length > 0) livePlans.add(plan);
      else {
        audit.append({
          maskedVin: scan.car.maskedVin,
          event: "BLOCKED",
          unit: wanted.map((u) => u.addr).join("+"),
          note: `${simTag}لا يوجد ما يُمسح: ${skipped.map((x) => `${x.unit.addr} ${x.reason}`).join(" ")}`
        });
      }
      return plan;
    }

    function requireFresh(plan) {
      requireOpen(plan.epoch);
      const left = plan.expiresAt - nowFn();
      if (left <= 0 || left > TICKET_MS) {
        throw new Error("مضت 10 دقائق على اللقطة؛ حضّر لقطة جديدة.");
      }
    }

    // صلاحية التذكرة من وقت اللقطة لا من وقت التأكيد، فلا يُمسح شيء بلقطة أقدم من 10 دقائق
    function confirmClearTicket(plan, typedWord) {
      if (!livePlans.has(plan)) throw new Error("لا توجد خطة مسح صالحة؛ حضّر لقطة جديدة.");
      requireFresh(plan);
      if (String(typedWord || "").trim() !== CLEAR_WORD) {
        throw new Error(`اكتب ${CLEAR_WORD} بحروف إنجليزية كبيرة لتأكيد المسح.`);
      }
      livePlans.delete(plan);

      const left = new Set(plan.units.map((x) => x.unit));
      const assertLive = (elm) => {
        requireFresh(plan);
        if (elm !== plan.elm) throw new Error("تغيّر الاتصال بعد اللقطة؛ حضّر لقطة جديدة.");
      };
      const ticket = Object.freeze({
        assertLive,
        take(unit, elm) {
          assertLive(elm);
          if (!left.delete(unit)) throw new Error("هذه الوحدة غير مؤكدة في التذكرة أو استُعملت لها من قبل.");
        }
      });
      liveTickets.set(ticket, plan);
      return ticket;
    }

    function explainReply(res) {
      if (res.outcome === "ACCEPTED") return "قبلت الوحدة أمر المسح.";
      if (res.outcome === "REFUSED") return `رفضت الوحدة المسح. ${nrcArabic(res.nrc)}`;
      return (
        (res.pending
          ? "تسلّمت الوحدة الطلب وطلبت الانتظار (7F 04 78)، ثم لم يصل ردها النهائي. "
          : "خرج الأمر إلى القطعة ولم يصل رد مفهوم. ") +
        "قد يكون المسح تمّ وقد لا يكون، فاعتمد على إعادة القراءة."
      );
    }

    /**
     * opts: { isTripActive, scanOptions, settleMs, onStep }
     * تُرجع نتيجة لكل وحدة: ACCEPTED أو REFUSED أو NO_ANSWER أو NOT_SENT، ثم مقارنة القراءة بعد المسح.
     */
    async function executeClearTicket(elm, ticket, opts = {}) {
      const plan = liveTickets.get(ticket);
      if (!plan) throw new Error("التذكرة غير صالحة أو استُعملت من قبل.");
      liveTickets.delete(ticket);
      const onStep = opts.onStep || (() => {});
      const settleMs = opts.settleMs === undefined ? 5000 : opts.settleMs;
      const results = [];
      let auditOk = true;
      const log = (row) => {
        const done = audit.append(
          Object.assign({}, row, { maskedVin: plan.maskedVin, note: plan.simTag + (row.note || "") })
        );
        auditOk = auditOk && done;
        return done;
      };

      for (const { unit, codes, display } of plan.units) {
        const row = { unit: unit.addr, request: unit.request, before: codeText(display) };
        let res;
        try {
          ticket.assertLive(elm);
          requireReady(elm, opts);
          onStep(`التأكد أن أكواد ${unit.addr} لم تتغير منذ اللقطة...`);
          const now = await Engine.readUnitCodes(
            elm,
            Engine.KNOWN_ECUS.find((x) => x.addr === unit.addr)
          );
          if (!unitFullyRead(now)) throw new Error("تعذرت إعادة قراءة أكواد الوحدة كاملة قبل المسح.");
          const unseen = faultCodes(now).filter((c) => !codes.includes(c));
          if (unseen.length > 0) {
            throw new Error(`ظهر كود جديد لم يكن في اللقطة (${unseen.join("، ")})؛ حضّر لقطة جديدة.`);
          }
          await requireStandstill(elm);
          requireReady(elm, opts);
          ticket.assertLive(elm);
          if (!log(Object.assign({ event: "INTENT" }, row))) {
            throw new Error("تعذرت الكتابة في سجل التدقيق.");
          }
          onStep(`إرسال أمر المسح إلى ${unit.addr} مرة واحدة...`);
          res = await elm.writeOnce(ticket, unit, 8000);
          res.message = explainReply(res);
        } catch (err) {
          res = {
            outcome: "NOT_SENT",
            nrc: null,
            pending: false,
            raw: "",
            message: `لم يُرسل أمر المسح: ${err && err.message ? err.message : err}`
          };
        }
        log(
          Object.assign({}, row, {
            event: res.outcome === "NOT_SENT" ? "BLOCKED" : "RESULT",
            reply: res.outcome === "NOT_SENT" ? "" : res.outcome + (res.raw ? ` ${res.raw}` : ""),
            note: res.message
          })
        );
        results.push(Object.assign({ unit, before: codes }, res));
        // بعد رد مجهول أو منع لا يُنتقل إلى الوحدة التالية
        if (res.outcome === "NOT_SENT" || res.outcome === "NO_ANSWER") break;
      }

      const anySent = results.some((r) => r.outcome !== "NOT_SENT");
      let afterScan = null;
      if (anySent) {
        onStep("انتظار استقرار الوحدات ثم إعادة قراءة الأكواد...");
        if (settleMs > 0) await new Promise((r) => setTimeout(r, settleMs));
        try {
          afterScan = await Engine.performFullScan(
            elm,
            Object.assign({}, opts.scanOptions, { includeMode06: true, includeFreezeFrame: true, onStep })
          );
        } catch (_) {
          afterScan = null; // تُعرض النتيجة «غير مقروء» ولا يُدّعى زوال شيء
        }
      }

      const afterUnit = (addr) =>
        afterScan ? afterScan.codesResult.units.find((u) => u.addr === addr) || null : null;
      const u745 = afterUnit("745");
      const battery = u745 && u745.answeredAny ? withStatus(u745) : null;
      for (const r of results) {
        r.cleared = r.remaining = r.appeared = null; // null = غير مقروء
        if (r.outcome === "NOT_SENT") continue;
        const u = afterUnit(r.unit.addr);
        const full = unitFullyRead(u);
        if (u && u.answeredAny) {
          const now = faultCodes(u);
          const seen = r.before.filter((c) => now.includes(c));
          // قراءة ناقصة تُثبت ما ظهر فيها، ولا تُثبت زوال ما غاب عنها
          if (full) r.cleared = r.before.filter((c) => !now.includes(c));
          if (full || seen.length > 0) r.remaining = seen;
          r.appeared = now.filter((c) => !r.before.includes(c));
        }
        log({
          event: "RECHECK",
          unit: r.unit.addr,
          before: codeText(r.before),
          after: full ? codeText(withStatus(u)) : `${UNREAD}${r.remaining ? ` كاملاً، وظهر ${r.remaining.join(",")}` : ""}`,
          note: `إعادة القراءة بعد المسح؛ أكواد 745: ${codeText(battery)}`
        });
      }

      return {
        results,
        anySent,
        afterScan,
        auditOk,
        battery,
        snapshotKey: plan.snapshotKey
      };
    }

    // جملة تُذكر في سؤال «تم إصلاحها» وفي تقرير الميكانيكي
    function lastClearNote(maskedVin) {
      const last = audit.lastClear(maskedVin);
      if (!last) return "";
      const when = `${last.time.slice(0, 16).replace("T", " ")} UTC`;
      const units = last.units.join("، ");
      return (
        (last.sure
          ? `مُسحت أكواد بهذا التطبيق (${units}) في ${when}. فكل كود يظهر الآن في هذه الوحدات سُجّل بعد ذلك، أي أنه عاد.`
          : `أُرسل أمر مسح بهذا التطبيق (${units}) في ${when} ولم يُعرف مصيره، فقد تكون أكواد ذلك الوقت زالت.`) +
        " مسح الكود ليس إصلاحاً، ولا يعلم التطبيق ما مُسح بجهاز آخر."
      );
    }

    return Object.freeze({
      unlock,
      lock,
      isOpen,
      remainingMs,
      enableTransaxle,
      isTransaxleEnabled: () => tcmEnabled,
      lockReason: () => lockReason,
      hasPin,
      setPin,
      removePin,
      prepareClearPlan,
      confirmClearTicket,
      executeClearTicket,
      lastClearNote,
      snapshotKeys,
      readSnapshot: (key) => (key.startsWith(SNAPSHOT_PREFIX) ? storage.getItem(key) : null),
      audit
    });
  }

  const api = {
    AUDIT_KEY,
    SNAPSHOT_PREFIX,
    UNITS,
    BATTERY_NOTE,
    nrcArabic,
    codeText,
    createMechanicMode
  };

  root.FordMechanicMode = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
