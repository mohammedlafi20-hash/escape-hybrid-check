"use strict";

/**
 * محرك تسجيل الرحلات والتشخيص الحركي أثناء السير — كراجي فورد إسكيب الهجينة (2005-2008)
 *
 * يطابق منطق TripLog.java + Report.java من Ford Tool 1.3 مع إصلاحات Ford Tool_Karaji 0.4:
 * 1. تسجيل مستمر بدون لمس الهاتف أثناء القيادة (Hands-Free): يقرأ بيانات المحرك القياسية (7E0)
 *    وبطارية الهايبرد تحت الحمل (745) والقير والعواكس ومضخة التبريد MECS (7E1).
 * 2. قراءة الأكواد في بداية الرحلة، وفحص دوري للأكواد أثناء السير مع تأكيد مزدوج (Double-Read Confirmation)
 *    لمنع الإنذارات الكاذبة من أي رد بلوتوث مقطوع، والتقاط اللقطة المجمدة (Freeze Frame) فور ظهور كود جديد.
 * 3. إيقاف على مرحلتين (إصلاح Karaji #6): الضغطة الأولى تنهي العينة الحالية وتقرأ أكواد نهاية الرحلة؛
 *    والضغطة الثانية (إيقاف فوري) تُنهي فوراً وتدوّن السبب بوضوح بدلاً من إهمال أكواد النهاية بصمت.
 * 4. تحليل حركي مخصص لكشف الأعطال التي لا تظهر أثناء الوقوف:
 *    - تباعد جهد مجموعات البطارية تحت التسارع والكبح (22A911) لكشف ضعف الخلايا. تقاربها لا يبرّئها ولا يحكم على العزل.
 *    - هبوط حدود تيار الشحن والتفريغ (22A912 / 22A90F < 30A) في غير حالتي البرودة أو الامتلاء.
 *    - مقارنة تصحيح الوقود (STFT + LTFT) عند التوقف مقابل الحمل العالي ولا يُستدل بهبوط القصير وحده.
 *    - كشف بقاء المحرك بارداً (< 70°C بعد 8 دقائق دوران فعلي — إصلاح Karaji #3 للثيرموستات).
 *    - مراقبة حرارة إلكترونيات الهايبرد MECS (> 65°C — استدعاء 14S19) وحرارة البطارية (50°C / 60°C) وشحن 12V.
 *    - حساب المسافة بالميل والكيلومتر، وحساب استهلاك المحرك للوقود من MAF وخليط الوقود (Fuel Check).
 */

