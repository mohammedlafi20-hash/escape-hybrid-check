"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const DtcDb = require("../src/dtc-db.js");
const Engine = require("../src/diag-engine.js");
const Sensors = require("../src/sensors.js");
const Trips = require("../src/trip-recorder.js");
const Costs = require("../src/costs.js");
const { runMechanicTests } = require("./mechanic_tests.js");

function assertThrows(fn, msg) {
  let threw = false;
  try {
    fn();
  } catch (_) {
    threw = true;
  }
  assert.strictEqual(threw, true, msg);
}

async function main() {
  let checks = 0;
  const ok = (cond, msg) => {
    assert.ok(cond, msg);
    checks++;
  };

  // 1. حارس القراءة فقط
  for (const forbidden of ["04", "14FFFFFF", "2EF19000", "31010000", "ATMA", "ATWS", ""]) {
    assertThrows(() => Engine.checkCommand(forbidden), `يجب رفض الأمر: ${forbidden}`);
    checks++;
  }
  for (const allowed of ["0100", "020200", "03", "0600", "07", "0902", "0A", "1800FF00", "19020D", "224923", "ATZ", "ATD", "ATSH745", "ATCRA74D"]) {
    ok(Engine.checkCommand(allowed) === allowed, `يجب السماح بالأمر: ${allowed}`);
  }

  // 2. معادلات بطارية إسكيب 2007 الحقيقية (رد 25 ديسمبر + رد 30 ديسمبر على الآيفون)
  const mtDec25 = Engine.decodeModuleTemps([0x46, 0x44, 0x2a, 0x45]);
  ok(mtDec25.max === 30 && mtDec25.min === 28 && mtDec25.avg === 29, "إصلاح متوسط حرارة 25 ديسمبر");

  const mtDec30 = Engine.decodeModuleTemps([0x3d, 0x3a, 0x2b, 0x3c]);
  ok(mtDec30.max === 21 && mtDec30.min === 18 && mtDec30.avg === 20, "إصلاح متوسط حرارة 30 ديسمبر");

  ok(Math.abs(Engine.packVolts(0x2a85, true) - 332.18) < 0.1, "فولتية 25 ديسمبر 332.2V");
  ok(Math.abs(Engine.packVolts(0x2ebf, true) - 365.2) < 0.1, "فولتية 30 ديسمبر 365.2V");

  // 3. قاعدة بيانات الأعطال وإصلاحات Karaji 0.4
  ok(DtcDb.lookupDtc("P0457").known === true, "P0457 معروف في قاعدة البيانات");
  ok(DtcDb.lookupDtc("B1600").known === true, "B1600 معروف في قاعدة البيانات");
  ok(DtcDb.lookupDtc("P0A1F").explain.driveLevel === 4, "P0A1F وحده = لا تقُد السيارة (4)");
  ok(DtcDb.lookupDtc("P0AA7").explain.driveLevel === 4, "P0AA7 = لا تقُد السيارة (4)");

  // 4. فحص كامل على محاكي السيارة المسجلة (P0A1F, P1A0F, P1A10, P0AA7, B1600, P0457)
  const faultyLink = new Engine.SimEscape2007Link("faulty_escape2007");
  await faultyLink.connect();
  const elmFaulty = new Engine.Elm327Session(faultyLink);
  await elmFaulty.init("0");

  const scan1 = await Engine.performFullScan(elmFaulty, { includeMode06: true, includeFreezeFrame: true });
  const codesFound = new Set(scan1.analysis.distinctCodes);
  for (const expectedCode of ["P0A1F", "P1A0F", "P1A10", "P0AA7", "B1600", "P0457"]) {
    ok(codesFound.has(expectedCode), `يجب اكتشاف الكود ${expectedCode}`);
  }
  ok(!codesFound.has("P1000"), "P1000 معلومة جاهزية ولا يُعدّ عطلاً في الخلاصة");
  ok(scan1.analysis.worstLevel === 4, "الحكم الأعلى لسيارة فيها P0A1F/P0AA7 هو 4");
  ok(scan1.verdict.tone === "danger", "بطاقة الرئيسية حمراء للخطر");

  // التأكد أن البنود الأقل من 4 لا تعرض نصيحة قيادة متعارضة في صفحة «لا تقُد السيارة»
  for (const f of scan1.analysis.findings) {
    if (f.level < 4) {
      ok(f.drive === "", `البند الأخف (${f.title}) لا يجوز أن يعطي نصيحة قيادة مع وجود حكم لا تقُد`);
    }
  }

  // التأكد من ظهور تصحيح الوقود (+15.6%) في الخلاصة
  ok(
    scan1.analysis.findings.some((f) => f.title.includes("تصحيح وقود")),
    "يجب ظهور تنبيه تصحيح الوقود المرتفع على صفحة الفحص"
  );

  // التأكد من إسقاط 22A914 بعد رفضين
  await Engine.readHybridAndEngine(elmFaulty);
  ok(elmFaulty.refused22A914Count === 2, "يتوقف سؤال 22A914 بعد رفضين (7F 22 31)");

  // التأكد من إصلاح Mode 06 (عدم اعتبار 0..0 ناجحاً)
  const m06NotRun = scan1.mode06.find((m) => m.mid === 0x02);
  const m06Fail = scan1.mode06.find((m) => m.mid === 0x3a);
  ok(m06NotRun && m06NotRun.status === "not_run", "اختبار Mode 06 ذو النطاق 0..0 يُسجّل لم يُختبر بعد");
  ok(m06Fail && m06Fail.status === "fail", "اختبار Mode 06 لتسرب البخار 0x3A يُسجّل راسباً");

  // التأكد من حجب الشاصي في التقارير والردود الخام
  ok(scan1.mechanicReport.includes("******"), "رقم الشاصي محجوب جزئياً في التقرير");
  ok(scan1.rawCsv.includes("[VIN_REDACTED_FOR_PRIVACY]"), "البيانات الخام لأمر 0902 محجوبة");

  // 5. فحص سيارة سليمة + اختبار قاعدة عدم إخفاء التحذير المحفوظ + قاعدة القراءة الناقصة
  const healthyLink = new Engine.SimEscape2007Link("healthy");
  await healthyLink.connect();
  const elmHealthy = new Engine.Elm327Session(healthyLink);
  await elmHealthy.init("0");

  const scanClean = await Engine.performFullScan(elmHealthy);
  ok(scanClean.verdict.tone === "ok", "السيارة السليمة مكتملة القراءة تعطي ok");

  // لو وُجدت قراءة ناقصة (وحدة لم تُقرأ)، لا يجوز أبداً إظهار بطاقة خضراء ok
  const incompleteAnalysis = Engine.analyzeFindings([], scanClean.live, ["745"], {}, [], scanClean.readiness);
  const incompleteVerdict = Engine.buildHomeVerdict(true, incompleteAnalysis, []);
  ok(incompleteVerdict.tone === "warn", "القراءة الناقصة تعطي تحذيراً ولا تعطي أخضر أبداً");

  // لو مُسحت الأكواد وبقي تحذير خطير محفوظ بدون «تم إصلاحها»، تبقى البطاقة حمراء
  const savedWarn = [{ code: "P0A1F", level: 4, date: "30 ديسمبر", title: "P0A1F: عطل كمبيوتر البطارية" }];
  const withSavedAnalysis = Engine.analyzeFindings([], scanClean.live, [], {}, savedWarn, scanClean.readiness);
  const withSavedVerdict = Engine.buildHomeVerdict(true, withSavedAnalysis, savedWarn);
  ok(withSavedVerdict.tone === "danger" && withSavedAnalysis.worstLevel === 4, "التحذير المحفوظ لا يزول بمسح الأكواد");

  // 6. اختبارات شاشة الحساسات الحية (v0.3)
  const roundParked = await Sensors.readSensorsRound(elmFaulty);
  ok(roundParked.movingStopped === false, "تعمل قراءة الحساسات والسيارة واقفة");
  ok(Math.abs(roundParked.values.soc - 52.6) < 0.2, "قراءة شحن البطارية في الحساسات");
  ok(roundParked.values.mod_tavg === 20 && roundParked.values.batt_temp_spread === 3, "حرارة البطارية وفرقها في الحساسات");
  ok(roundParked.values.mect === 15, "حرارة MECS في الحساسات");
  ok(roundParked.values.p33 === 92, "الضغط الجوي في الحساسات");
  ok(Math.abs(roundParked.values.total_trim - 15.6) < 0.2, "مجموع تصحيح الوقود في الحساسات");
  ok(typeof roundParked.values.cold_temp_spread === "number", "حساب فرق حساسات الحرارة الستة");

  // اختبار التوقف الفوري للحساسات عند تحرك السيارة (> 2 كم/س)
  faultyLink.speedKmh = 18;
  const roundMoving = await Sensors.readSensorsRound(elmFaulty);
  ok(roundMoving.movingStopped === true && roundMoving.speedKmh === 18, "تتوقف قراءة الحساسات الحية فوراً عند الحركة");
  faultyLink.speedKmh = 0;

  // التحقق من خلو كتالوج الحساسات من أي معرّف خاص بتويوتا بريوس
  const allReqs = Sensors.SENSOR_GROUPS.flatMap((g) => g.sensors.map((s) => `${s.ecu}:${s.req}`)).join(" ");
  for (const priusToken of ["21C4", "21E1", "7B0", "7E2", "7E3"]) {
    ok(!allReqs.includes(priusToken), `يُمنع وجود معرّف بريوس ${priusToken} في حساسات فورد`);
  }

  // 7. اختبارات سجل المصاريف والوقود وتذكير الزيت (v0.4)
  // أ. الأرقام العربية المشرقية والفارسية ورفض الفاصلة الملتبسة (1,250)
  const arAmt = Costs.parseThousandths("١٥٫٢٥٠");
  ok(arAmt.ok && arAmt.value === 15250, "تحويل الأرقام العربية والفاصلة العشرية العربية بدقة الفلس");
  const faAmt = Costs.parseThousandths("۰.۷۵");
  ok(faAmt.ok && faAmt.value === 750, "تحويل الأرقام الفارسية بدقة الفلس");
  ok(Costs.parseThousandths("1,250").ok === false, "رفض الفاصلة الملتبسة 1,250 في الدينار الأردني");
  ok(Costs.parseThousandths("-5").ok === false, "رفض المبالغ السالبة");
  ok(Costs.parseThousandths("0", { allowZero: true }).value === 0, "قبول المبلغ 0 لغسيل مجاني");

  // ب. تذكير الزيت قبل أي إدخال: لا يفترض «مستحق» ولا يحسب من الصفر أبداً
  const ledger = Costs.createDefaultLedger();
  const emptyReport = Costs.analyzeLedger(ledger, { todayStr: "2026-12-30" });
  ok(
    emptyReport.oil.known === false && emptyReport.oil.due === false && emptyReport.oil.state === "ask_baseline",
    "تذكير الزيت قبل أي سجل يسأل عن آخر غيار ولا يظهر مستحقاً من الصفر"
  );

  // ج. المثال المرجعي الدقيق من car_costs_cto.md §4 مع قراءة عداد شاذة بالخطأ وفخ حذف التعبئة الجزئية
  const eStart = Costs.saveEntry(ledger, {
    type: "FUEL",
    when: "2026-12-18 09:00",
    amount: 27600,
    odo: 127186,
    odoUnit: "mi",
    litres: 30000,
    typed: "L",
    full: 1,
    note: "أول تفليلة | خط عمودي \\ وسطر\nثانٍ"
  });
  const ePartial = Costs.saveEntry(ledger, {
    type: "FUEL",
    when: "2026-12-27 14:00",
    amount: 9200,
    odo: null,
    odoUnit: "mi",
    litres: 10000,
    typed: "L",
    full: 0
  });
  // قراءة عداد فيها رقم زائد بالخطأ (1,271,860 بدل 127,400) يجب أن تُستبعد وحدها دون إفساد السلسلة
  const eBadOdo = Costs.saveEntry(ledger, {
    type: "WASH",
    when: "2026-12-29 11:00",
    amount: 3000,
    odo: 1271860,
    odoUnit: "mi"
  });
  const eFull2 = Costs.saveEntry(ledger, {
    type: "FUEL",
    when: "2027-01-02 10:00",
    amount: 26220,
    odo: 127560,
    odoUnit: "mi",
    litres: 28500,
    typed: "L",
    full: 1
  });
  Costs.saveEntry(ledger, {
    type: "FUEL",
    when: "2027-01-10 10:00",
    amount: 32200,
    odo: 127900,
    odoUnit: "mi",
    litres: 35000,
    typed: "L",
    full: 1,
    missed: 1
  });
  Costs.saveEntry(ledger, {
    type: "FUEL",
    when: "2027-01-19 10:00",
    amount: 30360,
    odo: 128220,
    odoUnit: "mi",
    litres: 33000,
    typed: "L",
    full: 1
  });

  const rep1 = Costs.analyzeLedger(ledger, { todayStr: "2027-01-20" });
  ok(!rep1.fittingOdoIds.has(eBadOdo.id), "استبعاد قراءة العداد الشاذة (1271860) وحدها من سلسلة المسافة");
  ok(rep1.fittingOdoIds.has(eStart.id) && rep1.fittingOdoIds.has(eFull2.id), "بقاء القراءات الصحيحة حول القراءة الشاذة");
  // المجموع المالي يشمل حتى السجل ذا العداد الشاذ
  ok(rep1.totals.totalFilsJod === 27600 + 9200 + 3000 + 26220 + 32200 + 30360, "المال يُجمع بدقة الفلس دون ضياع");
  // كم/لتر: (374 + 320) ميل = 1116.8847 كم / (38.5 + 33.0 = 71.5) لتر = 15.62 كم/لتر
  ok(rep1.fuel.validStretches.length === 2, "فترتان صالحتان واستبعاد فترة نقص التعبئة");
  ok(Math.abs(rep1.fuel.avgKmPerL - 15.62) < 0.05, "متوسط كم/لتر يساوي مجموع الكم على مجموع اللترات (15.6)");
  ok(rep1.totals.filsPerKm !== null && rep1.totals.spanKm > 1600, "حساب التكلفة لكل كم بعد تجاوز 500 كم");

  // د. فخ حذف التعبئة الجزئية («هل تمت هذه التعبئة فعلاً؟» نعم -> توسم التالية بـ missed ولا تعطي 21.1 كم/لتر كاذبة)
  const undoTok = Costs.softDeleteEntry(ledger, ePartial.id, { didFillHappen: true });
  const repAfterTrap = Costs.analyzeLedger(ledger, { todayStr: "2027-01-20" });
  ok(
    repAfterTrap.fuel.fuelResultsById[eFull2.id].kind === "reset",
    "حذف تعبئة تمت فعلاً يوسم التفليلة التالية بنقص تعبئة ويمنع حساب 21.1 كم/لتر كاذبة"
  );
  // التراجع عن الحذف يعيد السجل ويعيد التفليلة التالية لحالتها الأصلية
  Costs.undoSoftDelete(ledger, undoTok);
  const repAfterUndo = Costs.analyzeLedger(ledger, { todayStr: "2027-01-20" });
  ok(repAfterUndo.fuel.validStretches.length === 2, "التراجع عن الحذف يعيد حساب الفترتين كما كانتا");

  // هـ. تذكير الزيت بعد تسجيل غيار زيت (8,000 كم أو 6 أشهر)
  Costs.saveEntry(ledger, {
    type: "OIL",
    when: "2026-12-18 12:00",
    amount: 28000,
    odo: 127186,
    odoUnit: "mi",
    what: "زيت 5W-20 وفلتر أصلي"
  });
  const repOilOk = Costs.analyzeLedger(ledger, { todayStr: "2027-01-20" });
  ok(repOilOk.oil.known === true && repOilOk.oil.due === false, "تذكير الزيت يعمل بعد تسجيل غيار الزيت");
  const repOilDueByDate = Costs.analyzeLedger(ledger, { todayStr: "2027-06-25" });
  ok(repOilDueByDate.oil.due === true, "يستحق غيار الزيت بعد مرور 6 أشهر");

  // و. تنسيق #HDCOSTS|1 وتهريب المحارف والدمج الآمن (المحذوف يبقى محذوفاً)
  const txtExport = Costs.serializeHdCostsText(ledger);
  ok(txtExport.startsWith("#HDCOSTS|1\n") && txtExport.includes("END|7"), "تصدير ملف #HDCOSTS|1 مع سطر END الصحيح");
  const reparsed = Costs.parseHdCostsText(txtExport);
  ok(reparsed.incompleteEnd === false && reparsed.damagedCount === 0, "قراءة ملف #HDCOSTS|1 بدون أخطاء");
  const restoredFirst = reparsed.ledger.entries.find((x) => x.id === eStart.id);
  ok(
    restoredFirst.note === "أول تفليلة | خط عمودي \\ وسطر\nثانٍ",
    "استعادة المحارف المهربة (| و \\ والسطر الجديد) كما هي تماماً"
  );

  // لو حُذف سجل محلياً ثم دُمجت نسخة احتياطية قديمة تحتوي نفس السجل غير محذوف، يبقى محذوفاً
  Costs.softDeleteEntry(ledger, eBadOdo.id, { didFillHappen: false });
  const mergedRes = Costs.mergeLedgers(ledger, reparsed.ledger);
  const afterMergeBad = mergedRes.ledger.entries.find((x) => x.id === eBadOdo.id);
  ok(afterMergeBad.deleted > 0, "دمج نسخة قديمة لا يعيد إحياء سجل حذفه المالك");

  // 8. اختبارات تسجيل الرحلة أثناء السير والتشخيص الحركي تحت الحمل (v0.5)
  // أ. اختبار خيار المرافق (allowMoving: true) في شاشة الحساسات أثناء الحركة
  faultyLink.delayMs = 0;
  faultyLink.speedKmh = 64; // ~40 mph
  const roundPassenger = await Sensors.readSensorsRound(elmFaulty, { allowMoving: true });
  ok(roundPassenger.movingStopped === false && roundPassenger.speedKmh === 64, "وضع المرافق يسمح بقراءة الحساسات أثناء الحركة");
  faultyLink.speedKmh = 0;

  // ب. رحلة قيادة تحت الحمل تكشف تباعد مجموعات البطارية (1.95V) وهبوط حد التفريغ (4A) وسخونة MECS (70C) وبقاء المحرك بارداً (<70C بعد 9 دقائق) وظهور كود جديد مؤكد مرتين
  const tripLink = new Engine.SimEscape2007Link("faulty_escape2007");
  tripLink.delayMs = 0;
  await tripLink.connect();
  const elmTrip = new Engine.Elm327Session(tripLink);
  await elmTrip.init("0");

  let fakeNowMs = 1700000000000;
  tripLink.speedKmh = 72; // ~44.7 mph
  tripLink.simOverrides = {
    rpm: 2100,
    loadPct: 62,
    mafGs: 18.5,
    ectC: 62, // يبقى بارداً تحت 70C رغم الدوران 9 دقائق -> كشف الثيرموستات!
    modDeltaV: 0.25,
    disLimA: 52,
    mectC: 44,
    modTempsHex: "62491146422B44" // 30 / 28 / 26 C (دافئة > 25C حتى لا يُعد خفض التيار بسبب البرودة)
  };

  const tripSess = new Trips.TripSession(elmTrip, {
    note: "اختبار طلوع تحت الحمل",
    codeEverySec: 120,
    samplePauseMs: 0,
    maxSamples: 22,
    nowFn: () => fakeNowMs,
    onUpdate: (upd) => {
      // كل عينة تقدم الزمن 25 ثانية (22 عينة = 525 ثانية > 8 دقائق دوران محرك)
      fakeNowMs += 25 * 1000;
      if (upd.samplesCount === 4) {
        tripSess.addMarker("شعرت بضعف عزم في الطلوع");
        // قفزة تباعد مجموعات البطارية إلى 1.95V وهبوط التفريغ إلى 4A وسخونة MECS إلى 70C وظهور كود جديد على 7E1 (P0A7E)
        tripLink.simOverrides.modDeltaV = 1.95;
        tripLink.simOverrides.disLimA = 4.0;
        tripLink.simOverrides.mectC = 70;
        tripLink.simOverrides.extra7E1OwnHex = "58010A7E60";
      }
    }
  });

  const completedTrip = await tripSess.run();
  ok(completedTrip.samplesCount === 22, "اكتمال تسجيل 22 عينة أثناء السير");
  ok(completedTrip.distanceMi > 5 && completedTrip.engineKmPerL > 8, "حساب المسافة بالميل واستهلاك المحرك للوقود MPG/كم-لتر");
  ok(completedTrip.markersCount === 1, "تسجيل علامة السائق اللحظية أثناء الرحلة");
  ok(
    completedTrip.loadWarnings.some((w) => w.includes("1.95")),
    "كشف تباعد مجموعات البطارية تحت الحمل (1.95 فولت)"
  );
  ok(
    completedTrip.loadWarnings.some((w) => w.includes("4.0 أمبير")),
    "كشف خفض كمبيوتر البطارية لحد تيار التفريغ تحت الحمل"
  );
  ok(
    completedTrip.urgentFindings.some((u) => u.includes("MECS") && u.includes("70")),
    "كشف تجاوز حرارة تبريد إلكترونيات الهايبرد MECS لحد 65°C"
  );
  ok(
    completedTrip.persistentHeatWarnings.some((h) => h.code === "TRIP_MECS_65C"),
    "حفظ تحذير سخونة MECS ضمن التحذيرات الدائمة للهاتف"
  );
  ok(
    completedTrip.loadWarnings.some((w) => w.includes("الثيرموستات")),
    "كشف بقاء المحرك بارداً تحت 70°C بعد أكثر من 8 دقائق دوران (إصلاح Karaji #3)"
  );
  ok(
    completedTrip.events.some((ev) => ev.type === "code_new" && ev.detail.includes("P0A7E")),
    "اكتشاف الكود الجديد الظاهر أثناء السير بعد التأكيد المزدوج"
  );
  ok(completedTrip.dataCsv.includes("Vehicle speed (mph)"), "تضمين السرعة بالميل في ملف CSV المصدّر");

  // ج. اختبار رحلة لبطارية متوازنة تحت الحمل (< 0.30V) لتمييز عطل دائرة العزل عن ضعف الخلايا + اختبار الضغطة الثانية للإيقاف الفوري
  const balancedLink = new Engine.SimEscape2007Link("faulty_escape2007");
  balancedLink.delayMs = 0;
  balancedLink.speedKmh = 60;
  balancedLink.simOverrides = { modDeltaV: 0.15, disLimA: 56, mectC: 36, ectC: 84 };
  await balancedLink.connect();
  const elmBal = new Engine.Elm327Session(balancedLink);
  await elmBal.init("0");

  let tBal = 1700001000000;
  const balSess = new Trips.TripSession(elmBal, {
    samplePauseMs: 0,
    maxSamples: 5,
    nowFn: () => tBal,
    onUpdate: (upd) => {
      tBal += 15000;
      if (upd.samplesCount === 5) {
        // محاكاة ضغط المستخدم مرتين للإيقاف الفوري (إصلاح Karaji #6)
        balSess.requestStop();
        balSess.requestStop();
      }
    }
  });
  const balTrip = await balSess.run();
  ok(
    balTrip.plainFacts.some((f) => f.includes("متقاربة الجهد") && f.includes("0.15")),
    "تمييز تماسك مجموعات البطارية تحت الحمل وترجيح حصر العطل في دائرة العزل"
  );
  ok(
    balTrip.endCodesNote.includes("إيقاف فوري"),
    "تدوين سبب عدم قراءة أكواد النهاية عند الإيقاف الفوري المزدوج (إصلاح Karaji #6)"
  );

  // د. اختبار اكتشاف الفحص الحقيقي يوم 31 ديسمبر: بايت الحشو 0xFF على 7E0 مقابل 0x20/0x60 على 745
  ok(Engine.presentNowStatus(0xff) === false, "بايت الحشو 0xFF في خدمة 1800FF00 على 7E0 لا يُعدّ حاضراً اللحظة");
  ok(Engine.presentNowStatus(0x60) === true, "بايت 0x60 على 745 يُعدّ حاضراً اللحظة");
  ok(Engine.presentNowStatus(0x20) === false, "بايت 0x20 على 745 يُعدّ مخزناً سابقاً وغير حاضر اللحظة");

  const realDec31Entries = [
    { addr: "7E0", code: "P0A1F", status: 0xff, info: DtcDb.lookupDtc("P0A1F") },
    { addr: "7E0", code: "P1A10", status: 0xff, info: DtcDb.lookupDtc("P1A10") },
    { addr: "7E0", code: "B1600", status: 0xff, info: DtcDb.lookupDtc("B1600") },
    { addr: "7E0", code: "P0457", status: 0xff, info: DtcDb.lookupDtc("P0457") },
    { addr: "745", code: "P0A7D", status: 0x20, info: DtcDb.lookupDtc("P0A7D") },
    { addr: "745", code: "P0A1F", status: 0x20, info: DtcDb.lookupDtc("P0A1F") },
    { addr: "745", code: "P0AA7", status: 0x60, info: DtcDb.lookupDtc("P0AA7") }
  ];
  const realDec31Analysis = Engine.analyzeFindings(realDec31Entries, scanClean.live, [], {}, [], scanClean.readiness);
  const fP0A1F = realDec31Analysis.findings.find((f) => f.title.startsWith("P0A1F"));
  const fP0AA7 = realDec31Analysis.findings.find((f) => f.title.startsWith("P0AA7"));
  const fP1A10 = realDec31Analysis.findings.find((f) => f.title.startsWith("P1A10"));
  ok(fP0A1F && fP0A1F.why.includes("مخزن من قبل وغير حاضر"), "تغليب حالة 745 الحقيقية (0x20 مخزن سابقاً) للكود P0A1F على حشو 7E0 (0xFF)");
  ok(fP0AA7 && fP0AA7.why.includes("العطل حاضر في هذه اللحظة"), "بقاء P0AA7-60 حاضراً في هذه اللحظة");
  ok(fP1A10 && !fP1A10.why.includes("العطل حاضر في هذه اللحظة"), "عدم الادعاء بأن P1A10-FF حاضر اللحظة والبطارية تعمل");

  // وضع الميكانيكي المقفل وسجل التدقيق (v0.6)
  await runMechanicTests(ok);

  // 9. فحص خلو جميع ملفات المشروع من الرموز التعبيرية (الإيموجي) ومن رقم الشاصي الخاص
  const rootDir = path.resolve(__dirname, "..");
  const filesToCheck = [
    "index.html",
    "index.css",
    "app.js",
    "CLAUDE.md",
    "README.md",
    "src/dtc-db.js",
    "src/diag-engine.js",
    "src/sensors.js",
    "src/trip-recorder.js",
    "src/costs.js",
    "src/mechanic-mode.js",
    "tests/run_tests.js",
    "tests/mechanic_tests.js"
  ];
  const emojiRe = /\p{Extended_Pictographic}/u;
  const privateSuffix = "KB70" + "716";
  for (const rel of filesToCheck) {
    const content = fs.readFileSync(path.join(rootDir, rel), "utf8");
    ok(!emojiRe.test(content), `الملف ${rel} يجب أن يخلو تماماً من الرموز التعبيرية`);
    ok(!content.includes(privateSuffix), `الملف ${rel} يجب ألا يحتوي على رقم الشاصي الخاص`);
  }

  // 10. تطابق معرّفات DOM وكسر الكاش مع رقم الإصدار
  const html = fs.readFileSync(path.join(rootDir, "index.html"), "utf8");
  const appSrc = fs.readFileSync(path.join(rootDir, "app.js"), "utf8");
  const htmlIds = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  ok(new Set(htmlIds).size === htmlIds.length, "لا يتكرر أي معرّف في index.html");
  const usedIds = new Set([...appSrc.matchAll(/\bel\("([^"]+)"\)/g)].map((m) => m[1]));
  const missingIds = [...usedIds].filter((id) => !htmlIds.includes(id));
  ok(missingIds.length === 0, `معرّفات يستعملها app.js وليست في index.html: ${missingIds.join(", ")}`);
  const versions = [...html.matchAll(/\.(?:css|js)\?v=([\d.]+)"/g)].map((m) => m[1]);
  ok(versions.length === 8 && versions.every((v) => v === Engine.APP_VERSION), "كسر الكاش في كل ملف يطابق APP_VERSION");

  console.log(`DOM IDs: ${htmlIds.length}`);
  console.log(`ALL ${checks} CHECKS PASSED (0 failed)`);
}

main().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
