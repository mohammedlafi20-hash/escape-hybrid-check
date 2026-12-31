"use strict";

const Engine = require("../src/diag-engine.js");
const Mechanic = require("../src/mechanic-mode.js");

const MIN = 60 * 1000;

class FakeStorage {
  constructor() {
    this.map = new Map();
    this.failOn = null; // بادئة مفتاح يفشل حفظه
  }
  get length() {
    return this.map.size;
  }
  key(i) {
    return [...this.map.keys()][i];
  }
  getItem(k) {
    return this.map.has(k) ? this.map.get(k) : null;
  }
  setItem(k, v) {
    if (this.failOn && k.startsWith(this.failOn)) throw new Error("QuotaExceededError");
    this.map.set(k, String(v));
  }
  removeItem(k) {
    this.map.delete(k);
  }
}

async function rejects(p) {
  try {
    await (typeof p === "function" ? p() : p);
    return null;
  } catch (err) {
    return err;
  }
}

// بيئة كاملة: محاكٍ متصل ووضع ميكانيكي مفتوح وساعة يتحكم بها الاختبار
async function setup({ overrides = {}, open = true } = {}) {
  const link = new Engine.SimEscape2007Link("faulty_escape2007");
  link.delayMs = 0;
  link.simOverrides = overrides;
  await link.connect();
  const elm = new Engine.Elm327Session(link);
  await elm.init("0");
  const clock = { now: Date.UTC(2026, 11, 31, 12) };
  const storage = new FakeStorage();
  const mech = Mechanic.createMechanicMode({ storage, nowFn: () => clock.now });
  if (open) mech.unlock("MECHANIC");
  const saved = [];
  const opts = {
    settleMs: 0,
    persistWarnings: (scan) => {
      saved.push(scan);
      return true;
    }
  };
  const writes = () => link.sent.filter((x) => x.cmd === "04");
  const events = () => mech.audit.rows().map((r) => r.event).join(",");
  const ready = async (extra) => {
    const plan = await mech.prepareClearPlan(elm, Object.assign({}, opts, extra));
    return { plan, ticket: mech.confirmClearTicket(plan, "CLEAR") };
  };
  return { link, elm, clock, storage, mech, opts, saved, writes, events, ready };
}

