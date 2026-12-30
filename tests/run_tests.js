"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const DtcDb = require("../src/dtc-db.js");
const Engine = require("../src/diag-engine.js");
const Sensors = require("../src/sensors.js");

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

  // 7. فحص خلو جميع ملفات المشروع من الرموز التعبيرية (الإيموجي) ومن رقم الشاصي الخاص
  const rootDir = path.resolve(__dirname, "..");
  const filesToCheck = [
    "index.html",
    "index.css",
    "app.js",
    "CLAUDE.md",
    "README.md",
    "src/dtc-db.js",
    "src/diag-engine.js",
    "src/sensors.js"
  ];
  const emojiRe = /\p{Extended_Pictographic}/u;
  for (const rel of filesToCheck) {
    const content = fs.readFileSync(path.join(rootDir, rel), "utf8");
    ok(!emojiRe.test(content), `الملف ${rel} يجب أن يخلو تماماً من الرموز التعبيرية`);
    ok(!content.includes("KB70716"), `الملف ${rel} يجب ألا يحتوي على رقم الشاصي الخاص`);
  }

  console.log(`ALL ${checks} CHECKS PASSED (0 failed)`);
}

main().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