(function (root) {
  const Engine =
    root.FordDiagEngine ||
    (typeof require === "function" ? require("./diag-engine.js") : null);
  const DtcDb =
    root.FordDtcDb ||
    (typeof require === "function" ? require("./dtc-db.js") : null);

  const KM_PER_MILE = 1.609344;

  // الحدود المرجعية الموثقة من EscHybrid.java و Report.java و Karaji 0.3
  const LIMITS = {
    MECT_HOT: 65, // اختبار فورد 2009: لا تتجاوز 65°C في السير المعتاد
    BATT_HOT: 50,
    BATT_VERY_HOT: 60,
    TEMP_SPREAD: 10,
    GAP_SEC: 15, // العينة نحو 3 ثوان، ومع فحص الأكواد نحو 7؛ وما طال عن هذا فجوة
    SHORT_TRIP_SEC: 900, // دون ربع ساعة لا تُختبر البطارية ولا التبريد اختباراً يُبنى عليه
    BATT_COLD: 25,
    LIMIT_LOW: 30, // حد التيار المنخفض (الأصل ~56-69A في البطارية الدافئة المعتدلة)
    SOC_VERY_LOW: 25,
    SOC_VERY_HIGH: 85,
    MOD_DELTA_WARN: 0.5, // تباعد متوسط تحت الحمل يستحق الملاحظة (المعتاد عند الملاك < 0.30V)
    MOD_DELTA_HIGH: 1.0, // تباعد كبير تحت الحمل يشير لعدم توازن المجموعات
    ECT_HOT: 105,
    ECT_WARM_MIN: 70, // إصلاح Karaji #3: يجب بلوغ 70°C على الأقل بعد 8 دقائق دوران محرك
    WARMUP_CHECK_SEC: 480,
    THERMO_MIN_KMH: 40, // لا يُتهم الثيرموستات إلا بعد سير فعلي، فالوقوف والمدفئة يبرّدان المحرك
    THERMO_MIN_KM: 5,
    WARM_ENGINE_C: 75,
    MECS_DRIVE_SEC: 600, // أقل زمن سير فعلي يُعتد به في غياب السخونة
    MAF_FLOW: 15, // حمل حقيقي على الهواء والوقود؛ نسبة الحمل وحدها ترتفع والمحرك خامل يشحن البطارية
    RPM_FLOW: 2500,
    TRIM_HIGH: 10,
    AUX_MIN_WARN: 11.8,
    AUX_LOW: 13.0,
    AUX_VERY_LOW: 12.6,
    AUX_REPEAT: 3 // عينات متتالية، فلا تُفزع هبطة عابرة
  };

  // الأعمدة القياسية المسجلة في كل عينة أثناء الرحلة
  const TRIP_COLUMNS = [
    { key: "speed_kmh", label: "السرعة (كم/س)", csv: "Vehicle speed (km/h)", digits: 0 },
    { key: "speed_mph", label: "السرعة (ميل/س)", csv: "Vehicle speed (mph)", digits: 1 },
    { key: "rpm", label: "دوران المحرك (RPM)", csv: "Engine RPM", digits: 0 },
    { key: "load", label: "حمل المحرك (%)", csv: "Engine load (%)", digits: 1 },
    { key: "ect", label: "حرارة المحرك (°C)", csv: "Coolant temp (C)", digits: 0 },
    { key: "stft", label: "تصحيح الوقود القصير (%)", csv: "Short fuel trim B1 (%)", digits: 1 },
    { key: "ltft", label: "تصحيح الوقود الطويل (%)", csv: "Long fuel trim B1 (%)", digits: 1 },
    { key: "total_trim", label: "مجموع تصحيح الوقود (%)", csv: "Total fuel trim (%)", digits: 1 },
    { key: "maf", label: "تدفق الهواء MAF (غ/ث)", csv: "MAF (g/s)", digits: 2 },
    { key: "lambda", label: "نسبة الخليط (Lambda)", csv: "A/F sensor lambda", digits: 3 },
    { key: "pedal", label: "دعسة البنزين (%)", csv: "Accelerator pedal D (%)", digits: 1 },
    { key: "pedal_e", label: "دعسة البنزين، الحساس الثاني (%)", csv: "Accelerator pedal E (%)", digits: 1 },
    { key: "throttle_cmd", label: "فتحة الثروتل المطلوبة (%)", csv: "Commanded throttle (%)", digits: 1 },
    { key: "throttle", label: "فتحة الثروتل الفعلية (%)", csv: "Throttle (%)", digits: 1 },
    { key: "aux_v", label: "فولتية 12V (V)", csv: "12V battery voltage (V)", digits: 2 },
    { key: "mil_km", label: "مسافة لمبة المحرك (كم)", csv: "Distance with MIL on (km)", digits: 0 },
    { key: "soc", label: "شحن بطارية الهايبرد (%)", csv: "Battery charge (state of charge) (%)", digits: 1 },
    { key: "pack_v", label: "فولتية بطارية الهايبرد (V)", csv: "Hybrid battery voltage (V)", digits: 1 },
    { key: "mod_delta", label: "فرق جهد مجموعات البطارية (V)", csv: "Battery module voltage difference (V)", digits: 2 },
    { key: "mod_tmax", label: "أعلى حرارة خلايا البطارية (°C)", csv: "Battery module temp, highest (C)", digits: 0 },
    { key: "mod_tavg", label: "متوسط حرارة خلايا البطارية (°C)", csv: "Battery module temp, average (C)", digits: 0 },
    { key: "mod_tmin", label: "أدنى حرارة خلايا البطارية (°C)", csv: "Battery module temp, lowest (C)", digits: 0 },
    { key: "chg_lim", label: "حد تيار الشحن المسموح (A)", csv: "Charge current limit (A)", digits: 1 },
    { key: "dis_lim", label: "حد تيار التفريغ المسموح (A)", csv: "Discharge current limit (A)", digits: 1 },
    { key: "mect", label: "حرارة تبريد إلكترونيات الهايبرد MECS (°C)", csv: "Motor electronics coolant temp (C)", digits: 0 },
    { key: "mot_t", label: "حرارة ملفات المحرك الكهربائي (°C)", csv: "Drive motor coil temp (C)", digits: 0 },
    { key: "gen_t", label: "حرارة ملفات المولد الكهربائي (°C)", csv: "Generator coil temp (C)", digits: 0 },
    { key: "tft", label: "حرارة زيت القير الهجين eCVT (°C)", csv: "Transaxle fluid temp (C)", digits: 1 }
  ];

  const TRIP_PIDS_7E0 = [
    0x0d, // Speed
    0x0c, // RPM
    0x04, // Load
    0x05, // ECT
    0x06, // STFT
    0x07, // LTFT
    0x10, // MAF
    0x24, // Lambda
    0x49, // الدعسة والمطلوبة والفعلية متتالية، لتتقارب أزمنتها
    0x4a,
    0x4c,
    0x11, // Throttle
    0x42, // 12V
    0x21  // MIL distance
  ];

  // الوضع السريع: أقل القراءات، لالتقاط لحظة ضعف العزم
  const FAST_PIDS_7E0 = [0x0d, 0x0c, 0x49, 0x4c, 0x11];
  const FAST_KEYS = ["speed_kmh", "speed_mph", "rpm", "pedal", "throttle_cmd", "throttle", "pack_v", "mod_delta", "dis_lim"];

  // قراءات SAE J1979 قياسية (A * 100 / 255). قد لا تدعمها السيارة
  const THROTTLE_PIDS = [
    { pid: 0x49, key: "pedal", name: "دعسة البنزين" },
    { pid: 0x4a, key: "pedal_e", name: "دعسة البنزين، الحساس الثاني" },
    { pid: 0x4c, key: "throttle_cmd", name: "فتحة الثروتل المطلوبة" },
    { pid: 0x11, key: "throttle", name: "فتحة الثروتل الفعلية" }
  ];

  function u16(d, i = 0) {
    return ((d[i] & 0xff) << 8) | (d[i + 1] & 0xff);
  }

  function s16(d, i = 0) {
    const v = u16(d, i);
    return v >= 0x8000 ? v - 0x10000 : v;
  }

  function findHeader(bytes, header) {
    if (!bytes || bytes.length < header.length) return -1;
    outer: for (let i = 0; i <= bytes.length - header.length; i++) {
      for (let j = 0; j < header.length; j++) {
        if ((bytes[i + j] & 0xff) !== (header[j] & 0xff)) continue outer;
      }
      return i;
    }
    return -1;
  }

  function extractTail(bytes, header) {
    const idx = findHeader(bytes, header);
    if (idx < 0) return null;
    const tail = bytes.slice(idx + header.length);
    if (tail.length === 0) return null;
    if (tail.length > 1 && (tail.every((b) => b === 0x00) || tail.every((b) => b === 0xff))) {
      return null;
    }
    return tail;
  }

  function csvCell(val) {
    if (val === null || val === undefined) return "";
    const s = String(val);
    if (/[",\r\n]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  }

  function clockStr(dateObj = new Date()) {
    return dateObj.toTimeString().slice(0, 8);
  }

  async function querySupported01(elm) {
    await elm.setEcu("7E0");
    const out = new Set();
    for (let base = 0; base <= 0x40; base += 0x20) {
      const cmd = "01" + base.toString(16).toUpperCase().padStart(2, "0");
      const r = await elm.query(cmd, 3500);
      const tail = extractTail(r, [0x41, base]);
      if (!tail || tail.length < 4) break;
      const mask =
        (((tail[0] & 0xff) << 24) |
          ((tail[1] & 0xff) << 16) |
          ((tail[2] & 0xff) << 8) |
          (tail[3] & 0xff)) >>>
        0;
      for (let n = 0; n < 32; n++) {
        const pid = base + n + 1;
        if (((mask >>> (31 - n)) & 1) !== 0 && pid % 0x20 !== 0) {
          out.add(pid);
        }
      }
      if ((mask & 1) === 0) break;
    }
    return out;
  }

  function decode7E0Pid(pid, t) {
    if (!t || t.length === 0) return null;
    switch (pid) {
      case 0x0d:
        return t[0];
      case 0x0c:
        return t.length >= 2 ? u16(t, 0) / 4.0 : null;
      case 0x04:
        return (t[0] * 100.0) / 255.0;
      case 0x05:
        return t[0] - 40;
      case 0x06:
      case 0x07:
        return (t[0] * 100.0) / 128.0 - 100.0;
      case 0x10:
        return t.length >= 2 ? u16(t, 0) / 100.0 : null;
      case 0x24:
        return t.length >= 2 ? (u16(t, 0) * 2.0) / 65536.0 : null;
      case 0x11:
      case 0x49:
      case 0x4a:
      case 0x4c:
        return (t[0] * 100.0) / 255.0;
      case 0x42:
        return t.length >= 2 ? u16(t, 0) / 1000.0 : null;
      case 0x21:
        return t.length >= 2 ? u16(t, 0) : null;
      default:
        return null;
    }
  }

  async function read7E0Pid(elm, pid) {
    const reply = await elm.query("01" + pid.toString(16).toUpperCase().padStart(2, "0"), 2800);
    const at = findHeader(reply, [0x41, pid]);
    // الصفر هنا قراءة صحيحة (المحرك مطفأ في وضع الكهرباء)، فلا يُعامل كرد فارغ
    const val = at < 0 ? null : decode7E0Pid(pid, reply.slice(at + 2));
    return Number.isFinite(val) ? val : null;
  }

  /**
   * أتجيب السيارة عن الدعسة والمطلوبة؟ قد تجيب الوحدة عن قراءة لم تعلنها في قائمتها، فتُسأل مباشرة مرة.
   * الحالة: true تُقرأ، وfalse غير مدعومة، وnull لم تُقرأ القائمة ولم تجب.
   */
  async function probeThrottlePids(elm, supportedSet) {
    const state = {};
    const listRead = supportedSet.size > 0;
    await elm.setEcu("7E0");
    for (const { pid, key } of THROTTLE_PIDS) {
      if (supportedSet.has(pid)) {
        state[key] = true;
        continue;
      }
      const answered = (await read7E0Pid(elm, pid)) !== null;
      if (answered && listRead) supportedSet.add(pid);
      state[key] = answered ? true : listRead ? false : null;
    }
    return state;
  }

  /**
   * فحص قصير والسيارة واقفة: أتجيب عن الدعسة والمطلوبة، وأتتغير القراءة مع القدم؟ قراءة فقط ولا حكم فيه.
   * يتوقف إن تحركت السيارة، ولا يبدأ إن لم تُقرأ السرعة.
   */
  async function checkThrottleReadings(elm, opts = {}) {
    const { onReady = () => {}, durationSec = 15, maxRounds = Infinity, nowFn = () => Date.now() } = opts;
    const assertParked = async () => {
      const speed = await read7E0Pid(elm, 0x0d);
      if (speed === null) throw new Error("السرعة غير مقروءة، فلم يُجرَ الفحص. افتح السويتش على ON وأعد المحاولة.");
      if (speed > 0) throw new Error("السيارة تتحرك. هذا الفحص للوقوف على P فقط.");
    };
    const supported = await querySupported01(elm);
    await assertParked();
    onReady();
    const items = THROTTLE_PIDS.map((p) => ({
      ...p,
      listed: supported.size > 0 ? supported.has(p.pid) : null,
      count: 0,
      min: null,
      max: null
    }));
    const endMs = nowFn() + durationSec * 1000;
    let rounds = 0;
    do {
      for (const it of items) {
        // ما لم تعلنه ولم يجب في أول جولتين لا يُعاد سؤاله
        if (rounds >= 2 && it.count === 0 && it.listed !== true) continue;
        const val = await read7E0Pid(elm, it.pid);
        if (val === null) continue;
        it.count += 1;
        it.min = it.min === null ? val : Math.min(it.min, val);
        it.max = it.max === null ? val : Math.max(it.max, val);
      }
      rounds += 1;
      await assertParked();
    } while (rounds < maxRounds && nowFn() < endMs);
    return { rounds, items };
  }

  function throttleCheckText(res) {
    const lines = res.items.map((it) => {
      if (it.count === 0) {
        return `${it.name}: ${it.listed === false ? "غير مدعومة في سيارتك" : "غير مقروءة (لم تجب السيارة)"}`;
      }
      const moved = it.max - it.min >= 5;
      const range = moved ? `من ${it.min.toFixed(1)}% إلى ${it.max.toFixed(1)}%` : `${it.max.toFixed(1)}% ولم تتغير`;
      return `${it.name}: تجيب، ${range}`;
    });
    const pedals = res.items.filter((it) => it.key.startsWith("pedal") && it.count > 0);
    if (pedals.length > 0 && pedals.every((it) => it.max - it.min < 5)) {
      lines.push("لم تتغير قراءة الدعسة. أعد الفحص ودسها إلى آخرها ببطء، فإن بقيت على حالها فأرسل هذه النتيجة.");
    }
    lines.push("هذا يبيّن أتُقرأ القيم أم لا، ولا يحكم على الثروتل: قد لا يتحرك والسويتش على ON، والمقاييس الثلاثة ليست واحدة.");
    return lines.join("\n");
  }

  async function readOneTripSample(elm, supportedSet, elapsedSec, sampleNum, fast = false) {
    const clock = clockStr(); // وقت بدء العينة، كي يوافق عمود time_s ولو توقفت القراءة في وسطها
    const v = {};
    for (const col of TRIP_COLUMNS) v[col.key] = null;

    await elm.setEcu("7E0");
    const listRead = Boolean(supportedSet && supportedSet.size > 0);
    let pids = fast ? FAST_PIDS_7E0 : TRIP_PIDS_7E0;
    // الحساس الثاني للدعسة بديل في الوضع السريع إن لم يُدعم الأول
    if (fast && listRead && !supportedSet.has(0x49)) pids = pids.map((p) => (p === 0x49 ? 0x4a : p));
    for (const pid of pids) {
      if (listRead && !supportedSet.has(pid)) continue;
      const val = await read7E0Pid(elm, pid);
      if (val === null) continue;

      if (pid === 0x0d) {
        v.speed_kmh = val;
        v.speed_mph = val / KM_PER_MILE;
      } else if (pid === 0x0c) v.rpm = val;
      else if (pid === 0x04) v.load = val;
      else if (pid === 0x05) v.ect = val;
      else if (pid === 0x06) v.stft = val;
      else if (pid === 0x07) v.ltft = val;
      else if (pid === 0x10) v.maf = val;
      else if (pid === 0x24 && val > 0.2 && val < 5.0) v.lambda = val;
      else if (pid === 0x49) v.pedal = val;
      else if (pid === 0x4a) v.pedal_e = val;
      else if (pid === 0x4c) v.throttle_cmd = val;
      else if (pid === 0x11) v.throttle = val;
      else if (pid === 0x42 && val >= 6 && val <= 17.5) v.aux_v = val;
      else if (pid === 0x21) v.mil_km = val;
    }

    if (typeof v.stft === "number" && typeof v.ltft === "number") {
      v.total_trim = v.stft + v.ltft;
    }

    const done = () => ({ n: sampleNum, t: Number(elapsedSec.toFixed(2)), clock, values: v });

    if (elm.can11) {
      // 745: كمبيوتر بطارية الهايبرد تحت الحمل
      await elm.setEcu("745");
      let t = null;
      if (!fast) {
        t = extractTail(await elm.query("224923", 3000), [0x62, 0x49, 0x23]);
        if (t && t.length >= 2) {
          const soc = (u16(t, 0) * 100.0) / 65536.0;
          if (soc >= 0 && soc <= 100) v.soc = soc;
        }
      }

      t = extractTail(await elm.query("22490B", 3000), [0x62, 0x49, 0x0b]);
      if (t && t.length >= 2) {
        const pv = Engine.packVolts(u16(t, 0), true);
        if (pv >= 150 && pv <= 450) v.pack_v = pv;
      }

      t = extractTail(await elm.query("22A911", 3000), [0x62, 0xa9, 0x11]);
      if (t && t.length >= 1) {
        const md = t[0] * 0.05;
        if (md >= 0 && md <= 12.75) v.mod_delta = md;
      }

      // ملاحظة: 22A914 مسقط تلقائياً بعد رفضين كما في Karaji 0.4 لتسريع العينة
      if (!fast && elm.refused22A914Count < 2) {
        const rBt = await elm.query("22A914", 2500);
        if (rBt && rBt.length >= 2 && rBt[0] === 0x7f && rBt[1] === 0x22) {
          elm.refused22A914Count += 1;
        }
      }

      if (!fast) {
        t = extractTail(await elm.query("224911", 3000), [0x62, 0x49, 0x11]);
        if (t && t.length >= 2) {
          const mt = Engine.decodeModuleTemps(t);
          if (mt.max > -40 && mt.max <= 100) v.mod_tmax = mt.max;
          if (mt.avg > -40 && mt.avg <= 100) v.mod_tavg = mt.avg;
          if (mt.min > -40 && mt.min <= 100) v.mod_tmin = mt.min;
        }

        t = extractTail(await elm.query("22A912", 3000), [0x62, 0xa9, 0x12]);
        if (t && t.length >= 1 && t[0] * 0.5 <= 127.5) v.chg_lim = t[0] * 0.5;
      }

      t = extractTail(await elm.query("22A90F", 3000), [0x62, 0xa9, 0x0f]);
      if (t && t.length >= 1 && t[0] * 0.5 <= 127.5) v.dis_lim = t[0] * 0.5;

      if (fast) return done();

      // 7E1: القير الهجين وحرارة تبريد الإلكترونيات MECS
      await elm.setEcu("7E1");
      if (v.pack_v === null) {
        t = extractTail(await elm.query("22490B", 3000), [0x62, 0x49, 0x0b]);
        if (t && t.length >= 2) {
          const pv2 = Engine.packVolts(u16(t, 0), false);
          if (pv2 >= 150 && pv2 <= 450) v.pack_v = pv2;
        }
      }

      t = extractTail(await elm.query("224983", 3000), [0x62, 0x49, 0x83]);
      if (t && t.length >= 1) {
        const mect = t[0] - 40;
        if (mect > -40 && mect <= 150) v.mect = mect;
      }

      t = extractTail(await elm.query("224970", 3000), [0x62, 0x49, 0x70]);
      if (t && t.length >= 2) {
        const mtc = s16(t, 0);
        if (mtc >= -40 && mtc <= 250) v.mot_t = mtc;
      }

      t = extractTail(await elm.query("224972", 3000), [0x62, 0x49, 0x72]);
      if (t && t.length >= 2) {
        const gtc = s16(t, 0);
        if (gtc >= -40 && gtc <= 250) v.gen_t = gtc;
      }

      t = extractTail(await elm.query("221674", 3000), [0x62, 0x16, 0x74]);
      if (t && t.length >= 2) {
        const tft = (s16(t, 0) / 8.0 - 32.0) / 1.8;
        if (tft >= -40 && tft <= 250) v.tft = tft;
      }
    }

    return done();
  }

  // معادلة fuel_check_plan.md: litres = maf * dt / (14.7 * lambda) / 745
  function fuelLitres(v, dt) {
    if (!(v.rpm > 0) || !(v.maf > 0)) return 0;
    const lam = v.lambda > 0.5 ? v.lambda : 1.0;
    return (v.maf * dt) / (14.7 * lam * 745.0);
  }

  /**
   * الزمن المحسوب بين عينتين. الفجوة الطويلة (شاشة انطفأت أو اتصال انقطع) لا تُحسب فيها
   * مسافة ولا وقود ولا دوران، لأن سرعة ما بعدها لا تدل على ما وقع فيها.
   */
  function sampleGap(prev, cur) {
    const dt = Math.max(0, cur.t - prev.t);
    return dt > LIMITS.GAP_SEC ? 0 : dt;
  }

  // endT: لحظة انتهاء التسجيل، لكشف فجوة وقعت في آخر عينة
  function findGaps(samples, endT) {
    const marks = samples.map((s) => s.t);
    if (typeof endT === "number") marks.push(endT);
    const gaps = [];
    for (let i = 1; i < marks.length; i++) {
      if (marks[i] - marks[i - 1] > LIMITS.GAP_SEC) gaps.push({ from: marks[i - 1], to: marks[i] });
    }
    return gaps;
  }

  /**
   * أدنى قراءة 12V في تتابع لا يقل عن AUX_REPEAT عينات تحت الحد. لا يُحتسب ما قبل أول دوران أو حركة،
   * لأن 12.4V طبيعية والسويتش على ON، ولا دليل قبلها على أن السيارة في READY.
   */
  function findLowAux(samples, limit) {
    let ready = false;
    let run = 0;
    let runLowest = null;
    let lowest = null;
    for (const s of samples) {
      const v = s.values;
      if (v.rpm > 0 || v.speed_kmh > 0) ready = true;
      if (!ready || typeof v.aux_v !== "number") continue;
      if (v.aux_v >= limit) {
        run = 0;
        runLowest = null;
        continue;
      }
      run += 1;
      if (!runLowest || v.aux_v < runLowest.values.aux_v) runLowest = s;
      if (run >= LIMITS.AUX_REPEAT && (!lowest || runLowest.values.aux_v < lowest.values.aux_v)) lowest = runLowest;
    }
    return lowest;
  }

  function isSampleEmpty(sample) {
    for (const col of TRIP_COLUMNS) {
      if (sample.values[col.key] !== null && sample.values[col.key] !== undefined) {
        return false;
      }
    }
    return true;
  }

  function buildCodesSignatureMap(codesResult) {
    // key: "7E0 P0A1F" -> entry
    const map = new Map();
    const answeredUnits = new Set();
    for (const u of codesResult.units || []) {
      if (u.answeredAny) answeredUnits.add(u.addr);
    }
    for (const e of codesResult.entries || []) {
      map.set(`${e.addr || e.ecu} ${e.code}`, e);
    }
    return { map, answeredUnits, unread: codesResult.unread || [] };
  }

  async function readFreezeFrameQuick(elm, ecuAddr) {
    try {
      await elm.setEcu(ecuAddr);
      const rDtc = extractTail(await elm.query("020200", 3000), [0x42, 0x02, 0x00]);
      if (!rDtc || rDtc.length < 2 || (rDtc[0] === 0 && rDtc[1] === 0)) return null;
      const dtc = Engine.decodeDtcWord(rDtc[0], rDtc[1]);
      const rEct = extractTail(await elm.query("020500", 2500), [0x42, 0x05, 0x00]);
      const rRpm = extractTail(await elm.query("020C00", 2500), [0x42, 0x0c, 0x00]);
      const rSpd = extractTail(await elm.query("020D00", 2500), [0x42, 0x0d, 0x00]);
      const parts = [`الكود ${dtc}`];
      if (rSpd && rSpd.length >= 1) {
        parts.push(`السرعة ${(rSpd[0] / KM_PER_MILE).toFixed(0)} ميل/س (${rSpd[0]} كم/س)`);
      }
      if (rRpm && rRpm.length >= 2) {
        parts.push(`RPM ${Math.round(u16(rRpm, 0) / 4)}`);
      }
      if (rEct && rEct.length >= 1) {
        parts.push(`حرارة المحرك ${rEct[0] - 40}°C`);
      }
      return `${ecuAddr}: ${parts.join(" | ")}`;
    } catch (_) {
      return null;
    }
  }

  function summarizeNearestSample(sample) {
    if (!sample || !sample.values) return "";
    const v = sample.values;
    const parts = [];
    if (v.speed_mph !== null) parts.push(`السرعة ${v.speed_mph.toFixed(0)} ميل/س (${Math.round(v.speed_kmh)} كم/س)`);
    if (v.rpm !== null) parts.push(`RPM ${Math.round(v.rpm)}`);
    if (v.soc !== null) parts.push(`شحن البطارية ${v.soc.toFixed(1)}%`);
    if (v.pack_v !== null) parts.push(`جهد البطارية ${v.pack_v.toFixed(1)}V`);
    if (v.mod_delta !== null) parts.push(`فرق المجموعات ${v.mod_delta.toFixed(2)}V`);
    if (v.dis_lim !== null) parts.push(`حد التفريغ ${v.dis_lim.toFixed(0)}A`);
    for (const [name, key] of [["الدعسة", "pedal"], ["الثروتل المطلوبة", "throttle_cmd"], ["الثروتل الفعلية", "throttle"]]) {
      if (typeof v[key] === "number") parts.push(`${name} ${v[key].toFixed(0)}%`);
    }
    if (v.mect !== null) parts.push(`حرارة MECS ${Math.round(v.mect)}°C`);
    if (v.ect !== null) parts.push(`حرارة المحرك ${Math.round(v.ect)}°C`);
    return parts.join("، ");
  }

  /**
   * جلسة تسجيل رحلة نشطة (أثناء السير أو مراقبة أثناء الوقوف).
   */
  class TripSession {
    constructor(elm, opts = {}) {
      this.elm = elm;
      this.note = String(opts.note || "")
        .replace(/\s*[\r\n]+\s*/g, " / ")
        .trim();
      this.watchParked = Boolean(opts.watchParked);
      this.fast = Boolean(opts.fast);
      // فحص الأكواد يوقف القراءات نحو 4 ثوان، فيقتصر الوضع السريع على البداية والنهاية
      this.codeEverySec =
        typeof opts.codeEverySec === "number"
          ? opts.codeEverySec
          : this.fast
            ? 0
            : this.watchParked
              ? 15
              : 60;
      this.samplePauseMs =
        typeof opts.samplePauseMs === "number"
          ? opts.samplePauseMs
          : this.fast
            ? 0
            : this.watchParked
              ? 1200
              : 150;
      this.maxSamples = opts.maxSamples || 0; // للاختبارات الآلية إن حُدّد
      this.onUpdate = opts.onUpdate || (() => {});
      this.onEvent = opts.onEvent || (() => {});
      this.nowFn = opts.nowFn || (() => Date.now());

      this.stopRequestedCount = 0; // الضغطة 1: إنهاء نظيف مع قراءة أكواد النهاية؛ الضغطة 2: إيقاف فوري
      this.running = false;
      this.t0Ms = 0;
      this.samples = [];
      this.events = [];
      this.markersCount = 0;
      this.pendingMarkers = [];

      this.knownCodesMap = new Map();
      this.knownAnsweredUnits = new Set();
      this.startCodesResult = null;
      this.endCodesResult = null;
      this.endCodesNote = "";
      this.lostConnection = false;

      // مجاميع المسافة والوقود اللحظية أثناء الرحلة
      this.distanceKm = 0;
      this.engineFuelLitres = 0;
      this.usedIdealLambda = false;
      this.engineRunSeconds = 0;
      this.auxAlertLimit = Infinity; // أدنى حد 12V نُبّه إليه، فلا يتكرر التنبيه نفسه
      this.lambdaSupported = null; // null = لم تُقرأ قائمة القراءات المدعومة
      this.throttleSupport = {};
    }

    elapsedSec() {
      if (!this.t0Ms) return 0;
      return Math.max(0, (this.nowFn() - this.t0Ms) / 1000.0);
    }

    addMarker(customLabel = "") {
      if (!this.running) return;
      this.pendingMarkers.push({
        t: Number(this.elapsedSec().toFixed(1)),
        clock: clockStr(),
        label: customLabel
      });
    }

    /**
     * إيقاف التسجيل (إصلاح Karaji #6):
     * الضغطة الأولى تطلب إنهاء الحلقة وقراءة أكواد نهاية الرحلة.
     * الضغطة الثانية تلغي انتظار قراءة أكواد النهاية وتنهي فوراً مع تدوين السبب.
     */
    requestStop() {
      this.stopRequestedCount += 1;
      return this.stopRequestedCount;
    }

    _pushEvent(t, type, detail, sampleRef = null) {
      const ev = {
        t: Number(t.toFixed(1)),
        clock: clockStr(),
        type,
        detail,
        nearValues: sampleRef ? summarizeNearestSample(sampleRef) : ""
      };
      this.events.push(ev);
      this.onEvent(ev);
    }

    _flushMarkers(latestSample) {
      while (this.pendingMarkers.length > 0) {
        const m = this.pendingMarkers.shift();
        this.markersCount += 1;
        const lbl = m.label ? `علامة ${this.markersCount}: ${m.label}` : `علامة السائق رقم ${this.markersCount}`;
        this._pushEvent(m.t, "marker", lbl, latestSample);
      }
    }

    // الوضع السريع لا يقرأ الشحن ولا الحرارة أثناء السير، فتُسجَّل قراءة كاملة قبله وبعده
    async _pushFullReading(supportedSet, when) {
      const full = await readOneTripSample(this.elm, supportedSet, this.elapsedSec(), 0);
      const empty = isSampleEmpty(full);
      this._pushEvent(full.t, "full_reading", `قراءة كاملة ${when}${empty ? ": غير مقروءة" : ""}`, empty ? null : full);
    }

    async _compareCodesWithDoubleCheck(currentCodesRes, whenSuffix, latestSample) {
      const snap = buildCodesSignatureMap(currentCodesRes);
      const candidateNewByUnit = new Map();
      const candidateGoneByUnit = new Map();

      for (const u of currentCodesRes.units || []) {
        if (!u.answeredAny) continue;
        const addr = u.addr;
        if (!this.knownAnsweredUnits.has(addr)) {
          // أول استجابة من هذه الوحدة خلال الرحلة: تسجّل خط أساس دون إنذار كاذب
          this.knownAnsweredUnits.add(addr);
          for (const e of u.entries) {
            const key = `${addr} ${e.code}`;
            this.knownCodesMap.set(key, e);
            this._pushEvent(
              this.elapsedSec(),
              "code_first_read",
              `أول قراءة من ${addr}: ${e.code} (${e.info.text})${whenSuffix}`,
              latestSample
            );
          }
          continue;
        }

        const currentKeysForUnit = new Set(u.entries.map((e) => `${addr} ${e.code}`));
        for (const e of u.entries) {
          const key = `${addr} ${e.code}`;
          if (!this.knownCodesMap.has(key)) {
            if (!candidateNewByUnit.has(addr)) candidateNewByUnit.set(addr, []);
            candidateNewByUnit.get(addr).push(e);
          }
        }
        for (const [k, oldEntry] of this.knownCodesMap.entries()) {
          if (k.startsWith(addr + " ") && !currentKeysForUnit.has(k)) {
            if (!candidateGoneByUnit.has(addr)) candidateGoneByUnit.set(addr, []);
            candidateGoneByUnit.get(addr).push(oldEntry);
          }
        }
      }

      // تأكيد مزدوج للوحدات التي تغيرت أكوادها (يمنع إنذاراً كاذباً بسبب ضياع رزمة بلوتوث)
      const unitsToConfirm = new Set([
        ...candidateNewByUnit.keys(),
        ...candidateGoneByUnit.keys()
      ]);
      if (unitsToConfirm.size === 0) return;

      if (this.stopRequestedCount >= 2) return;
      const confirmRes = await Engine.readAllFaultCodes(this.elm);
      const confirmSnap = buildCodesSignatureMap(confirmRes);

      for (const addr of unitsToConfirm) {
        if (!confirmSnap.answeredUnits.has(addr)) continue;

        for (const e of candidateNewByUnit.get(addr) || []) {
          const key = `${addr} ${e.code}`;
          if (confirmSnap.map.has(key) && !this.knownCodesMap.has(key)) {
            this.knownCodesMap.set(key, e);
            this._pushEvent(
              this.elapsedSec(),
              "code_new",
              `ظهر كود جديد أثناء الرحلة على ${addr}: ${e.code} — ${e.info.text}${whenSuffix}`,
              latestSample
            );
            if (addr === "7E0" || addr === "7E1") {
              const ff = await readFreezeFrameQuick(this.elm, addr);
              if (ff) {
                this._pushEvent(this.elapsedSec(), "freeze_frame", `لقطة مجمدة: ${ff}`);
              }
            }
          }
        }

        for (const oldEntry of candidateGoneByUnit.get(addr) || []) {
          const key = `${addr} ${oldEntry.code}`;
          if (!confirmSnap.map.has(key) && this.knownCodesMap.has(key)) {
            this.knownCodesMap.delete(key);
            this._pushEvent(
              this.elapsedSec(),
              "code_gone",
              `اختفى الكود ${oldEntry.code} من ${addr}${whenSuffix}`,
              latestSample
            );
          }
        }
      }
    }

    async run() {
      this.running = true;
      this.t0Ms = this.nowFn();
      const startedIso = new Date(this.t0Ms).toISOString();

      if (this.note) {
        this._pushEvent(0, "note", `ملاحظة السائق: ${this.note}`);
      }

      let carIdentity = {
        summary: "فورد إسكيب هجينة 2007",
        maskedVin: "غير مقروء",
        carKey: "car_default"
      };
      const rawLog = [];
      let supportedSet = new Set();
      this.elm.rawRecorder = (ecu, cmd, hex) => {
        const safeHex = cmd === "0902" ? "[VIN_REDACTED_FOR_PRIVACY]" : hex;
        rawLog.push(`${ecu},${cmd},${safeHex}`);
      };

      try {
        carIdentity = await Engine.readCarIdentity(this.elm);
        supportedSet = await querySupported01(this.elm);
        if (supportedSet.size > 0) this.lambdaSupported = supportedSet.has(0x24);
        this.throttleSupport = await probeThrottlePids(this.elm, supportedSet);

        // 1. قراءة الأكواد في بداية الرحلة قبل التحرك
        this.startCodesResult = await Engine.readAllFaultCodes(this.elm);
        const startSnap = buildCodesSignatureMap(this.startCodesResult);
        this.knownCodesMap = startSnap.map;
        this.knownAnsweredUnits = startSnap.answeredUnits;

        const urgentAtStart = [];
        for (const e of this.startCodesResult.entries) {
          if (e.code === "P1000") continue;
          if (e.info.level === DtcDb.LEVEL.URGENT && !urgentAtStart.includes(e.code)) {
            urgentAtStart.push(e.code);
          }
        }
        if (urgentAtStart.length > 0) {
          this._pushEvent(
            this.elapsedSec(),
            "urgent_at_start",
            `أكواد مهمة موجودة منذ بداية الرحلة: ${urgentAtStart.join("، ")}`
          );
        }

        if (this.fast) await this._pushFullReading(supportedSet, "قبل السير");

        let nextCodeCheckSec = this.codeEverySec > 0 ? this.elapsedSec() + this.codeEverySec : Infinity;
        let sampleNum = 0;
        let prevSampleTimeSec = null;
        let consecutiveEmpty = 0;

        // 2. حلقة التسجيل المستمر أثناء السير
        while (this.stopRequestedCount === 0) {
          const tSample = this.elapsedSec();
          const sample = await readOneTripSample(this.elm, supportedSet, tSample, sampleNum + 1, this.fast);

          if (isSampleEmpty(sample)) {
            consecutiveEmpty += 1;
            if (consecutiveEmpty >= 12) {
              this._pushEvent(
                this.elapsedSec(),
                "car_silent",
                "توقفت السيارة عن الرد لمدة طويلة (ربما أُطفئ السويتش)؛ تم إنهاء التسجيل وحفظ ما سُجّل."
              );
              break;
            }
          } else {
            consecutiveEmpty = 0;
            sampleNum += 1;
            sample.n = sampleNum;

            // تكامل المسافة واستهلاك الوقود وزمن دوران المحرك بين العينات المتتالية
            if (prevSampleTimeSec !== null) {
              const dt = sampleGap({ t: prevSampleTimeSec }, sample);
              const spdKmh = sample.values.speed_kmh;
              if (typeof spdKmh === "number" && spdKmh > 0) {
                this.distanceKm += (spdKmh * dt) / 3600.0;
              }
              const rpm = sample.values.rpm;
              if (typeof rpm === "number" && rpm > 0) {
                this.engineRunSeconds += dt;
                if (sample.values.maf > 0 && sample.values.lambda === null) this.usedIdealLambda = true;
                this.engineFuelLitres += fuelLitres(sample.values, dt);
              }
            }
            const gap = prevSampleTimeSec === null ? 0 : sample.t - prevSampleTimeSec;
            if (gap > LIMITS.GAP_SEC) {
              this._pushEvent(
                sample.t,
                "gap",
                `انقطعت القراءات نحو ${Math.round(gap)} ثانية (انطفأت الشاشة، أو غادرتَ Bluefy، أو تأخر رد القطعة)`
              );
            }
            prevSampleTimeSec = sample.t;

            this.samples.push(sample);
            this._flushMarkers(sample);
            for (const limit of [LIMITS.AUX_VERY_LOW, LIMITS.AUX_LOW]) {
              if (limit >= this.auxAlertLimit) break;
              const low = findLowAux(this.samples, limit);
              if (!low) continue;
              this.auxAlertLimit = limit;
              this._pushEvent(
                sample.t,
                "aux_low",
                `فولتية 12V تحت ${limit.toFixed(1)}V في ${LIMITS.AUX_REPEAT} عينات متتالية (${low.values.aux_v.toFixed(2)}V)`,
                sample
              );
              break;
            }
            this.onUpdate({
              sample,
              fast: this.fast,
              samplesCount: this.samples.length,
              elapsedSec: sample.t,
              distanceKm: this.distanceKm,
              distanceMi: this.distanceKm / KM_PER_MILE,
              engineFuelLitres: this.engineFuelLitres,
              markersCount: this.markersCount
            });
          }

          if (this.maxSamples > 0 && this.samples.length >= this.maxSamples) {
            break;
          }

          if (this.stopRequestedCount > 0) break;

          // الفحص الدوري للأكواد أثناء الرحلة (يكتشف أي عطل يظهر لحظياً تحت الحمل)
          if (this.codeEverySec > 0 && consecutiveEmpty === 0 && this.elapsedSec() >= nextCodeCheckSec) {
            const midCodes = await Engine.readAllFaultCodes(this.elm);
            await this._compareCodesWithDoubleCheck(
              midCodes,
              "",
              this.samples[this.samples.length - 1] || null
            );
            nextCodeCheckSec = this.elapsedSec() + this.codeEverySec;
          }

          if (this.stopRequestedCount > 0) break;

          if (this.samplePauseMs > 0) {
            await new Promise((r) => setTimeout(r, this.samplePauseMs));
          }
        }
      } catch (err) {
        this.lostConnection = true;
        this._pushEvent(
          this.elapsedSec(),
          "error",
          `انقطع الاتصال بالقطعة أثناء الرحلة: ${err.message || err} (تم حفظ جميع العينات المسجلة حتى هذه اللحظة)`
        );
      }

      const loopEndSec = this.elapsedSec();

      // 3. قراءة أكواد نهاية الرحلة (مع إصلاح Karaji #6: الضغطة الثانية لا تضيع السبب بصمت)
      if (this.lostConnection) {
        this.endCodesNote = "تعذرت قراءة أكواد نهاية الرحلة بسبب انقطاع اتصال البلوتوث.";
      } else if (this.stopRequestedCount >= 2) {
        this.endCodesNote = "لم تُقرأ أكواد نهاية الرحلة لأن المستخدم ضغط «إيقاف فوري» مرتين.";
      } else {
        try {
          this.endCodesResult = await Engine.readAllFaultCodes(this.elm);
          if (this.stopRequestedCount < 2) {
            await this._compareCodesWithDoubleCheck(
              this.endCodesResult,
              " (في نهاية الرحلة)",
              this.samples[this.samples.length - 1] || null
            );
          }
          if (this.fast && this.stopRequestedCount < 2) await this._pushFullReading(supportedSet, "بعد التوقف عن التسجيل");
        } catch (err) {
          if (!this.endCodesResult) this.endCodesNote = `تعذرت قراءة أكواد نهاية الرحلة: ${err.message || err}`;
        }
      }

      this.elm.rawRecorder = null;
      this.running = false;

      const endedIso = new Date(this.nowFn()).toISOString();
      return buildCompletedTripRecord({
        startedIso,
        endedIso,
        durationSec: this.elapsedSec(),
        car: carIdentity,
        note: this.note,
        watchParked: this.watchParked,
        fast: this.fast,
        throttleSupport: this.throttleSupport,
        samples: this.samples,
        events: this.events,
        markersCount: this.markersCount,
        distanceKm: this.distanceKm,
        engineFuelLitres: this.engineFuelLitres,
        usedIdealLambda: this.usedIdealLambda,
        lambdaSupported: this.lambdaSupported,
        loopEndSec,
        engineRunSeconds: this.engineRunSeconds,
        startCodesResult: this.startCodesResult,
        endCodesResult: this.endCodesResult,
        endCodesNote: this.endCodesNote,
        rawCsv: "ecu,request,reply_hex\n" + rawLog.join("\n")
      });
    }
  }

  /**
   * العينات التي تُقابل فيها الدعسة بالثروتل. «القدم مرفوعة» تقدير: دعسة قرب أدنى ما سُجّل في الرحلة،
   * بشرط أن يكون فيها دوس ظاهر، لأن قراءة الدعسة المرفوعة ليست صفراً بالضرورة.
   */
  function throttleMoments(samples) {
    const pick = (key, sign, list = samples) =>
      list.reduce((best, s) => {
        if (typeof s.values[key] !== "number") return best;
        return !best || sign * (s.values[key] - best.values[key]) > 0 ? s : best;
      }, null);
    const pedalKey = samples.some((s) => typeof s.values.pedal === "number") ? "pedal" : "pedal_e";
    const low = pick(pedalKey, -1);
    const high = pick(pedalKey, 1);
    const pressed = high && high.values[pedalKey] - low.values[pedalKey] >= 5;
    const lifted = pressed
      ? pick("throttle", 1, samples.filter((s) => typeof s.values[pedalKey] === "number" && s.values[pedalKey] <= low.values[pedalKey] + 2))
      : null;
    return [
      ["أدنى حد تفريغ", pick("dis_lim", -1)],
      ["أكبر فرق مجموعات", pick("mod_delta", 1)],
      ["أكبر دعسة", pressed ? high : null],
      ["أوسع ثروتل والقدم مرفوعة (تقديراً)", lifted]
    ].filter(([, s]) => s);
  }

  // ---- بناء التقرير التشخيصي الحركي الكامل وملف CSV للرحلة ----

  function buildCompletedTripRecord(data) {
    const {
      startedIso,
      endedIso,
      durationSec,
      car,
      note,
      watchParked,
      fast = false,
      throttleSupport = {},
      samples,
      events,
      markersCount,
      distanceKm,
      engineFuelLitres,
      usedIdealLambda,
      lambdaSupported = null,
      loopEndSec = null,
      engineRunSeconds,
      startCodesResult,
      endCodesResult,
      endCodesNote,
      rawCsv
    } = data;

    const distanceMi = distanceKm / KM_PER_MILE;

    // 1. حساب الأدنى والمتوسط والأعلى لكل عمود (مع حساب تصحيح الوقود أثناء دوران المحرك فقط!)
    const colStats = {};
    for (const col of TRIP_COLUMNS) {
      let min = Infinity;
      let max = -Infinity;
      let sum = 0;
      let comp = 0; // Neumaier compensated sum كما في Report.java
      let count = 0;

      for (const s of samples) {
        const val = s.values[col.key];
        if (val === null || val === undefined || !Number.isFinite(val)) continue;
        // تصحيح الوقود يُحسب فقط عندما يكون المحرك دائراً (RPM > 0) حتى لا تخففه فترات التوقف الكهربائي
        if (
          (col.key === "stft" || col.key === "ltft" || col.key === "total_trim") &&
          !(typeof s.values.rpm === "number" && s.values.rpm > 0)
        ) {
          continue;
        }
        if (val < min) min = val;
        if (val > max) max = val;
        const t = sum + val;
        if (Math.abs(sum) >= Math.abs(val)) comp += sum - t + val;
        else comp += val - t + sum;
        sum = t;
        count += 1;
      }

      if (count > 0) {
        colStats[col.key] = {
          label: col.label,
          digits: col.digits,
          min,
          avg: (sum + comp) / count,
          max,
          count
        };
      }
    }

    // 2. استخراج اللحظات الحرجة تحت الحمل (أكبر فرق جهد مجموعات، أدنى حد تيار، تصحيح الوقود بالحمل مقابل التوقف)
    let peakDeltaSample = null;
    let lowestLimSample = null; // أدنى حد شحن أو تفريغ
    let minAuxSample = null;
    let minPackSample = null;
    let maxPackSample = null;
    let maxTrimSample = null;
    const lowerOf = (best, s, key) =>
      typeof s.values[key] === "number" && (!best || s.values[key] < best.values[key]) ? s : best;
    const higherOf = (best, s, key) =>
      typeof s.values[key] === "number" && (!best || s.values[key] > best.values[key]) ? s : best;
    const limOf = (s) => Math.min(s.values.chg_lim ?? Infinity, s.values.dis_lim ?? Infinity);
    let trimIdleSum = 0;
    let trimIdleCount = 0;
    let trimLoadSum = 0;
    let trimLoadCount = 0;
    let ltftLoadSum = 0;

    for (const s of samples) {
      const v = s.values;
      if (typeof v.rpm === "number" && v.rpm > 0) {
        maxTrimSample = higherOf(maxTrimSample, s, "total_trim");
        if (typeof v.total_trim === "number") {
          // الخمول سرعة مقروءة قرب الصفر وسحب هواء قليل؛ والحمل سحب هواء أو دوران عالٍ لا نسبة الحمل
          if (v.maf > LIMITS.MAF_FLOW || v.rpm > LIMITS.RPM_FLOW) {
            trimLoadSum += v.total_trim;
            ltftLoadSum += v.ltft;
            trimLoadCount += 1;
          } else if (typeof v.speed_kmh === "number" && v.speed_kmh < 5) {
            trimIdleSum += v.total_trim;
            trimIdleCount += 1;
          }
        }
      }
      minAuxSample = lowerOf(minAuxSample, s, "aux_v");
      minPackSample = lowerOf(minPackSample, s, "pack_v");
      maxPackSample = higherOf(maxPackSample, s, "pack_v");
      if (limOf(s) < (lowestLimSample ? limOf(lowestLimSample) : Infinity)) lowestLimSample = s;
      if (typeof v.mod_delta === "number") {
        if (!peakDeltaSample || v.mod_delta > peakDeltaSample.values.mod_delta) {
          peakDeltaSample = s;
        }
      }
    }

    // طور الإحماء ينتهي عند أول بلوغ 75°C. تُعرض أرقامه منفصلة ولا تُحذف
    const phases = {
      cold: { rpmRead: 0, engine: 0, km: 0, litres: 0 },
      warm: { rpmRead: 0, engine: 0, km: 0, litres: 0 }
    };
    let driveSec = 0; // زمن السير الفعلي لا الوقوف
    let isWarm = false;
    samples.forEach((s, i) => {
      const v = s.values;
      if (v.ect >= LIMITS.WARM_ENGINE_C) isWarm = true;
      const p = isWarm ? phases.warm : phases.cold;
      if (typeof v.rpm === "number") p.rpmRead += 1;
      if (v.rpm > 0) p.engine += 1;
      if (i === 0) return;
      const dt = sampleGap(samples[i - 1], s);
      if (v.speed_kmh >= 5) driveSec += dt;
      if (v.speed_kmh > 0) p.km += (v.speed_kmh * dt) / 3600.0;
      p.litres += fuelLitres(v, dt);
    });

    // 3. جمع كل الأكواد المرصودة (بداية + أثناء السير + نهاية) باستثناء P1000
    const allCodesMap = new Map();
    const collectFrom = (res) => {
      if (!res || !res.entries) return;
      for (const e of res.entries) {
        if (e.code === "P1000") continue;
        allCodesMap.set(`${e.addr || e.ecu} ${e.code}`, e);
      }
    };
    collectFrom(startCodesResult);
    collectFrom(endCodesResult);

    const newCodesDuringTrip = events.filter((ev) => ev.type === "code_new");

    // 4. بناء الملاحظات التشخيصية الحركية (عاجلة / تنبيهات تحت الحمل / حقائق مسجلة)
    const urgentFindings = [];
    const loadWarnings = [];
    const plainFacts = [];
    const persistentHeatWarnings = []; // تُحفظ في الهاتف إن تجاوزت MECS 65°C أو البطارية 60°C

    const gaps = findGaps(samples, loopEndSec);
    const gapSec = gaps.reduce((sum, g) => sum + g.to - g.from, 0);
    if (gaps.length > 0) {
      loadWarnings.push(
        `انقطعت القراءات ${Math.round(gapSec)} ثانية من ${Math.round(durationSec)} في ${gaps.length === 1 ? "فجوة واحدة" : `${gaps.length} فجوات`} (${gaps
          .map((g) => `من الثانية ${Math.round(g.from)} إلى ${Math.round(g.to)}`)
          .join("، ")}). لا يُعرف ما وقع فيها، ولم تُحسب فيها مسافة ولا وقود. وآخر عينة قبل الفجوة قد تجمع قراءات ما قبلها وما بعدها.`
      );
    }

    if (newCodesDuringTrip.length > 0) {
      for (const ev of newCodesDuringTrip) {
        urgentFindings.push(`${ev.detail} (عند الثانية ${ev.t} — ${ev.nearValues || "انظر سجل الأحداث"})`);
      }
    }

    for (const entry of allCodesMap.values()) {
      const ex = entry.info.explain;
      if (entry.info.level === DtcDb.LEVEL.URGENT) {
        urgentFindings.push(
          `${entry.code} على ${entry.addr || entry.ecu} [${Engine.codeStateArabic(entry)}]: ${ex ? ex.title : entry.info.text}.`
        );
      }
    }

    // تحليل سلوك بطارية الهايبرد تحت الحمل مقابل كود العزل P0AA7 / P0A1F
    const mdStat = colStats.mod_delta;
    const btMax = colStats.mod_tmax ? colStats.mod_tmax.max : null;
    const btMin = colStats.mod_tmin ? colStats.mod_tmin.min : null;
    const socStat = colStats.soc;

    // ظروف تمنع أن يُستدل بالقراءات الهادئة على سلامة قطعة
    const shortTrip = durationSec - gapSec < LIMITS.SHORT_TRIP_SEC;
    const coldBattery = btMin !== null && btMin < LIMITS.BATT_COLD;
    const tripLimits = [
      shortTrip ? `الرحلة قصيرة (نحو ${Math.max(1, Math.round(durationSec / 60))} د)` : "",
      coldBattery ? `البطارية باردة (${Math.round(btMin)}°C)` : ""
    ].filter(Boolean);
    const limitsText = tripLimits.length > 0 ? `، و${tripLimits.join("، و")}` : "";

    if (!socStat && !mdStat && !btMax && !colStats.dis_lim) {
      loadWarnings.push(
        "لم تُسجّل قراءات من كمبيوتر بطارية الهايبرد (745) في هذه الرحلة؛ لا يمكن الحكم على توازن خلايا البطارية تحت الحمل."
      );
    } else {
      if (mdStat && mdStat.max >= LIMITS.MOD_DELTA_HIGH) {
        const atWhen = peakDeltaSample
          ? `عند الثانية ${peakDeltaSample.t} (${summarizeNearestSample(peakDeltaSample)})`
          : "";
        loadWarnings.push(
          `تباعد جهد مجموعات البطارية قفز تحت الحمل إلى ${mdStat.max.toFixed(2)} فولت ${atWhen} (المعتاد في البطاريات المتوازنة تحت 0.30 فولت تقريباً). هذا دليل حركي على ضعف أو عدم توازن في خلايا البطارية نفسها وليس مجرد قراءة عزل ثابتة.`
        );
      } else if (mdStat && mdStat.max >= LIMITS.MOD_DELTA_WARN) {
        loadWarnings.push(
          `وصل فرق جهد مجموعات البطارية تحت الحمل إلى ${mdStat.max.toFixed(2)} فولت (متوسط الرحلة ${mdStat.avg.toFixed(2)} فولت): تباعد متوسط يستحق المتابعة مع فني الهايبرد.`
        );
      } else if (mdStat && samples.length >= 5) {
        plainFacts.push(
          `بقيت مجموعات البطارية متقاربة الجهد في هذه الرحلة: أقصى فرق ${mdStat.max.toFixed(2)} فولت (المتوسط ${mdStat.avg.toFixed(2)} فولت). هذه علامة حسنة لا تثبت سلامة الخلايا${limitsText}. وفرق المجموعات لا يقيس العزل.`
        );
      }

      const minLim = lowestLimSample ? limOf(lowestLimSample) : Infinity;
      if (minLim < LIMITS.LIMIT_LOW) {
        const at = lowestLimSample.values;
        const kind = at.chg_lim === minLim ? "الشحن" : "التفريغ";
        const unknownWhy = typeof at.mod_tmin !== "number" || typeof at.soc !== "number";
        const cold = typeof at.mod_tmin === "number" && at.mod_tmin < LIMITS.BATT_COLD;
        const full = at.soc >= 65;
        const where = `عند الثانية ${lowestLimSample.t}: ${summarizeNearestSample(lowestLimSample)}`;
        if (cold || full) {
          plainFacts.push(
            `انخفض حد تيار ${kind} المسموح إلى ${minLim.toFixed(1)} أمبير (${where}). قد يكون ذلك من ${
              cold ? `برودة البطارية (${Math.round(at.mod_tmin)}°C)` : `ارتفاع شحنها (${at.soc.toFixed(1)}%)`
            }، ولا يُجزم به. إن تكرر والبطارية دافئة وشحنها دون 65% فراجع فني الهايبرد.`
          );
        } else {
          loadWarnings.push(
            `خفّض كمبيوتر البطارية حد تيار ${kind} المسموح إلى ${minLim.toFixed(1)} أمبير (${where}). ${
              unknownWhy
                ? "لم تُقرأ حرارة البطارية وشحنها معاً لحظتها، فلا يُعرف أتفسّره برودة أو شحن مرتفع أم لا."
                : "لا تفسّره برودة مقروءة ولا شحن مرتفع: السيارة تحمي البطارية وتحدّ من عزم الهايبرد."
            }`
          );
        }
      }

      if (minPackSample) {
        plainFacts.push(
          `تراوح جهد حزمة البطارية بين ${minPackSample.values.pack_v.toFixed(1)} و${maxPackSample.values.pack_v.toFixed(1)} فولت. الجهد يهبط مع السحب ويرتفع مع الشحن في البطارية السليمة أيضاً، فلا يُحكم على الخلايا بغير قياس التيار، والتطبيق لا يقرأ إلا حدوده.`
        );
      }

      if (socStat && (socStat.min < LIMITS.SOC_VERY_LOW || socStat.max > LIMITS.SOC_VERY_HIGH)) {
        loadWarnings.push(
          `تأرجحت نسبة شحن البطارية بين ${socStat.min.toFixed(1)}% و ${socStat.max.toFixed(1)}% (الطبيعي حول 40%–65% قرب 53%).`
        );
      }
    }

    // حرارة البطارية وتبريد إلكترونيات الهايبرد MECS تحت الحمل
    if (btMax !== null) {
      if (btMax >= LIMITS.BATT_VERY_HOT) {
        const msg = `ارتفعت حرارة بطارية الهايبرد إلى ${Math.round(btMax)}°C أثناء الرحلة (خطر فصل البطارية وتوقف السيارة قرب 60°C): افحص مروحتي البطارية الخلفيتين والفلتر والتكييف فوراً.`;
        urgentFindings.push(msg);
        persistentHeatWarnings.push({
          code: "TRIP_BATT_60C",
          level: 3,
          title: `سخونة بطارية الهايبرد في رحلة مسجلة (${Math.round(btMax)}°C)`,
          drive: "اتركها تبرد في الظل وتوجّه لكراج هايبرد لفحص مروحتي التبريد وفلتر الهواء الخلفي.",
          action: "افحص مروحتي تبريد البطارية الخلفيتين ومجرى الهواء."
        });
      } else if (btMax >= LIMITS.BATT_HOT) {
        loadWarnings.push(
          `وصلت حرارة بطارية الهايبرد إلى ${Math.round(btMax)}°C: افحص مروحتي تبريد البطارية وفلتر الهواء الخلفي.`
        );
      }
      if (colStats.mod_tmin && btMax - colStats.mod_tmin.min >= LIMITS.TEMP_SPREAD) {
        loadWarnings.push(
          `فرق الحرارة بين أسخن وأبرد جزء في البطارية بلغ ${Math.round(btMax - colStats.mod_tmin.min)}°C: يشير لضعف إحدى المروحتين أو انسداد مجرى الهواء.`
        );
      }
    }

    const mectStat = colStats.mect;
    if (mectStat) {
      if (mectStat.max > LIMITS.MECT_HOT) {
        const msg = `ارتفعت حرارة تبريد إلكترونيات الهايبرد (MECS) أثناء السير إلى ${Math.round(mectStat.max)}°C (حد فورد الأقصى 65°C): يُشتبه بشدة بضعف أو توقف مضخة تبريد العواكس الكهربائية (استدعاء فورد 14S19).`;
        urgentFindings.push(msg);
        persistentHeatWarnings.push({
          code: "TRIP_MECS_65C",
          level: 3,
          title: `سخونة تبريد إلكترونيات الهايبرد MECS (${Math.round(mectStat.max)}°C)`,
          drive: "لا تواصل القيادة لمسافات طويلة قبل فحص مضخة تبريد الإلكترونيات الأمامية ومستوى السائل.",
          action: "افحص مضخة تبريد الإلكترونيات (MECS Pump — استدعاء 14S19)."
        });
      } else {
        const realDrive =
          driveSec >= LIMITS.MECS_DRIVE_SEC && colStats.speed_kmh && colStats.speed_kmh.max >= LIMITS.THERMO_MIN_KMH;
        plainFacts.push(
          `أعلى حرارة لتبريد إلكترونيات الهايبرد (MECS): ${Math.round(mectStat.max)}°C (الحد 65°C). ${
            realDrive
              ? "لم تظهر سخونة في هذه الرحلة، وهذا لا يثبت وحده أن المضخة تعمل."
              : `فحص غير حاسم للمضخة: السير الفعلي نحو ${Math.round(driveSec / 60)} د، ويلزم 10 دقائق على الأقل بسرعة 40 كم/س أو أكثر في بعضها.`
          } للتأكد بالنظر: افتح السويتش على RUN والسيارة باردة، وراقب حركة السائل في قربة الإلكترونيات.`
        );
      }
    }

    // حرارة المحرك وفحص الثيرموستات أثناء السير (إصلاح Karaji #3)
    const ectStat = colStats.ect;
    if (ectStat) {
      if (ectStat.max > LIMITS.ECT_HOT) {
        urgentFindings.push(
          `ارتفعت حرارة المحرك إلى ${Math.round(ectStat.max)}°C (فوق 105°C): افحص مستوى سائل التبريد والمضخة والمراوح.`
        );
      } else if (engineRunSeconds >= LIMITS.WARMUP_CHECK_SEC && ectStat.max < LIMITS.ECT_WARM_MIN) {
        const droveEnough =
          driveSec >= LIMITS.WARMUP_CHECK_SEC &&
          distanceKm >= LIMITS.THERMO_MIN_KM &&
          colStats.speed_kmh.max > LIMITS.THERMO_MIN_KMH;
        if (!droveEnough) {
          plainFacts.push(
            `لم تتجاوز حرارة المحرك ${Math.round(ectStat.max)}°C، ولا يُحكم بها على بلف الحرارة (الثيرموستات): الوقوف والمدفئة يبطئان الإحماء. يلزم سير 8 دقائق و5 كم على الأقل، تتجاوز السرعة في بعضها 40 كم/س.`
          );
        } else loadWarnings.push(
          `دار محرك البنزين لمدة ${Math.round(engineRunSeconds / 60)} دقائق خلال الرحلة ولم تتجاوز حرارته ${Math.round(ectStat.max)}°C (أقل من 70°C): يُشتبه ببقاء بلف الحرارة (الثيرموستات) مفتوحاً، وهو يرفع استهلاك البنزين ويمنع اكتمال بعض فحوص الجاهزية.`
        );
      }
    }

    // تصحيح الوقود أثناء السير ومقارنة التوقف بالحمل
    const ltftStat = colStats.ltft;
    const totTrimStat = colStats.total_trim;
    if (totTrimStat && Math.abs(totTrimStat.avg) >= 12) {
      const lean = totTrimStat.avg > 0;
      const dir = lean ? "فقير Lean (نقص وقود أو هواء زائد)" : "غني Rich";
      let loadCompare = "";
      if (trimLoadCount < 2) {
        loadCompare = ` لم يُسجَّل حمل حقيقي (MAF فوق ${LIMITS.MAF_FLOW} غ/ث أو دوران فوق ${LIMITS.RPM_FLOW})، فلا يُميَّز السبب.`;
      } else {
        const loadAvg = trimLoadSum / trimLoadCount;
        // المجموع يهبط أيضاً بتأرجح القصير لحظة الدوس، فيُنظر هل زال الفقر من الطويل
        const ltftLoad = ltftLoadSum / trimLoadCount;
        const idleAvg = trimIdleCount >= 2 ? trimIdleSum / trimIdleCount : null;
        loadCompare = ` عند الخمول ${idleAvg === null ? "لم يُسجَّل" : `${idleAvg.toFixed(1)}%`}، وتحت الحمل الحقيقي ${loadAvg.toFixed(1)}% (الطويل وحده ${ltftLoad.toFixed(1)}%).`;
        if (lean && loadAvg >= LIMITS.TRIM_HIGH) {
          loadCompare += " بقي الفقر تحت الحمل، فيُرجَّح اتساخ حساس الهواء MAF أو ضعف ضغط الوقود.";
        } else if (lean && idleAvg > 12 && loadAvg < idleAvg - 5) {
          loadCompare += " ارتفاعه عند الخمول وتراجعه تحت الحمل يرجّح تسرّب هواء (Vacuum Leak) بعد حساس MAF، ويؤكده فحص الدخان.";
          if (ltftLoad > 5) {
            loadCompare += " غير أن الطويل لم يعد إلى الطبيعي، فلا يُستبعد معه حساس MAF ولا ضغط الوقود.";
          }
        }
      }
      loadWarnings.push(
        `متوسط مجموع تصحيح الوقود أثناء دوران المحرك بلغ ${lean ? "+" : ""}${totTrimStat.avg.toFixed(1)}% (${dir}).${loadCompare}`
      );
    } else if (ltftStat && Math.abs(ltftStat.avg) > 10) {
      loadWarnings.push(
        `متوسط تصحيح الوقود الطويل (LTFT) أثناء دوران المحرك بلغ ${ltftStat.avg > 0 ? "+" : ""}${ltftStat.avg.toFixed(1)}%: تحقق من خراطيم الهواء وحساس MAF.`
      );
    }

    // شحن بطارية 12V أثناء السير (محول DC/DC)
    const auxVeryLow = findLowAux(samples, LIMITS.AUX_VERY_LOW);
    const auxLow = auxVeryLow || findLowAux(samples, LIMITS.AUX_LOW);
    if (auxLow) {
      const text = `هبطت فولتية 12V إلى ${auxLow.values.aux_v.toFixed(2)} فولت في ${LIMITS.AUX_REPEAT} عينات متتالية أو أكثر بعد تشغيل السيارة (المعتاد في READY بين 13.5 و14.5 فولت)`;
      if (auxVeryLow) {
        urgentFindings.push(`${text}: يُشتبه بمحوّل الشحن DC/DC أو تأريض ضعيف. افحصهما وبطارية 12V قبل رحلة أخرى، إلا أن تكون أطفأت READY أثناء التسجيل.`);
      } else {
        loadWarnings.push(`${text}: افحص أقطاب بطارية 12V وتأريضها ومحوّل الشحن DC/DC.`);
      }
    } else if (minAuxSample && minAuxSample.values.aux_v < LIMITS.AUX_MIN_WARN) {
      loadWarnings.push(
        `هبطت فولتية 12V إلى ${minAuxSample.values.aux_v.toFixed(2)} فولت أثناء الرحلة: افحص بطارية 12V الصغيرة ومحول الشحن DC/DC.`
      );
    }

    for (const [p, name] of [
      [phases.cold, colStats.ect ? "قبل بلوغ المحرك 75°C" : "حرارة المحرك غير مقروءة، فلا يُفصل الإحماء"],
      [phases.warm, "بعد بلوغ المحرك 75°C"]
    ]) {
      if (fast || p.rpmRead === 0) continue; // الوضع السريع لا يقرأ الهواء ولا حرارة المحرك
      const use =
        p.km >= 0.5 && p.litres > 0.01
          ? `الاستهلاك نحو ${(p.km / p.litres).toFixed(1)} كم/لتر (${p.km.toFixed(2)} كم بوقود ${p.litres.toFixed(2)} لتر)`
          : `الوقود ${p.litres.toFixed(2)} لتر، والمسافة ${p.km.toFixed(2)} كم لا تكفي لحساب الاستهلاك`;
      plainFacts.push(
        `${name}: دار المحرك في ${p.engine} من ${p.rpmRead} عينة (${Math.round((p.engine / p.rpmRead) * 100)}%). ${use}.`
      );
    }
    if (colStats.ect && colStats.ect.max < LIMITS.WARM_ENGINE_C) {
      plainFacts.push("لم يبلغ المحرك 75°C، فأرقام الدوران والاستهلاك كلها من طور الإحماء، ولا تمثل صرف السيارة المعتاد.");
    }

    if (fast) {
      plainFacts.push(
        "الوضع السريع لا يطلب الوقود ولا الحرارات ولا 12V أثناء السير، ولا يفحص الأكواد إلا في البداية والنهاية. خلوّ التقرير منها ليس سلامة."
      );
    }

    // استهلاك الوقود المحسوب من المحرك لهذه الرحلة
    let engineKmPerL = null;
    let engineMpg = null;
    if (distanceKm >= 0.5 && engineFuelLitres > 0.01) {
      engineKmPerL = distanceKm / engineFuelLitres;
      // 1 km/L = 2.3521458 US MPG
      engineMpg = engineKmPerL * 2.3521458;
      plainFacts.push(
        `استهلاك الوقود التقديري للرحلة كلها مع الإحماء: نحو ${engineKmPerL.toFixed(1)} كم/لتر (${engineMpg.toFixed(1)} ميل/غالون MPG — الوقود المحسوب ${engineFuelLitres.toFixed(2)} لتر${
          usedIdealLambda ? " بافتراض خليط مثالي 14.7" : ""
        }).`
      );
    }

    // 5. بناء ملف CSV للعينات (_data.csv)
    const csvHeader = ["time_s", "clock", ...TRIP_COLUMNS.map((c) => csvCell(c.csv))].join(",");
    const csvRows = [csvHeader];
    for (const s of samples) {
      const cells = [s.t.toFixed(2), csvCell(s.clock)];
      for (const col of TRIP_COLUMNS) {
        const val = s.values[col.key];
        cells.push(val === null || val === undefined ? "" : Number(val.toFixed(3)));
      }
      csvRows.push(cells.join(","));
    }
    const dataCsv = csvRows.join("\n");

    // 6. بناء التقرير النصي الكامل للمالك والميكانيكي
    const reportLines = [];
    reportLines.push("=== تقرير فحص وتسجيل رحلة — كراجي فورد إسكيب الهجينة ===");
    reportLines.push(`بداية الرحلة: ${startedIso} | نهاية الرحلة: ${endedIso}`);
    reportLines.push(`السيارة: ${car.summary} (${car.maskedVin})`);
    reportLines.push(
      `الوضع: ${watchParked ? "مراقبة متصلة أثناء الوقوف" : fast ? "تسجيل سريع أثناء السير (قراءات قليلة)" : "تسجيل رحلة أثناء السير"} | المدة: ${Math.round(durationSec)} ثانية | العينات: ${samples.length} | العلامات: ${markersCount}`
    );
    reportLines.push(
      `${gaps.length > 0 ? "المسافة المقيسة خارج الفجوات" : "المسافة المقطوعة"}: ${distanceMi.toFixed(2)} ميل (${distanceKm.toFixed(2)} كم)` +
        (engineKmPerL ? ` | استهلاك المحرك التقديري: نحو ${engineKmPerL.toFixed(1)} كم/لتر (${engineMpg.toFixed(1)} MPG)` : "")
    );
    if (note) reportLines.push(`ملاحظة السائق: ${note}`);

    reportLines.push("");
    reportLines.push("--- 1. الخلاصة التشخيصية الحركية (تحت الحمل) ---");
    for (const u of urgentFindings) reportLines.push(`  [هام جداً] ${u}`);
    for (const w of loadWarnings) reportLines.push(`  [تنبيه حركي] ${w}`);
    if (urgentFindings.length === 0 && loadWarnings.length === 0) {
      reportLines.push("  لم تُرصد قيم خارجة عن النطاق في القراءات الحية المسجلة خلال هذه الرحلة.");
    }
    for (const f of plainFacts) reportLines.push(`  - ${f}`);

    reportLines.push("");
    reportLines.push("--- توقيت أخطر القيم وظروفها ---");
    const shown = (val, digits, unit) => (typeof val === "number" ? `${val.toFixed(digits)} ${unit}` : "غير مقروء");
    for (const [name, s, key, digits, unit] of [
      ["أدنى 12V", minAuxSample, "aux_v", 2, "V"],
      ["أدنى جهد للهايبرد", minPackSample, "pack_v", 1, "V"],
      ["أعلى جهد للهايبرد", maxPackSample, "pack_v", 1, "V"],
      ["أعلى مجموع لتصحيح الوقود", maxTrimSample, "total_trim", 1, "%"]
    ]) {
      if (!s) {
        reportLines.push(`  ${name}: ${fast && !FAST_KEYS.includes(key) ? "لم يُطلب في الوضع السريع" : "غير مقروء"}`);
        continue;
      }
      const v = s.values;
      reportLines.push(
        `  ${name}: ${v[key].toFixed(digits)} ${unit} عند الثانية ${s.t} (${s.clock}) | السرعة ${shown(v.speed_kmh, 0, "كم/س")} | الدوران ${shown(v.rpm, 0, "rpm")} | MAF ${shown(v.maf, 2, "غ/ث")} | الشحن ${shown(v.soc, 1, "%")}`
      );
    }

    reportLines.push("");
    reportLines.push("--- الدعسة والثروتل في اللحظات المهمة ---");
    for (const [name, s] of throttleMoments(samples)) {
      const v = s.values;
      const pedal = typeof v.pedal === "number" ? v.pedal : v.pedal_e;
      reportLines.push(
        `  ${name}: الثانية ${s.t} (${s.clock}) | الدعسة ${shown(pedal, 1, "%")} | المطلوبة ${shown(v.throttle_cmd, 1, "%")} | الفعلية ${shown(v.throttle, 1, "%")} | الدوران ${shown(v.rpm, 0, "rpm")} | فرق المجموعات ${shown(v.mod_delta, 2, "V")} | حد التفريغ ${shown(v.dis_lim, 1, "A")}`
      );
    }
    reportLines.push(
      "  لا حكم هنا: مقاييس الثلاثة ليست واحدة، وتُقرأ تباعاً لا معاً، وكمبيوتر الهايبرد يحرّك الثروتل بغير مطابقة الدعسة. قابلها بتسجيل آخر في الظروف نفسها."
    );

    reportLines.push("");
    reportLines.push("--- 2. أكواد الأعطال في البداية والنهاية ---");
    const fmtCodes = (res, fallbackNote) => {
      if (!res) return `  ${fallbackNote || "غير مقروء"}`;
      if (res.entries.length === 0) {
        return res.unread.length > 0
          ? `  لا أكواد في الوحدات المستجيبة (غير مقروء: ${res.unread.join("، ")})`
          : "  لا توجد أكواد مسجلة";
      }
      return res.entries
        .map((e) => `  ${e.addr || e.ecu} ${e.code} [${(e.labels || e.lists || []).join("+")}] (${Engine.codeStateArabic(e)}): ${e.info.text}`)
        .join("\n");
    };
    reportLines.push("أكواد بداية الرحلة:");
    reportLines.push(fmtCodes(startCodesResult, "لم تُقرأ"));
    reportLines.push("أكواد نهاية الرحلة:");
    reportLines.push(fmtCodes(endCodesResult, endCodesNote));

    if (events.length > 0) {
      reportLines.push("");
      reportLines.push("--- 3. الأحداث والعلامات وتغيرات الأكواد أثناء الرحلة ---");
      for (const ev of events) {
        reportLines.push(`  [${ev.t.toFixed(1)} ث | ${ev.clock}] (${ev.type}) ${ev.detail}`);
        if (ev.nearValues) {
          reportLines.push(`      القراءات لحظتها: ${ev.nearValues}`);
        }
      }
    }

    reportLines.push("");
    reportLines.push("--- 4. ملخص القراءات المسجلة (الأدنى / المتوسط / الأعلى) ---");
    for (const col of TRIP_COLUMNS) {
      const st = colStats[col.key];
      if (!st) {
        if (fast && !FAST_KEYS.includes(col.key)) continue;
        if (THROTTLE_PIDS.some((p) => p.key === col.key)) {
          reportLines.push(`  ${col.label}: ${throttleSupport[col.key] === false ? "غير مدعوم في كمبيوتر المحرك" : "غير مقروء"}`);
        }
        if (col.key === "lambda") {
          reportLines.push(
            `  ${col.label}: ${lambdaSupported === false ? "غير مدعوم في كمبيوتر المحرك (0124)، فحُسب الوقود بخليط مثالي" : "غير مقروء"}`
          );
        }
        continue;
      }
      reportLines.push(
        `  ${st.label}: أدنى ${st.min.toFixed(st.digits)} | متوسط ${st.avg.toFixed(st.digits)} | أعلى ${st.max.toFixed(st.digits)}`
      );
    }

    return {
      id: `trip_${Date.now()}`,
      startedIso,
      endedIso,
      durationSec: Math.round(durationSec),
      samplesCount: samples.length,
      markersCount,
      watchParked,
      fast,
      note,
      carSummary: car.summary,
      maskedVin: car.maskedVin,
      distanceKm: Number(distanceKm.toFixed(3)),
      distanceMi: Number(distanceMi.toFixed(3)),
      engineFuelLitres: Number(engineFuelLitres.toFixed(4)),
      engineKmPerL: engineKmPerL ? Number(engineKmPerL.toFixed(2)) : null,
      engineMpg: engineMpg ? Number(engineMpg.toFixed(2)) : null,
      usedIdealLambda,
      urgentFindings,
      loadWarnings,
      plainFacts,
      persistentHeatWarnings,
      colStats,
      events,
      endCodesNote,
      reportText: reportLines.join("\n"),
      dataCsv,
      rawCsv
    };
  }

  const api = {
    KM_PER_MILE,
    LIMITS,
    TRIP_COLUMNS,
    TripSession,
    readOneTripSample,
    checkThrottleReadings,
    throttleCheckText,
    buildCompletedTripRecord
  };

  root.FordTripRecorder = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