async function runMechanicTests(ok) {
  const { UNITS } = Mechanic;

  // أ. الوحدات المسموحة وحارس القراءة
  ok(
    Object.values(UNITS).map((u) => `${u.addr}:${u.request}`).join() === "7E0:04,7E1:04",
    "وحدتا الكتابة هما 7E0 و7E1 بالطلب 04 فقط"
  );
  {
    const t = await setup();
    ok(await rejects(t.elm.cmd("04")), "cmd ترفض 04 حتى والوضع مفتوح");
    ok(await rejects(t.elm.query("04")), "query ترفض 04 حتى والوضع مفتوح");
    ok(t.writes().length === 0, "لم يخرج أمر مسح من مسارات القراءة");
  }

  // ب. تفسير الردود: 78 انتظار لا رفض
  ok(Engine.parseClearReply(["44"]).final.outcome === "ACCEPTED", "44 قبول");
  ok(Engine.parseClearReply(["7F 04 22"]).final.nrc === 0x22, "7F 04 22 رفض");
  const p78 = Engine.parseClearReply(["7F0478"]);
  ok(p78.final === null && p78.pending, "7F 04 78 وحده انتظار بلا حسم");
  ok(Engine.parseClearReply(["7F0478", "44"]).final.outcome === "ACCEPTED", "78 ثم 44 قبول");
  ok(Engine.parseClearReply(["NO DATA"]).final === null, "NO DATA ليس قبولاً ولا رفضاً");
  ok(Mechanic.nrcArabic(0x22).includes("ON") && Mechanic.nrcArabic(0x22).includes("READY"), "شرح 0x22 يذكر ON وREADY");

  // ج. القفل والفتح والرمز
  {
    const t = await setup({ open: false });
    ok(!t.mech.isOpen(), "مقفل افتراضياً");
    ok(await rejects(async () => t.mech.unlock("mechanic")), "كلمة خاطئة لا تفتح");
    ok(await rejects(t.mech.prepareClearPlan(t.elm, t.opts)), "لا تحضير والوضع مقفل");
    t.mech.setPin("١٢٣٤");
    ok(await rejects(async () => t.mech.unlock("MECHANIC", "9999")), "رمز خاطئ لا يفتح");
    t.mech.unlock("MECHANIC", "1234");
    ok(t.mech.isOpen(), "الرمز العربي والإنجليزي سواء");
    ok(![...t.storage.map.values()].some((v) => v.includes("1234")), "الرمز لا يُحفظ نصاً صريحاً");
    t.mech.lock();
    t.mech.removePin();
    t.mech.unlock("MECHANIC");
    ok(t.mech.isOpen(), "إزالة الرمز لا تطلب القديم");
    t.clock.now += 30 * MIN - 1;
    ok(t.mech.isOpen(), "مفتوح قبل تمام 30 دقيقة");
    t.clock.now += 1;
    ok(!t.mech.isOpen(), "يُقفل عند 30 دقيقة");
    t.mech.unlock("MECHANIC");
    t.clock.now -= MIN;
    ok(!t.mech.isOpen(), "رجوع الساعة إلى الوراء يقفل الوضع");
  }

  // د. حالات منع التحضير، وكلها بلا إرسال
  const blocked = async (label, { overrides, before, extra, fail } = {}) => {
    const t = await setup({ overrides });
    if (before) before(t);
    if (fail) t.storage.failOn = fail;
    const err = await rejects(t.mech.prepareClearPlan(t.elm, Object.assign({}, t.opts, extra)));
    ok(err && t.writes().length === 0, `منع التحضير: ${label}`);
  };
  await blocked("أثناء تسجيل رحلة", { extra: { isTripActive: () => true } });
  await blocked("السيارة تتحرك", { before: (t) => (t.link.speedKmh = 1) });
  await blocked("السرعة NO DATA", { overrides: { speedReply: "NO DATA" } });
  await blocked("السرعة مرفوضة 7F", { overrides: { speedReply: "7F0112" } });
  await blocked("السرعة رد مقطوع", { overrides: { speedReply: "410D" } });
  await blocked("بلا CAN 11", { before: (t) => (t.elm.can11 = false) });
  await blocked("بلا فلتر رد", { before: (t) => (t.elm.craOk = false) });
  await blocked("القير بلا كلمة TCM", { extra: { units: ["TRANSAXLE"] } });
  await blocked("وحدة غير معروفة مثل البطارية", { extra: { units: ["BATTERY"] } });
  await blocked("فشل حفظ التحذيرات", { extra: { persistWarnings: () => false } });
  await blocked("غياب دالة حفظ التحذيرات", { extra: { persistWarnings: undefined } });
  await blocked("فشل حفظ اللقطة", { fail: Mechanic.SNAPSHOT_PREFIX });
  await blocked("فشل الكتابة في سجل التدقيق", { fail: Mechanic.AUDIT_KEY });
  await blocked("الإقفال أثناء القراءة", {
    before: (t) => (t.opts.onStep = (m) => m.includes("Mode 06") && t.mech.lock())
  });

  // هـ. محتوى الخطة
  {
    const t = await setup({ overrides: { portV: "11.8V" } });
    t.mech.enableTransaxle("TCM");
    const plan = await t.mech.prepareClearPlan(
      t.elm,
      Object.assign({}, t.opts, { units: ["ENGINE", "TRANSAXLE"] })
    );
    ok(plan.units.length === 1 && plan.units[0].unit === UNITS.ENGINE, "تُتخطى وحدة بلا أكواد");
    ok(plan.skipped.length === 1 && plan.skipped[0].unit === UNITS.TRANSAXLE, "يُذكر سبب التخطي");
    ok(plan.units[0].codes.includes("P0457") && !plan.units[0].codes.includes("P1000"), "P1000 ليس عطلاً يُمسح");
    ok(plan.warnings.some((w) => w.includes("11.8V")), "تنبيه جهد 12V المنخفض");
    ok(plan.warnings.some((w) => w.includes("745") && w.includes("P0AA7-60")), "تنبيه بقاء أكواد 745");
    ok(plan.warnings.some((w) => w.includes("البرتقالية")), "تنبيه الجهد العالي");
    ok(plan.warnings.some((w) => w.includes("Freeze Frame")), "تنبيه ضياع اللقطة المجمدة");
    ok(t.saved.length === 1 && t.events() === "SNAPSHOT", "حُفظت التحذيرات وسُجّل SNAPSHOT");
    const snap = t.mech.readSnapshot(plan.snapshotKey);
    ok(snap.includes("P0457") && snap.includes("1800FF00") && !snap.includes("K000000"), "اللقطة كاملة بلا شاصي");
    ok(t.writes().length === 0, "التحضير لا يرسل أي مسح");
  }
  {
    const t = await setup({ overrides: { portV: "?" } });
    const plan = await t.mech.prepareClearPlan(t.elm, t.opts);
    ok(plan.warnings.some((w) => w.includes("12V") && w.includes("غير مقروء")), "جهد 12V غير المقروء يُذكر");
  }

  // و. التأكيد
  {
    const t = await setup();
    const plan = await t.mech.prepareClearPlan(t.elm, t.opts);
    ok(await rejects(async () => t.mech.confirmClearTicket(plan, "clear")), "كلمة تأكيد خاطئة");
    ok(await rejects(async () => t.mech.confirmClearTicket(Object.assign({}, plan), "CLEAR")), "خطة مزوّرة مرفوضة");
    const ticket = t.mech.confirmClearTicket(plan, "CLEAR");
    ok(await rejects(async () => t.mech.confirmClearTicket(plan, "CLEAR")), "الخطة لا تعطي تذكرتين");
    ok(await rejects(t.mech.executeClearTicket(t.elm, Object.assign({}, ticket), t.opts)), "تذكرة مزوّرة مرفوضة");
  }
  {
    const t = await setup();
    const plan = await t.mech.prepareClearPlan(t.elm, t.opts);
    t.clock.now += 10 * MIN;
    ok(await rejects(async () => t.mech.confirmClearTicket(plan, "CLEAR")), "لا تأكيد بعد 10 دقائق");
  }
  {
    const t = await setup();
    const plan = await t.mech.prepareClearPlan(t.elm, t.opts);
    t.mech.lock();
    t.mech.unlock("MECHANIC");
    ok(await rejects(async () => t.mech.confirmClearTicket(plan, "CLEAR")), "الإقفال يبطل الخطة ولو فُتح الوضع ثانية");
  }

  // ز. مسح ناجح
  {
    const t = await setup();
    const { plan, ticket } = await t.ready();
    const from = t.link.sent.length;
    const out = await t.mech.executeClearTicket(t.elm, ticket, t.opts);
    const w = t.writes();
    ok(w.length === 1 && w[0].ecu === "7E0", "أمر مسح واحد إلى 7E0 وحدها");
    ok(!t.link.sent.some((x) => x.ecu === "7DF"), "لا بث عام على 7DF");
    const seq = t.link.sent.slice(from).map((x) => x.cmd);
    const at = seq.indexOf("04");
    ok(seq.slice(0, at).lastIndexOf("ATSH7E0") > seq.slice(0, at).lastIndexOf("010D"), "يُعاد التوجيه بعد فحص السرعة وقبل الإرسال");
    const r = out.results[0];
    ok(r.outcome === "ACCEPTED" && r.remaining.length === 0, "قُبل المسح وزالت أكواد 7E0");
    ok(r.cleared.includes("P0457") && r.appeared.length === 0, "P1000 لا يُعدّ كوداً ظهر بعد المسح");
    ok(out.battery.includes("P0AA7-60"), "أكواد 745 باقية بعد المسح");
    ok(t.events() === "SNAPSHOT,INTENT,RESULT,RECHECK", "ترتيب سجل التدقيق");
    const log = t.mech.audit.exportText();
    ok(log.includes("1FMYU49H07K******") && !log.includes("K000000"), "الشاصي مقنّع في السجل");
    ok(log.split("\n").slice(1).every((l) => l.split(" | ").length === 10), "كل سطر عشرة أعمدة");
    ok(await rejects(t.mech.executeClearTicket(t.elm, ticket, t.opts)), "التذكرة لمرة واحدة");
    ok(await rejects(t.elm.writeOnce(ticket, UNITS.ENGINE)), "writeOnce ترفض تذكرة مستعملة");
    ok(t.writes().length === 1, "لم يتكرر الإرسال");
    ok(t.mech.lastClearNote(plan.maskedVin) === "", "مسح المحاكي لا يُنسب إلى السيارة الحقيقية");
    ok(typeof t.mech.audit.clear === "undefined" && typeof t.mech.audit.remove === "undefined", "لا دالة لحذف السجل");

    // البطاقة بعد المسح
    const s = out.afterScan;
    const verdict = (entries, warns, readiness) =>
      Engine.buildHomeVerdict(true, Engine.analyzeFindings(entries, null, [], {}, warns, readiness), warns).tone;
    const warn = [{ code: "P0AA7", level: 4, date: "اليوم", title: "P0AA7" }];
    const done = { mil: false, count: 0, monitors: [{ name: "أ", done: true }] };
    const partial = { mil: false, count: 0, monitors: [{ name: "أ", done: true }, { name: "ب", done: false }] };
    ok(s.readiness.monitors.some((m) => !m.done), "الجاهزية غير مكتملة بعد المسح");
    ok(verdict([], [], done) === "ok", "أخضر عند الاكتمال وبلا تحذيرات");
    ok(verdict([], [], partial) === "warn", "لا أخضر ولو نقص مراقب واحد");
    ok(verdict([], [], null) === "warn", "لا أخضر والجاهزية غير مقروءة");
    ok(verdict([], warn, done) === "danger", "لا أخضر مع تحذير محفوظ");
    ok(
      Engine.buildHomeVerdict(true, Engine.analyzeFindings([], null, [], {}, [], done), warn).tone === "danger",
      "التحذير المحفوظ يغلب ولو غاب عن التحليل"
    );
  }

  // ح. ردود أخرى: مرة واحدة دائماً
  const outcome = async (overrides, expected, label) => {
    const t = await setup({ overrides });
    const { ticket } = await t.ready();
    const out = await t.mech.executeClearTicket(t.elm, ticket, t.opts);
    ok(out.results[0].outcome === expected && t.writes().length === 1, label);
    return { t, out, r: out.results[0] };
  };
  {
    const { r } = await outcome({ clearReply: "7F0422" }, "REFUSED", "رفض 0x22 بلا إعادة إرسال");
    ok(r.message.includes("0x22") && r.remaining.includes("P0457"), "الرفض يُشرح والأكواد باقية");
  }
  await outcome({ clearReply: "7F0478\r44" }, "ACCEPTED", "78 ثم 44 في الرد نفسه");
  {
    const { r } = await outcome({ clearReply: "7F0478", clearApplied: true }, "NO_ANSWER", "78 بلا رد نهائي ليس رفضاً");
    ok(r.message.includes("7F 04 78") && r.cleared.includes("P0457"), "إعادة القراءة تكشف أن المسح تمّ");
  }
  {
    const { r, t } = await outcome({ clearReply: "TIMEOUT" }, "NO_ANSWER", "انقطاع الرد لا يعيد الإرسال");
    ok(r.message.includes("قد يكون المسح تمّ"), "عدم الرد لا يعني أن شيئاً لم يُمسح");
    ok(t.mech.audit.exportText().includes("NO_ANSWER"), "عدم الرد مسجل");
  }
  {
    const { r } = await outcome({ returnAfterClear: "0457" }, "ACCEPTED", "مسح مع عودة كود فوراً");
    ok(r.remaining.join() === "P0457" && r.cleared.includes("P0A1F"), "يُفصل ما زال عما عاد");
  }

  // ط. منع عند التنفيذ
  const stopAtExecute = async (label, change) => {
    const t = await setup();
    const { ticket } = await t.ready();
    const elm = (await change(t)) || t.elm;
    const out = await t.mech.executeClearTicket(elm, ticket, t.opts);
    ok(out.results[0].outcome === "NOT_SENT" && !out.anySent && t.writes().length === 0, `منع التنفيذ: ${label}`);
    return t;
  };
  await stopAtExecute("تحركت السيارة", (t) => void (t.link.speedKmh = 5));
  await stopAtExecute("السرعة غير مقروءة", (t) => void (t.link.simOverrides = { speedReply: "NO DATA" }));
  await stopAtExecute("انتهت التذكرة", (t) => void (t.clock.now += 10 * MIN));
  await stopAtExecute("أُقفل الوضع", (t) => t.mech.lock());
  await stopAtExecute("بدأت رحلة", (t) => void (t.opts.isTripActive = () => true));
  await stopAtExecute("جلسة اتصال أخرى", async (t) => {
    const e = new Engine.Elm327Session(t.link);
    await e.init("0");
    return e;
  });
  await stopAtExecute("فشل كتابة INTENT", (t) => void (t.storage.failOn = Mechanic.AUDIT_KEY));
  {
    // كود جديد على القير لم يكن في اللقطة
    const t = await setup({ overrides: { extra7E1OwnHex: "58010A7E60" } });
    t.mech.enableTransaxle("TCM");
    const { ticket } = await t.ready({ units: ["TRANSAXLE"] });
    t.link.simOverrides.extra7E1OwnHex = "008\r0:58020A7E600A\r1:7C600000000000";
    const out = await t.mech.executeClearTicket(t.elm, ticket, t.opts);
    ok(out.results[0].message.includes("P0A7C") && t.writes().length === 0, "كود جديد غير مرئي يمنع المسح");
  }
  {
    // الوحدتان معاً بتذكرة واحدة
    const t = await setup({ overrides: { extra7E1OwnHex: "58010A7E60" } });
    t.mech.enableTransaxle("TCM");
    const { ticket } = await t.ready({ units: ["ENGINE", "TRANSAXLE"] });
    await t.mech.executeClearTicket(t.elm, ticket, t.opts);
    ok(t.writes().map((x) => x.ecu).join() === "7E0,7E1", "كل وحدة مؤكدة تُمسح مرة واحدة");
  }
  {
    // لا انتقال إلى الوحدة الثانية بعد نتيجة مجهولة
    const t = await setup({ overrides: { extra7E1OwnHex: "58010A7E60", clearReply: "NO DATA" } });
    t.mech.enableTransaxle("TCM");
    const { ticket } = await t.ready({ units: ["ENGINE", "TRANSAXLE"] });
    await t.mech.executeClearTicket(t.elm, ticket, t.opts);
    ok(t.writes().length === 1, "نتيجة مجهولة توقف ما بعدها");
  }

  // ي. writeOnce مباشرة
  {
    const t = await setup();
    const { ticket } = await t.ready();
    const denied = async (unit, tk = ticket) => {
      const err = await rejects(t.elm.writeOnce(tk, unit));
      return Boolean(err && err.notSent);
    };
    ok(await denied({ addr: "745", request: "04" }), "745 ممنوعة في طبقة الإرسال");
    ok(await denied({ addr: "760", request: "04" }), "760 ممنوعة في طبقة الإرسال");
    ok(await denied({ addr: "7DF", request: "04" }), "7DF ممنوعة في طبقة الإرسال");
    ok(await denied({ addr: "7E0", request: "14FF00" }), "أي طلب غير 04 ممنوع");
    ok(await denied(UNITS.ENGINE, null), "لا كتابة بلا تذكرة");
    ok(await denied(UNITS.TRANSAXLE), "وحدة خارج الخطة ممنوعة");
    ok(await denied({ ...UNITS.ENGINE }), "نسخة من الوحدة لا تكفي");

    // قراءة متزامنة لا يجوز أن تغيّر عنوان الوحدة أثناء الكتابة
    const reading = t.elm.query("0105");
    ok(await denied(UNITS.ENGINE), "لا كتابة أثناء قراءة جارية");
    await reading;
    t.link.delayMs = 2;
    const writing = t.elm.writeOnce(ticket, UNITS.ENGINE);
    ok(await rejects(t.elm.setEcu("745")), "القطعة محجوزة أثناء الكتابة");
    ok((await writing).outcome === "ACCEPTED" && t.writes().length === 1, "الكتابة تتم رغم المحاولة المتزامنة");
    t.link.delayMs = 0;
    ok((await t.elm.query("0105")).length > 0, "تعود القراءة بعد الكتابة");
  }
  {
    // الإقفال في أثناء إعادة التوجيه، أي بعد أخذ التذكرة وقبل الإرسال
    const t = await setup();
    const { ticket } = await t.ready();
    const orig = t.link.sendAscii.bind(t.link);
    t.link.sendAscii = async (str, o) => {
      if (str.startsWith("ATSTFF")) t.mech.lock();
      return orig(str, o);
    };
    const err = await rejects(t.elm.writeOnce(ticket, UNITS.ENGINE));
    ok(err && err.notSent && t.writes().length === 0, "إقفال اللحظة الأخيرة يمنع الإرسال");
  }

  // ك. انقطاع البلوتوث لحظة الإرسال + سيارة حقيقية (غير محاكٍ) في سجل التدقيق
  {
    const t = await setup();
    const real = { sendAscii: (s, o) => t.link.sendAscii(s, o), waitForPrompt: (n) => t.link.waitForPrompt(n), clearIncoming: () => t.link.clearIncoming(), describe: () => "KONNWEI" };
    t.elm.link = real;
    const { plan, ticket } = await t.ready();
    let dead = false;
    real.sendAscii = async (s, o) => {
      if (dead) throw new Error("انقطع الاتصال");
      if (s === "04\r") dead = true;
      return t.link.sendAscii(s, o);
    };
    real.waitForPrompt = async (n) => {
      if (dead) throw new Error("انقطع الاتصال");
      return t.link.waitForPrompt(n);
    };
    const out = await t.mech.executeClearTicket(t.elm, ticket, t.opts);
    const r = out.results[0];
    ok(r.outcome === "NO_ANSWER" && r.cleared === null && out.battery === null, "انقطاع بعد الإرسال: النتيجة مجهولة وغير مقروءة");
    const note = t.mech.lastClearNote(plan.maskedVin);
    ok(note.includes("7E0") && note.includes("لم يُعرف مصيره"), "سجل التدقيق يذكّر بأمر المسح");
  }

  // ل. طبقة البلوتوث لا تعيد إرسال أمر المسح بطريقة ثانية
  {
    const link = new Engine.WebBleLink();
    const calls = [];
    link.connected = true;
    link.tx = {
      properties: { writeWithoutResponse: true, write: true },
      writeValueWithoutResponse: async () => {
        calls.push("noResp");
        throw new Error("GATT");
      },
      writeValue: async () => void calls.push("plain")
    };
    ok((await rejects(link.sendAscii("04\r", { once: true }))) && calls.join() === "noResp", "فشل الإرسال لا يُتبع بمحاولة ثانية");
    calls.length = 0;
    await link.sendAscii("0100\r");
    await link.sendAscii("04\r", { once: true });
    ok(calls.join() === "noResp,plain,plain", "أمر المسح يُرسل بالطريقة التي نجحت في القراءة");
  }
}

module.exports = { runMechanicTests };
