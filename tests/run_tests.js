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
    maxSamples: 45,
    nowFn: () => fakeNowMs,
    onUpdate: (upd) => {
      // كل عينة تقدم الزمن 12 ثانية (45 عينة = 528 ثانية > 8 دقائق دوران محرك)
      fakeNowMs += 12 * 1000;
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
  ok(completedTrip.samplesCount === 45, "اكتمال تسجيل 45 عينة أثناء السير");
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

  // ج. اختبار رحلة لبطارية متوازنة تحت الحمل (< 0.30V) قصيرة لا تكفي لتبرئة الخلايا + اختبار الضغطة الثانية للإيقاف الفوري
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
    "ذكر تقارب جهد المجموعات في الرحلة"
  );
  ok(
    balTrip.plainFacts.some((f) => f.includes("متقاربة الجهد") && f.includes("لا تثبت سلامة الخلايا") && f.includes("الرحلة قصيرة")) &&
      balTrip.plainFacts.some((f) => f.includes("MECS") && f.includes("فحص غير حاسم للمضخة")),
    "رحلة قصيرة لا تبرّئ الخلايا ولا المضخة"
  );
  {
    // رحلات مصنوعة بعينات صريحة: كل عينة 10 ثوان
    const base = { rpm: 1500, speed_kmh: 50, load: 40, stft: 0, ltft: 0, maf: 10, ect: 85, aux_v: 14.2, mect: 30, soc: 53, pack_v: 330, mod_delta: 0.1, mod_tmin: 30, mod_tmax: 32, chg_lim: 60, dis_lim: 60 };
    const trip = (list, extra = {}) => {
      const samples = list.map((x, i) => {
        const v = Object.assign({ lambda: null }, base, x);
        v.speed_mph = v.speed_kmh / 1.609344;
        v.total_trim = v.stft + v.ltft;
        return { n: i + 1, t: i * 10, clock: "00:00:00", values: v };
      });
      const sec = samples.length * 10;
      return Trips.buildCompletedTripRecord(Object.assign({
        startedIso: "-", endedIso: "-", durationSec: sec, car: { summary: "", maskedVin: "" }, note: "",
        watchParked: false, samples, events: [], markersCount: 0, distanceKm: (sec * 50) / 3600, engineFuelLitres: 0,
        usedIdealLambda: true, engineRunSeconds: sec, startCodesResult: null, endCodesResult: null, endCodesNote: "", rawCsv: ""
      }, extra));
    };
    const rep = (n, x = {}) => Array.from({ length: n }, () => x);
    const warned = (t, w) => t.loadWarnings.concat(t.urgentFindings).some((x) => x.includes(w));
    const fact = (t, w) => t.plainFacts.some((x) => x.includes(w));
    const idle = { speed_kmh: 0, rpm: 1100, load: 83, maf: 5, stft: 8, ltft: 15 };

    // فقر الوقود: الحمل الحقيقي بالهواء أو الدوران، لا بنسبة الحمل
    const parked = trip(rep(10, idle));
    ok(warned(parked, "فلا يُميَّز السبب") && !warned(parked, "يُرجَّح اتساخ"), "حمل 83% والمحرك خامل لا يتهم MAF ولا ضغط الوقود");
    const vac = trip(rep(12, idle).concat(rep(4, { maf: 20, stft: -5, ltft: 3 })));
    ok(warned(vac, "يرجّح تسرّب هواء") && !warned(vac, "لم يعد إلى الطبيعي"), "فقر عند الخمول يزول تحت الحمل: يرجّح تسرّب هواء");
    ok(warned(trip(rep(12, idle).concat(rep(4, { maf: 30, stft: -8.6, ltft: 9.4 }))), "لم يعد إلى الطبيعي"), "هبوط المجموع بالقصير وحده لا يُعدّ زوالاً للفقر");
    ok(warned(trip(rep(12, idle).concat(rep(4, { rpm: 3000, stft: 5, ltft: 15 }))), "يُرجَّح اتساخ حساس الهواء MAF"), "فقر باقٍ تحت الحمل يرجّح MAF أو ضغط الوقود");

    // الثيرموستات والمضخة
    const cold = trip(rep(66, { speed_kmh: 0, ect: 62 }), { distanceKm: 0 });
    ok(!warned(cold, "يُشتبه ببقاء بلف") && fact(cold, "لا يُحكم بها على بلف الحرارة"), "الوقوف 11 دقيقة لا يتهم الثيرموستات");
    ok(warned(trip(rep(66, { ect: 62 })), "يُشتبه ببقاء بلف"), "سير 11 دقيقة دون 70°C يتهم الثيرموستات");
    ok(fact(cold, "فحص غير حاسم للمضخة"), "الوقوف لا يحكم على المضخة");
    const long = trip(rep(100));
    ok(fact(long, "لم تظهر سخونة") && !fact(long, "غير حاسم") && fact(long, "لا يثبت وحده أن المضخة تعمل"), "رحلة طويلة: لم تظهر سخونة، ولا يُقال إن المضخة سليمة");

    // الدعسة والمطلوبة والفعلية، والوضع السريع (v0.6.4)
    {
      const session = async (overrides, opts) => {
        const link = new Engine.SimEscape2007Link("issues");
        link.speedKmh = 40;
        link.simOverrides = overrides;
        await link.connect();
        const elm = new Engine.Elm327Session(link);
        await elm.init();
        link.sent.length = 0;
        const s = new Trips.TripSession(elm, Object.assign({ samplePauseMs: 0, codeEverySec: 0, maxSamples: 3 }, opts));
        return { rec: await s.run(), samples: s.samples, sent: link.sent, elm, link };
      };
      const full = await session({ pedalPct: 60, throttleCmdPct: 20, throttlePct: 0 }, {});
      const fv = full.samples[0].values;
      ok(Math.round(fv.pedal) === 60 && Math.round(fv.pedal_e) === 60 && Math.round(fv.throttle_cmd) === 20 && fv.throttle === 0, "الدعسة والمطلوبة والفعلية تُقرأ، والصفر قراءة صحيحة");
      ok(/Accelerator pedal D \(%\),Accelerator pedal E \(%\),Commanded throttle \(%\),Throttle \(%\)/.test(full.rec.dataCsv), "أعمدة الدعسة والمطلوبة في CSV");
      ok(/أدنى حد تفريغ: .*الدعسة 60\.0 %.*المطلوبة 20\.0 %.*الفعلية 0\.0 %/.test(full.rec.reportText) && !full.rec.loadWarnings.some((x) => x.includes("ثروتل")), "اللحظات المهمة تعرض الثلاثة بلا حكم");

      const none = await session({ noThrottlePids: true }, {});
      ok(none.samples[0].values.pedal === null && /المطلوبة \(%\): غير مدعوم/.test(none.rec.reportText) && none.sent.filter((x) => x.cmd === "014C").length === 1, "غير المدعوم يُسأل مرة ويُكتب غير مدعوم لا صفراً");

      const fast = await session({ modDeltaV: 0.1, disLimA: 5 }, { fast: true, codeEverySec: undefined });
      const keys = Object.keys(fast.samples[1].values).filter((k) => fast.samples[1].values[k] !== null).sort().join();
      ok(keys === "dis_lim,mod_delta,pack_v,pedal,rpm,speed_kmh,speed_mph,throttle,throttle_cmd", "الوضع السريع يقرأ المطلوب وحده");
      const reads = (r) => r.sent.filter((x) => x.cmd === "22A911").length;
      ok(reads(fast) === 5 && fast.rec.events.filter((e) => e.type === "full_reading" && e.nearValues.includes("شحن البطارية")).length === 2, "قراءة كاملة قبل التسجيل السريع وبعده");
      ok(warned(fast.rec, "فلا يُعرف أتفسّره برودة") && !fact(fast.rec, "75°C") && fact(fast.rec, "خلوّ التقرير منها ليس سلامة"), "الوضع السريع لا يحكم بما لم يقرأ");
      ok(/أدنى 12V: لم يُطلب في الوضع السريع/.test(fast.rec.reportText) && /تسجيل سريع/.test(fast.rec.reportText), "التقرير يذكر الوضع السريع وما لم يُطلب");
      ok(fast.sent.concat(full.sent).every((x) => x.cmd.startsWith("AT") || Engine.checkCommand(x.cmd) === x.cmd), "كل الطلبات قراءة فقط");

      const parkedCheck = await session({}, {});
      parkedCheck.link.speedKmh = 0;
      let n = 0;
      const realQuery = parkedCheck.elm.query.bind(parkedCheck.elm);
      parkedCheck.elm.query = (req, ms) => {
        if (req === "0149") parkedCheck.link.simOverrides.pedalPct = n++ % 2 ? 80 : 15;
        return realQuery(req, ms);
      };
      const good = Trips.throttleCheckText(await Trips.checkThrottleReadings(parkedCheck.elm, { maxRounds: 3 }));
      ok(/دعسة البنزين: تجيب، من 14\.9% إلى 80\.0%/.test(good) && /المطلوبة: تجيب/.test(good), "الفحص واقفاً يبيّن أن القراءة تتبع القدم");
      parkedCheck.link.simOverrides = { noThrottlePids: true };
      parkedCheck.elm.query = realQuery;
      ok(/دعسة البنزين: غير مدعومة/.test(Trips.throttleCheckText(await Trips.checkThrottleReadings(parkedCheck.elm, { maxRounds: 3 }))), "الفحص يذكر غير المدعوم");
      for (const [set, msg] of [[() => (parkedCheck.link.speedKmh = 20), "تتحرك"], [() => (parkedCheck.link.simOverrides = { speedReply: "NO DATA" }), "السرعة غير مقروءة"]]) {
        set();
        const err = await Trips.checkThrottleReadings(parkedCheck.elm, { maxRounds: 1 }).then(() => "", (e) => e.message);
        ok(err.includes(msg), `فحص الدعسة يُمنع: ${msg}`);
      }
      const at = (pedal, throttle) => ({ pedal, throttle, throttle_cmd: 12, dis_lim: 60 });
      ok(/القدم مرفوعة \(تقديراً\): الثانية 20 .*الفعلية 45\.0 %/.test(trip([at(15, 12), at(70, 60), at(16, 45)]).reportText), "يُبرز ثروتلاً مفتوحاً والقدم مرفوعة");
    }

    // فجوات التسجيل: لا تُحسب فيها مسافة ولا وقود، وتُكتب في التقرير
    {
      const withGap = (extra) =>
        Trips.buildCompletedTripRecord(Object.assign({
          startedIso: "-", endedIso: "-", durationSec: 49, car: { summary: "", maskedVin: "" }, note: "", watchParked: false,
          samples: [0, 3, 6, 46, 49].map((t, i) => ({
            n: i + 1, t, clock: "00:00:00", values: Object.assign({}, base, { lambda: null, speed_mph: 31, total_trim: 0 })
          })),
          events: [], markersCount: 0, distanceKm: 0.1, engineFuelLitres: 0, usedIdealLambda: true, engineRunSeconds: 9,
          startCodesResult: null, endCodesResult: null, endCodesNote: "", rawCsv: ""
        }, extra));
      const one = withGap({});
      ok(warned(one, "انقطعت القراءات 40 ثانية من 49 في فجوة واحدة (من الثانية 6 إلى 46)"), "الفجوة تُكتب في التقرير بوقتها");
      ok(fact(one, "والمسافة 0.13 كم"), "مسافة الفجوة لا تُحسب (9 ثوان على 50 كم/س)");
      ok(one.reportText.includes("خارج الفجوات"), "المسافة توصف بأنها خارج الفجوات");
      ok(warned(withGap({ loopEndSec: 80 }), "فجوات"), "فجوة في آخر عينة تُكشف أيضاً");
      ok(!warned(long, "انقطعت القراءات"), "لا فجوة في تسجيل متصل");
    }

    // 12 فولت
    ok(!warned(trip(rep(5).concat(rep(2, { aux_v: 12.4 }), rep(5))), "12V"), "هبطة 12V عابرة في عينتين لا تنبّه");
    ok(trip(rep(5).concat(rep(3, { aux_v: 12.9 }))).loadWarnings.some((x) => x.includes("12.90")), "12.9V في ثلاث عينات متتالية: تنبيه");
    ok(trip(rep(5).concat(rep(3, { aux_v: 12.42 }))).urgentFindings.some((x) => x.includes("12.42")), "12.42V في ثلاث عينات متتالية: تنبيه شديد");
    ok(!warned(trip(rep(6, { aux_v: 12.4, rpm: 0, speed_kmh: 0 })), "12V"), "12.4V والسويتش على ON قبل التشغيل لا تنبّه");

    // حد الشحن وجهد الحزمة
    const chg = trip(rep(5).concat([{ chg_lim: 7, mod_tmin: 12 }]));
    ok(fact(chg, "حد تيار الشحن المسموح إلى 7.0") && fact(chg, "ولا يُجزم به"), "حد شحن 7A مع البرودة: محتمل لا طبيعي");
    ok(warned(trip(rep(5).concat([{ chg_lim: 7 }])), "حد تيار الشحن"), "حد شحن 7A بلا برودة ولا امتلاء: تنبيه");
    const swing = trip(rep(5).concat([{ pack_v: 278.2, maf: 30 }, { pack_v: 382.2 }]));
    ok(fact(swing, "بين 278.2 و382.2") && fact(swing, "بغير قياس التيار") && swing.loadWarnings.length === 0, "مدى الجهد يُعرض بلا حكم على الخلايا");

    // الإحماء، وتوقيت الذرى، وLambda
    const warmup = trip(rep(30, { ect: 60 }).concat(rep(30)));
    ok(fact(warmup, "قبل بلوغ المحرك 75°C: دار المحرك في 30 من 30") && fact(warmup, "بعد بلوغ المحرك 75°C: دار المحرك في 30 من 30"), "أرقام الإحماء منفصلة وغير محذوفة");
    ok(/أدنى جهد للهايبرد: 278\.2 V عند الثانية 50 .*MAF 30\.00/.test(swing.reportText), "التقرير يذكر توقيت الذروة وظروفها");
    ok(/Lambda\): غير مقروء/.test(swing.reportText) && /Lambda\): غير مدعوم/.test(trip(rep(3), { lambdaSupported: false }).reportText), "Lambda غير مدعوم يُميَّز من غير مقروء");
  }
  {
    // الصفر من كمبيوتر المحرك قراءة لا رد فارغ، وتنبيه 12V فوري أثناء التسجيل
    const link = new Engine.SimEscape2007Link("faulty_escape2007");
    link.delayMs = 0;
    link.speedKmh = 40;
    await link.connect();
    const elm = new Engine.Elm327Session(link);
    await elm.init("0");
    link.simOverrides = { rpm: 0 };
    ok((await Trips.readOneTripSample(elm, new Set([0x0c]), 0, 1)).values.rpm === 0, "دوران 0 في وضع الكهرباء يُقرأ صفراً لا «غير مقروء»");
    link.simOverrides = { auxV: 12.5 };
    let now = 1700002000000;
    const rec = await new Trips.TripSession(elm, { samplePauseMs: 0, maxSamples: 6, nowFn: () => now, onUpdate: () => (now += 4000) }).run();
    ok(rec.events.filter((e) => e.type === "aux_low").length === 1, "تنبيه 12V يقع أثناء التسجيل مرة واحدة");
  }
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
  {
    const res = Engine.analyzeFindings([{ addr: "7E0", code: "P1A0C", status: 0xff, info: DtcDb.lookupDtc("P1A0C") }], scanClean.live, [], {}, [], scanClean.readiness);
    const f = res.findings.find((x) => x.title.startsWith("P1A0C"));
    ok(f && f.level === 4 && f.drive.includes("لا تقُد") && f.why.includes("لا يُعرف") && !f.why.includes("حاضر في هذه اللحظة"), "P1A0C: شرح ومستوى 4 كما في المرجع، ولا يُدّعى حضوره");
    ok(DtcDb.combinedCodeAdvice(["P1A0C"]).some((x) => x.includes("السبب الأصلي")), "P1A0C نتيجة حماية لا قطعة تالفة");
  }
  ok(fP0AA7 && fP0AA7.why.includes("العطل حاضر في هذه اللحظة"), "بقاء P0AA7-60 حاضراً في هذه اللحظة");
  ok(fP1A10 && !fP1A10.why.includes("العطل حاضر في هذه اللحظة"), "عدم الادعاء بأن P1A10-FF حاضر اللحظة والبطارية تعمل");
  ok(fP1A10.why.includes("لا يُعرف") && fP1A10.title.includes("سجّل"), "P1A10-FF: سُجّل، ولا يُعرف أحاضر هو");
  ok(
    Engine.codeStateArabic({ status: 0x60 }) === "حاضر الآن" &&
      Engine.codeStateArabic({ status: 0x20 }).includes("غير حاضر") &&
      Engine.codeStateArabic({ status: 0xff, labels: ["stored"] }).includes("لا يُعرف"),
    "غياب «المعلّق» لا يُعدّ دليلاً على قدم الكود"
  );

  // إبقاء الشاشة مضاءة: التجديد بعد الإسقاط، والرفض الظاهر، وفحص الشاشة
  {
    const { METHOD_KEY, createKeepAwake } = require("../src/keep-awake.js");
    const env = ({ refuse = false, bluefy = false, noLock = false } = {}) => {
      const doc = new EventTarget();
      doc.visibilityState = "visible";
      const e = { doc, refuse, locks: [], dim: [], map: new Map(), now: 0 };
      e.show = (state) => {
        doc.visibilityState = state;
        if (state === "hidden") for (const l of e.locks) if (!l.released) l.drop();
        doc.dispatchEvent(new Event("visibilitychange"));
      };
      const nav = {};
      if (!noLock) {
        nav.wakeLock = {
          request: async () => {
            if (e.refuse) throw new Error("NotAllowedError");
            const s = new EventTarget();
            s.released = false;
            s.drop = () => {
              s.released = true;
              s.dispatchEvent(new Event("release"));
            };
            s.release = async () => s.drop();
            e.locks.push(s);
            return s;
          }
        };
      }
      // وعد لا يكتمل: لا يجوز أن يوقف بدء الرحلة
      if (bluefy) nav.bluetooth = { setScreenDimEnabled: (v) => (e.dim.push(v), new Promise(() => {})) };
      e.keep = createKeepAwake({
        nav, doc, nowFn: () => e.now,
        storage: { getItem: (k) => (e.map.has(k) ? e.map.get(k) : null), setItem: (k, v) => e.map.set(k, v) }
      });
      return e;
    };
    const settle = () => new Promise((r) => setTimeout(r, 0));

    const a = env();
    await a.keep.on();
    a.show("hidden");
    ok(a.keep.status() !== "held", "إسقاط النظام للطلب يُعرف ولا يُظن قائماً");
    a.show("visible");
    await settle();
    ok(a.keep.status() === "held" && a.locks.length === 2, "العودة إلى الصفحة تجدد الطلب");
    await a.keep.on();
    ok(a.locks.length === 2, "لا طلب ثانياً والأول قائم");
    await a.keep.off();
    a.show("visible");
    await settle();
    ok(a.keep.status() === "off" && a.locks.every((l) => l.released) && a.locks.length === 2, "بعد انتهاء الرحلة يُترك الطلب ولا يُجدد");

    const b = env({ refuse: true });
    await b.keep.on();
    ok(b.keep.status() === "refused", "الرفض ظاهر لا صامت");
    b.refuse = false;
    b.doc.dispatchEvent(new Event("click"));
    await settle();
    ok(b.keep.status() === "held", "اللمسة التالية تعيد الطلب بعد الرفض");

    const c = env({ noLock: true, bluefy: true });
    await c.keep.on();
    ok(c.keep.status() === "tried" && c.dim.join() === "true", "أمر Bluefy يُرسل ولا يُدّعى أثره، ولا يُنتظر رده");
    await c.keep.off();
    const t = c.keep.runTest({ seconds: 75 });
    c.show("hidden");
    const res = await t;
    ok(!res.stayedOn && res.switched && c.map.get(METHOD_KEY) === "false", "انطفاء الشاشة في الفحص يبدّل طريقة Bluefy");
    c.show("visible");
    c.dim.length = 0;
    await c.keep.on();
    ok(c.dim.join() === "false", "الطريقة المبدّلة محفوظة وتُستعمل بعدها");
  }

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
    "src/keep-awake.js",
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
  ok(versions.length === 9 && versions.every((v) => v === Engine.APP_VERSION), "كسر الكاش في كل ملف يطابق APP_VERSION");

  console.log(`DOM IDs: ${htmlIds.length}`);
  console.log(`ALL ${checks} CHECKS PASSED (0 failed)`);
}

main().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
