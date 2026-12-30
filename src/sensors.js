"use strict";

/**
 * شاشة الحساسات الحية ونطاقاتها المرجعية لفورد إسكيب الهجينة (2005-2008) — الإصدار v0.3.0
 * تلتزم بقرارات كراجي الصارمة:
 * 1. عرض القراءة + النطاق المرجعي + شرط انطباق النطاق فقط (بلا كلمات «سليم / تالف» وبلا ألوان تقييم).
 * 2. كل نطاق موثق المصدر (فورد / فيزياء / سجلات ملاك إسكيب الهجينة مع التصريح بذلك)، وما لا مصدر له يكتب «النطاق الطبيعي غير معروف رسمياً». لا شيء من تويوتا.
 * 3. القراءة الحية تعمل والسيارة واقفة فقط (تتوقف تلقائياً فور رصد سرعة > 2 كم/س أو بعد 15 دقيقة أو عند مغادرة التبويب).
 * 4. عند الضغط على أي حساس: يعرض وظيفته ومصدر نطاقه والخطوات العملية مرتبة بالأرخص أولاً إن خرجت القراءة عن النطاق.
 */

(function (root) {
  const Engine =
    root.FordDiagEngine ||
    (typeof require === "function" ? require("./diag-engine.js") : null);

  function u16(d, i = 0) {
    return ((d[i] & 0xff) << 8) | (d[i + 1] & 0xff);
  }

  function s16(d, i = 0) {
    const v = u16(d, i);
    return v >= 0x8000 ? v - 0x10000 : v;
  }

  function findSeq(arr, head) {
    for (let i = 0; i + head.length <= arr.length; i++) {
      let ok = true;
      for (let j = 0; j < head.length; j++) {
        if ((arr[i + j] & 0xff) !== head[j]) {
          ok = false;
          break;
        }
      }
      if (ok) return i;
    }
    return -1;
  }

  function extractTail(arr, head) {
    const idx = findSeq(arr, head);
    if (idx < 0) return null;
    const tail = arr.slice(idx + head.length);
    if (tail.length === 0) return null;
    if (tail.length > 1 && (tail.every((b) => b === 0x00) || tail.every((b) => b === 0xff))) {
      return null;
    }
    return tail;
  }

  /**
   * كتالوج حساسات فورد إسكيب الهجينة (2005-2008).
   */
  const SENSOR_GROUPS = [
    {
      id: "hv_battery",
      title: "1. بطارية الهايبرد عالية الجهد (وحدة 745)",
      sensors: [
        {
          key: "soc",
          name: "نسبة شحن بطارية الهايبرد (SoC)",
          ecu: "745",
          req: "224923",
          unit: "%",
          digits: 1,
          normalRange: "40 إلى 60 % (قرب 53 %)",
          condition: "في التشغيل المعتاد",
          source: "سجلات ملاك إسكيب الهجينة (غير منشور رسمياً من فورد)",
          about: "النسبة المئوية لشحن حزمة بطارية النيكل (250 خلية) كما يحسبها كمبيوتر البطارية TBCM.",
          ifOutside: "إن بقيت منخفضة جداً (< 25%) أو مرتفعة جداً (> 85%) بعد تشغيل المحرك عدة دقائق: افحص بطارية 12V أولاً، ثم افحص قدرة الحزمة على الشحن لدى مختص هايبرد."
        },
        {
          key: "pack_v",
          name: "فولتية حزمة بطارية الهايبرد",
          ecu: "745",
          req: "22490B",
          unit: "V",
          digits: 1,
          normalRange: "300 إلى 385 V",
          condition: "في وضع ON أو READY (يرتفع مع الشحن)",
          source: "الجهد الاسمي للحزمة 330V (دليل فورد) ونطاق التشغيل من سجلات الملاك",
          about: "الجهد الكلي لحزمة بطارية الجهد العالي مقروءاً من كمبيوتر البطارية 745.",
          ifOutside: "قارنها بقراءة الفولتية من كمبيوتر القير (7E1). إن كانت منخفضة جداً بعد وقوف أسابيع فقد تكون الحزمة مفرغة؛ لا تلمس أي كوابل برتقالية."
        },
        {
          key: "mod_delta",
          name: "فرق جهد مجموعات البطارية",
          ecu: "745",
          req: "22A911",
          unit: "V",
          digits: 2,
          normalRange: "النطاق الطبيعي غير معروف رسمياً (شُوهد 0.05 إلى 0.30 V)",
          condition: "أثناء الوقوف والاستقرار",
          source: "لا تنشر فورد حداً رسمياً؛ الرقم الإرشادي من سجلات الملاك",
          about: "الفرق بين أعلى وأدنى مجموعة خلايا مقاسة في الحزمة.",
          ifOutside: "القراءة العالية الثابتة أو المتزايدة (مثلاً فوق 1.0 - 1.5 V) تشير لضعف إحدى وحدات البطارية وعدم توازن الحزمة؛ اعرض السجل على مختص هايبرد."
        },
        {
          key: "mod_tmax",
          name: "أعلى حرارة في خلايا البطارية",
          ecu: "745",
          req: "224911",
          unit: "°C",
          digits: 0,
          normalRange: "15 إلى 45 °C",
          condition: "في الأجواء المعتدلة وتهوية سليمة",
          source: "تقدير ملاك إسكيب الهجينة (تبدأ الحماية بتقليل العزم فوق 50°C والفصل قرب 60°C)",
          about: "قراءة أسخن حساس حرارة داخل صندوق بطارية الهايبرد.",
          ifOutside: "إن تجاوزت 48-50°C: تفقّد أولاً عدم تغطية فتحات التهوية في الصندوق الخلفي، ثم نظّف فلتر هواء البطارية خلف الديكور الخلفي الأيسر، ثم افحص مروحتي البطارية وتكييفها."
        },
        {
          key: "mod_tavg",
          name: "متوسط حرارة خلايا البطارية",
          ecu: "745",
          req: "224911",
          unit: "°C",
          digits: 0,
          normalRange: "15 إلى 45 °C",
          condition: "بين الأدنى والأعلى دائماً",
          source: "تقدير ملاك إسكيب الهجينة (بإصلاح كراجي لاختيار البايت المتوسط)",
          about: "متوسط حرارة وحدات البطارية.",
          ifOutside: "قارنها بحرارة المقصورة وبقية حساسات الحرارة بعد وقوف السيارة طوال الليل."
        },
        {
          key: "mod_tmin",
          name: "أدنى حرارة في خلايا البطارية",
          ecu: "745",
          req: "224911",
          unit: "°C",
          digits: 0,
          normalRange: "15 إلى 45 °C",
          condition: "في الأجواء المعتدلة (تكون أقل شتاءً عند البداية)",
          source: "تقدير ملاك إسكيب الهجينة",
          about: "قراءة أبرد حساس حرارة داخل صندوق بطارية الهايبرد.",
          ifOutside: "تحت 25°C تكون البطارية باردة فتقلل السيارة تيار الشحن تلقائياً لحمايتها (طبيعي في الشتاء)."
        },
        {
          key: "batt_temp_spread",
          name: "فرق الحرارة داخل البطارية (الأعلى - الأدنى)",
          ecu: "محسوب",
          req: "224911",
          unit: "°C",
          digits: 0,
          normalRange: "0 إلى 5 °C (ينبّه التطبيق من 10 °C)",
          condition: "في الظروف المستقرة",
          source: "تقدير ملاك إسكيب الهجينة",
          about: "مدى تجانس التبريد بين أطراف حزمة البطارية.",
          ifOutside: "الفرق الكبير المستمر (10°C فأكثر) يشير غالباً لانسداد مجرى هواء من جهة واحدة، أو توقف إحدى المروحتين، أو انحراف أحد حساسات الحرارة."
        },
        {
          key: "chg_lim",
          name: "حد تيار الشحن المسموح للبطارية",
          ecu: "745",
          req: "22A912",
          unit: "A",
          digits: 1,
          normalRange: "نحو 60 إلى 70 A",
          condition: "والبطارية دافئة (فوق 25°C) وغير ممتلئة (< 65%)",
          source: "سجل ملاك إسكيب الهجينة لسيارة سليمة",
          about: "أقصى تيار شحن يسمح به كمبيوتر البطارية في هذه اللحظة.",
          ifOutside: "انخفاضه والبطارية باردة (< 25°C كما في الصباح) أو ممتلئة سلوك طبيعي تماماً؛ أما انخفاضه والبطارية دافئة وبشحن متوسط فيعني أن الكمبيوتر يحمي الحزمة."
        },
        {
          key: "dis_lim",
          name: "حد تيار التفريغ المسموح للبطارية",
          ecu: "745",
          req: "22A90F",
          unit: "A",
          digits: 1,
          normalRange: "نحو 60 إلى 70 A",
          condition: "والبطارية دافئة (فوق 25°C) وليست منخفضة الشحن",
          source: "سجل ملاك إسكيب الهجينة لسيارة سليمة",
          about: "أقصى تيار سحب يسمح به كمبيوتر البطارية لمساعدة المحرك.",
          ifOutside: "إن بقي منخفضاً جداً (< 30A) بعد دفء البطارية وبشحن قريب من 50% فافحص أكواد البطارية وحرارتها."
        }
      ]
    },
    {
      id: "transaxle_mecs",
      title: "2. القير الهجين وتبريد الإلكترونيات (وحدة 7E1)",
      sensors: [
        {
          key: "mect",
          name: "حرارة سائل تبريد إلكترونيات الهايبرد (MECS)",
          ecu: "7E1",
          req: "224983",
          unit: "°C",
          digits: 0,
          normalRange: "أقل أو يساوي 65 °C",
          condition: "في كل الأوقات (وقرب حرارة الجو + 11°C عند الاستقرار)",
          source: "دليل فحص فورد (Ford 2009 Pinpoint Test DN)",
          about: "حرارة دورة التبريد المستقلة الخاصة بالعاكس وإلكترونيات القير الهجين (مضخة استدعاء 14S19).",
          ifOutside: "إن تجاوزت 65°C: افحص فوراً دوران مضخة تبريد الإلكترونيات الكهربائية (يجب أن تدور باستمرار مع فتح السويتش RUN)، وفيوزها وكتاوتها ومستوى قربة التبريد الصغيرة."
        },
        {
          key: "tft",
          name: "حرارة زيت القير الهجين (eCVT)",
          ecu: "7E1",
          req: "221674",
          unit: "°C",
          digits: 1,
          normalRange: "النطاق الطبيعي غير معروف رسمياً",
          condition: "تقارب حرارة الجو قبل التشغيل وترتفع تدريجياً",
          source: "معادلة ScanGauge لملاك إسكيب الهجينة",
          about: "درجة حرارة زيت ناقل الحركة الهجين eCVT.",
          ifOutside: "عند البرودة الصباحية يجب أن تقارب حرارة المحرك والجو؛ الارتفاع المفرط يتطلب فحص مستوى ونظافة زيت القير ودورة التبريد."
        },
        {
          key: "mot_t",
          name: "حرارة ملف محرك الدفع الكهربائي",
          ecu: "7E1",
          req: "224970",
          unit: "°C",
          digits: 0,
          normalRange: "النطاق الطبيعي غير معروف رسمياً",
          condition: "تتبع حرارة القير والحمل",
          source: "معادلة ScanGauge لملاك إسكيب الهجينة",
          about: "درجة حرارة ملفات محرك الجر الكهربائي الرئيسي داخل القير.",
          ifOutside: "قارنها بحرارة ملف المولّد وزيت القير وحرارة MECS؛ السخونة العالية تبدأ غالباً من ضعف مضخة تبريد الإلكترونيات."
        },
        {
          key: "gen_t",
          name: "حرارة ملف المولّد الكهربائي",
          ecu: "7E1",
          req: "224972",
          unit: "°C",
          digits: 0,
          normalRange: "النطاق الطبيعي غير معروف رسمياً",
          condition: "تتبع حرارة القير وشحن البطارية",
          source: "معادلة ScanGauge لملاك إسكيب الهجينة",
          about: "درجة حرارة ملفات المولّد الكهربائي (الذي يشغّل محرك البنزين ويشحن البطارية).",
          ifOutside: "افحص دورة تبريد الإلكترونيات MECS ومستوى زيت القير إن ارتفعت بشكل غير معتاد."
        },
        {
          key: "pack_v_tcm",
          name: "فولتية بطارية الهايبرد (كما يراها القير)",
          ecu: "7E1",
          req: "22490B",
          unit: "V",
          digits: 1,
          normalRange: "مطابقة لفولتية 745 (ضمن ±10 V)",
          condition: "في وضع READY (عند إغلاق كونتاكتور البطارية)",
          source: "فيزياء الدائرة الكهربائية",
          about: "جهد خط الجهد العالي الواصل إلى العاكس في القير.",
          ifOutside: "إن كانت 0V أو أقل بكثير من قراءة 745 والسيارة في وضع ON غير READY فهذا لأن الكونتاكتور مفتوح؛ أما في READY فيجب أن تتطابقا."
        }
      ]
    },
    {
      id: "supply_12v",
      title: "3. تغذية 12 فولت ومحوّل DC/DC",
      sensors: [
        {
          key: "aux_v",
          name: "فولتية نظام 12V عند كمبيوتر المحرك",
          ecu: "7E0",
          req: "0142",
          unit: "V",
          digits: 2,
          normalRange: "13.50 إلى 14.50 V (أو 12.0-12.6 V على ON فقط)",
          condition: "والسيارة شغالة في وضع READY",
          source: "مواصفات نظام الشحن فورد",
          about: "الجهد الواصل لوحدات التحكم من بطارية 12V ومحوّل الشحن DC/DC.",
          ifOutside: "أقل من 13.0V في وضع READY يعني عدم شحن محوّل DC/DC؛ وأقل من 12.0V على السويتش ON يعني ضعف بطارية 12V أو تكلس أقطابها."
        },
        {
          key: "port_v",
          name: "فولتية منفذ الفحص OBD (من القطعة)",
          ecu: "ELM",
          req: "ATRV",
          unit: "V",
          digits: 2,
          normalRange: "قريبة من قراءة 0142 (ضمن ±0.3 V)",
          condition: "دائماً",
          source: "قياس قطعة KONNWEI المباشر",
          about: "فولتية التغذية على سن 16 في فيشة OBD.",
          ifOutside: "الفرق الكبير بينها وبين 0142 قد يدل على ضعف تأريض أو مقاومة في الظفيرة، مع ملاحظة أن بعض القطع تقرأ بفارق معايرة طفيف (±0.2V)."
        }
      ]
    },
    {
      id: "engine_fuel",
      title: "4. المحرك، الهواء، وتصحيح الوقود (وحدة 7E0)",
      sensors: [
        {
          key: "p05",
          pid: 0x05,
          name: "حرارة سائل تبريد المحرك",
          ecu: "7E0",
          req: "0105",
          unit: "°C",
          digits: 0,
          normalRange: "80 إلى 100 °C",
          condition: "بعد إحماء المحرك الكامل",
          source: "مواصفات OBD القياسية لفورد",
          about: "درجة حرارة المحرك (مشتقة في محرك 2.3L من حساس حرارة رأس الأسطوانات CHT).",
          ifOutside: "بقاء الحرارة تحت 70°C بعد تشغيل طويل يشير لبلف حرارة (ترموستات) عالق مفتوحاً؛ وفوق 105°C افحص مستوى الماء والمراوح فوراً."
        },
        {
          key: "p0C",
          pid: 0x0c,
          name: "سرعة دوران المحرك (RPM)",
          ecu: "7E0",
          req: "010C",
          unit: "rpm",
          digits: 0,
          normalRange: "0 (توقف هجين) أو 950 إلى 1500 rpm",
          condition: "والسيارة واقفة في P",
          source: "سلوك تشغيل فورد إسكيب الهجينة",
          about: "عدد دورات محرك البنزين في الدقيقة.",
          ifOutside: "تذبذب الدوران أو ارتفاعه الشديد عند الدفء يستدعي فحص تهريب هواء السحب ونظافة البوابة الإلكترونية."
        },
        {
          key: "p04",
          pid: 0x04,
          name: "حمل المحرك المحسوب",
          ecu: "7E0",
          req: "0104",
          unit: "%",
          digits: 1,
          normalRange: "15 إلى 40 %",
          condition: "أثناء دوران المحرك في P (يرتفع عند شحن البطارية)",
          source: "مرجع OBD العام (يرتفع في الهايبرد لأن المولّد يحمّل المحرك لشحن البطارية)",
          about: "نسبة الحمل الحالي على محرك البنزين.",
          ifOutside: "تذكّر أن محرك الهايبرد في وضع الوقوف قد يعمل بحمل أعلى من السيارة العادية لأنه يدير المولّد لشحن البطارية."
        },
        {
          key: "p06",
          pid: 0x06,
          name: "تصحيح الوقود القصير (STFT B1)",
          ecu: "7E0",
          req: "0106",
          unit: "%",
          digits: 1,
          normalRange: "-10 إلى +10 %",
          condition: "والمحرك دافئ في حلقة مغلقة",
          source: "مرجع فورد OBD",
          about: "التعديل اللحظي السريع لكمية البنزين بناءً على قراءة حساس الأكسجين.",
          ifOutside: "القيم الموجبة العالية (+12% فأكثر) تعني خليطاً فقيراً (هواء غير محسوب أو ضعف وقود)، والسالبة العالية تعني خليطاً غنياً."
        },
        {
          key: "p07",
          pid: 0x07,
          name: "تصحيح الوقود الطويل (LTFT B1)",
          ecu: "7E0",
          req: "0107",
          unit: "%",
          digits: 1,
          normalRange: "-10 إلى +10 %",
          condition: "والمحرك دافئ",
          source: "مرجع فورد OBD",
          about: "التصحيح المتعلَّم والمخزن في ذاكرة كمبيوتر المحرك لتعويض انحراف الخليط المستمر.",
          ifOutside: "خارج ±12%: افحص أولاً خراطيم الهواء والفاكيوم بعد حساس MAF من التشقق، ثم نظّف حساس MAF بمنظف مخصص، ثم افحص ضغط الوقود."
        },
        {
          key: "total_trim",
          name: "مجموع تصحيح الوقود (STFT + LTFT)",
          ecu: "محسوب",
          req: "0106+0107",
          unit: "%",
          digits: 1,
          normalRange: "-10 إلى +10 %",
          condition: "والمحرك دافئ ومستقر",
          source: "قاعدة فحص خليط الوقود (ينبّه الفحص الشامل من ±12%)",
          about: "إجمالي نسبة التصحيح الفعلي التي يضيفها أو ينقصها كمبيوتر المحرك الآن.",
          ifOutside: "في فحص سيارتك يوم 25 ديسمبر كان المجموع +14% إلى +16% (خليط فقير): ابدأ دائماً بفحص تهريب خراطيم الهواء وتنظيف حساس MAF قبل أي قطعة مكلفة."
        },
        {
          key: "p10",
          pid: 0x10,
          name: "معدل تدفق الهواء الداخل (MAF)",
          ecu: "7E0",
          req: "0110",
          unit: "g/s",
          digits: 2,
          normalRange: "النطاق الطبيعي غير معروف رسمياً لهذا المحرك",
          condition: "أثناء دوران المحرك (0 والمحرك متوقف)",
          source: "PID قياسي 0110",
          about: "كتلة الهواء الداخلة للمحرك بالغرام في الثانية.",
          ifOutside: "إن كانت القراءة 0.0 والمحرك دائر أو فوق 150 g/s في الخمول فافحص فيشة حساس MAF وأسلاكه ونظافته."
        },
        {
          key: "p0B",
          pid: 0x0b,
          name: "ضغط مشعب السحب (MAP)",
          ecu: "7E0",
          req: "010B",
          unit: "kPa",
          digits: 0,
          normalRange: "90-102 والمحرك متوقف | 25-45 عند الخمول",
          condition: "حسب حالة دوران المحرك والارتفاع عن سطح البحر",
          source: "فيزياء الضغط الجوي وخلخلة السحب",
          about: "الضغط المطلق داخل ثلاجة المحرك.",
          ifOutside: "والمحرك متوقف يجب أن يساوي الضغط الجوي (0133)؛ وارتفاعه عند الخمول الدافئ قد يدل على تهريب فاكيوم."
        },
        {
          key: "p0F",
          pid: 0x0f,
          name: "حرارة الهواء الداخل للمحرك (IAT)",
          ecu: "7E0",
          req: "010F",
          unit: "°C",
          digits: 0,
          normalRange: "قريبة من حرارة الجو (وترتفع قليلاً تحت الغطاء)",
          condition: "عند التشغيل البارد تتفق مع بقية الحساسات",
          source: "فيزياء الحرارة",
          about: "درجة حرارة الهواء المار في مدخل السحب.",
          ifOutside: "قراءة -40°C أو فوق 120°C تعني فصلاً في الفيشة أو التماساً في السلك."
        },
        {
          key: "p46",
          pid: 0x46,
          name: "حرارة الهواء الخارجي (Ambient)",
          ecu: "7E0",
          req: "0146",
          unit: "°C",
          digits: 0,
          normalRange: "قريبة من حرارة الطقس الفعلية",
          condition: "دائماً",
          source: "فيزياء الحرارة",
          about: "حرارة الجو الخارجي المحسوبة لدى كمبيوتر المحرك.",
          ifOutside: "قراءة -40°C تدل على فصل فيشة حساس الحرارة الخارجي."
        },
        {
          key: "p11",
          pid: 0x11,
          name: "فتحة البوابة الإلكترونية (Throttle)",
          ecu: "7E0",
          req: "0111",
          unit: "%",
          digits: 1,
          normalRange: "النطاق الطبيعي غير معروف رسمياً (شُوهد 12 إلى 24 %)",
          condition: "عند الخمول أو فتح السويتش دون دعس",
          source: "ملاحظات عامة",
          about: "نسبة فتح صمام البوابة الإلكترونية.",
          ifOutside: "تراكم الكربون حول البوابة يرفع نسبة الفتح عند الخمول؛ تُنظف بمنظف بوابات دون دفع القرص باليد عنوة."
        },
        {
          key: "p0E",
          pid: 0x0e,
          name: "زاوية تقديم شرارة الإشعال",
          ecu: "7E0",
          req: "010E",
          unit: "درجة",
          digits: 1,
          normalRange: "5 إلى 22 درجة",
          condition: "عند الخمول الدافئ المستقر",
          source: "مرجع OBD العام",
          about: "توقيت إطلاق الشرارة قبل النقطة الميتة العليا.",
          ifOutside: "يتغير تلقائياً أثناء تسخين دبة التلوث وعند تغير حمل المولّد."
        },
        {
          key: "p24",
          pid: 0x24,
          name: "معامل خليط حساس الأكسجين الأمامي (Lambda)",
          ecu: "7E0",
          req: "0124",
          unit: "λ",
          digits: 3,
          normalRange: "0.980 إلى 1.020",
          condition: "والمحرك دافئ ومستقر",
          source: "نسبة الخليط المثالي (1.000 = 14.7:1)",
          about: "نسبة الهواء للوقود الفعلية المقاسة بحساس النطاق الواسع الأمامي.",
          ifOutside: "أعلى من 1.05 باستمرار = فقير؛ أقل من 0.95 باستمرار = غني."
        },
        {
          key: "p14",
          pid: 0x14,
          name: "فولتية حساس الأكسجين الأمامي (B1S1)",
          ecu: "7E0",
          req: "0114",
          unit: "V",
          digits: 2,
          normalRange: "يتردد بين 0.10 و 0.90 V",
          condition: "والمحرك دافئ (في السيارات المزودة بحساس ضيق النطاق)",
          source: "مواصفات حساس الأكسجين القياسية",
          about: "إشارة حساس الأكسجين الأمامي إن كان من النوع التقليدي.",
          ifOutside: "ثباته التام على 0.00V أو فوق 1.00V بعد الدفء يستدعي فحص الفيشة وتهريب العادم."
        },
        {
          key: "p15",
          pid: 0x15,
          name: "فولتية حساس الأكسجين الخلفي (B1S2)",
          ecu: "7E0",
          req: "0115",
          unit: "V",
          digits: 2,
          normalRange: "0.50 إلى 0.85 V (شبه مستقر)",
          condition: "بعد سخونة دبة التلوث واستقرار الدوران",
          source: "مرجع OBD العام",
          about: "حساس مراقبة كفاءة دبة التلوث خلفها.",
          ifOutside: "تذبذبه السريع بنفس شكل الحساس الأمامي بعد السخونة قد يشير لضعف دبة التلوث (يرتبط بالكود P0420)."
        }
      ]
    },
    {
      id: "evap_misc",
      title: "5. بخار الوقود (EVAP)، العادم، وفحص التطابق البارد",
      sensors: [
        {
          key: "p2E",
          pid: 0x2e,
          name: "أمر فتح صمام تصريف البخار (Purge)",
          ecu: "7E0",
          req: "012E",
          unit: "%",
          digits: 1,
          normalRange: "0 % بارداً، و0 إلى 100 % متقطعاً دافئاً",
          condition: "حسب دورة سحب بخار الوقود",
          source: "منطق عمل نظام EVAP",
          about: "نسبة فتح صمام سحب أبخرة البنزين من علبة الفحم إلى المحرك (مهم مع الكود P0457).",
          ifOutside: "إن كان الصمام عالقاً مفتوحاً ميكانيكياً فقد يسبب صعوبة تشغيل بعد تعبئة البنزين واختلال تصحيح الوقود."
        },
        {
          key: "p32",
          pid: 0x32,
          name: "ضغط بخار خزان الوقود (EVAP)",
          ecu: "7E0",
          req: "0132",
          unit: "Pa",
          digits: 1,
          normalRange: "قرب 0 Pa عند فتح غطاء الخزان",
          condition: "بلا سحب فاكيوم نشط",
          source: "فيزياء الضغط (مهم لتتبع عطل P0457)",
          about: "فرق الضغط داخل خزان الوقود مقارنة بالضغط الجوي.",
          ifOutside: "يساعد الميكانيكي في التأكد من إحكام غطاء البنزين وعمل صمامَي Purge و Vent."
        },
        {
          key: "p2F",
          pid: 0x2f,
          name: "مستوى الوقود في الخزان",
          ecu: "7E0",
          req: "012F",
          unit: "%",
          digits: 0,
          normalRange: "0 إلى 100 %",
          condition: "حسب كمية البنزين",
          source: "عوامة الخزان",
          about: "نسبة امتلاء خزان الوقود (لا يُجري كمبيوتر فورد فحص تسرب EVAP عادةً إن كان الخزان أقل من 15% أو أكثر من 85%).",
          ifOutside: "تذبذب القراءة الشديد والسيارة واقفة يشير لاهتراء مقاومة عوامة البنزين."
        },
        {
          key: "p33",
          pid: 0x33,
          name: "الضغط الجوي (Barometric)",
          ecu: "7E0",
          req: "0133",
          unit: "kPa",
          digits: 0,
          normalRange: "88 إلى 102 kPa (نحو 90-93 في عمّان)",
          condition: "حسب ارتفاع المنطقة عن سطح البحر",
          source: "فيزياء الغلاف الجوي",
          about: "الضغط الجوي المحيط بالسيارة.",
          ifOutside: "انحرافه الكبير عن ضغط منطقتك يؤثر على حسابات الهواء والوقود."
        },
        {
          key: "p3C",
          pid: 0x3c,
          name: "حرارة دبة التلوث المقدّرة (B1S1)",
          ecu: "7E0",
          req: "013C",
          unit: "°C",
          digits: 0,
          normalRange: "350 إلى 800 °C",
          condition: "بعد الإحماء (تقدير حسابي من الكمبيوتر)",
          source: "مرجع OBD العام",
          about: "درجة الحرارة التقديرية لدبة التلوث.",
          ifOutside: "تجاوز 850-900°C يحدث غالباً عند وجود تقطيع إشعال (Misfire) يحرق الوقود داخل العادم."
        },
        {
          key: "cold_temp_spread",
          name: "أقصى فرق بين حساسات الحرارة الستة",
          ecu: "محسوب",
          req: "مقارنة باردة",
          unit: "°C",
          digits: 1,
          normalRange: "ضمن 0 إلى 5 °C",
          condition: "فقط قبل أول تشغيل صباحي بعد وقوف السيارة طوال الليل",
          source: "توازن الحرارة الفيزيائي (المحرك، الهواء، الجو، البطارية، MECS، القير)",
          about: "يقارن حساسات الحرارة ببعضها لكشف أي حساس منحرف وهي باردة تماماً (أما بعد دوران المحرك فيرتفع الفرق طبيعياً).",
          ifOutside: "إن فحصت السيارة صباحاً على السويتش ON قبل أي تشغيل ووجدت حساساً واحداً يبتعد بأكثر من 8-10°C عن بقية الحساسات فافحص فيشة ذلك الحساس."
        }
      ]
    }
  ];

  const PID_DECODERS = {
    0x04: (d) => (d[0] * 100.0) / 255.0,
    0x05: (d) => d[0] - 40,
    0x06: (d) => (d[0] * 100.0) / 128.0 - 100.0,
    0x07: (d) => (d[0] * 100.0) / 128.0 - 100.0,
    0x0b: (d) => d[0],
    0x0c: (d) => u16(d, 0) / 4.0,
    0x0d: (d) => d[0],
    0x0e: (d) => d[0] / 2.0 - 64.0,
    0x0f: (d) => d[0] - 40,
    0x10: (d) => u16(d, 0) / 100.0,
    0x11: (d) => (d[0] * 100.0) / 255.0,
    0x14: (d) => d[0] / 200.0,
    0x15: (d) => d[0] / 200.0,
    0x1f: (d) => u16(d, 0),
    0x21: (d) => u16(d, 0),
    0x24: (d) => (u16(d, 0) * 2.0) / 65536.0,
    0x2e: (d) => (d[0] * 100.0) / 255.0,
    0x2f: (d) => (d[0] * 100.0) / 255.0,
    0x32: (d) => s16(d, 0) / 4.0,
    0x33: (d) => d[0],
    0x3c: (d) => u16(d, 0) / 10.0 - 40.0,
    0x42: (d) => u16(d, 0) / 1000.0,
    0x46: (d) => d[0] - 40
  };

  async function getSupportedMode01Set(elm) {
    if (elm._supported01Set) return elm._supported01Set;
    const supported = new Set();
    await elm.setEcu("7E0");
    for (const base of [0x00, 0x20, 0x40]) {
      const hex = base.toString(16).toUpperCase().padStart(2, "0");
      const r = await elm.query("01" + hex, 3500);
      const tail = extractTail(r, [0x41, base]);
      if (!tail || tail.length < 4) break;
      const mask =
        (((tail[0] & 0xff) * 16777216) +
          ((tail[1] & 0xff) << 16) +
          ((tail[2] & 0xff) << 8) +
          (tail[3] & 0xff)) >>>
        0;
      for (let n = 0; n < 32; n++) {
        if (((mask >>> (31 - n)) & 1) !== 0) {
          supported.add(base + n + 1);
        }
      }
      if ((mask & 1) === 0) break;
    }
    if (supported.size > 0) {
      elm._supported01Set = supported;
    }
    return supported;
  }

  /**
   * قراءة دورة واحدة كاملة لجميع الحساسات.
   * افتراضياً تتوقف عند السرعة > 2 كم/س حماية للسائق من الانشغال بالجدول، إلا إذا فُعّل وضع المرافق (allowMoving).
   */
  async function readSensorsRound(elm, opts = {}) {
    const allowMoving = Boolean(opts && opts.allowMoving);
    const t0 = Date.now();
    const values = {};

    // 1. فحص السرعة أولاً على 7E0
    await elm.setEcu("7E0");
    let speedKmh = 0;
    const rSpd = extractTail(await elm.query("010D", 3000), [0x41, 0x0d]);
    if (rSpd && rSpd.length >= 1) {
      speedKmh = rSpd[0];
    }
    values.speed_kmh = speedKmh;
    if (speedKmh > 2 && !allowMoving) {
      return {
        movingStopped: true,
        speedKmh,
        durationMs: Date.now() - t0,
        timestamp: Date.now(),
        values
      };
    }

    // 2. قراءة فولتية المنفذ من القطعة
    const atrvLines = await elm.cmd("ATRV", 2500);
    const atrvTxt = atrvLines.join(" ").trim();
    const portNum = parseFloat(atrvTxt.replace(/[^0-9.]/g, ""));
    values.port_v = !Number.isNaN(portNum) && portNum >= 6 && portNum <= 18 ? portNum : null;

    // 3. قراءة الحساسات القياسية المدعومة على 7E0
    const sup = await getSupportedMode01Set(elm);
    await elm.setEcu("7E0");

    const wantedPids = [
      0x04, 0x05, 0x06, 0x07, 0x0b, 0x0c, 0x0e, 0x0f,
      0x10, 0x11, 0x14, 0x15, 0x24, 0x2e, 0x2f, 0x32, 0x33, 0x3c, 0x42, 0x46
    ];

    for (const pid of wantedPids) {
      if (sup.size > 0 && !sup.has(pid)) {
        const key = pid === 0x42 ? "aux_v" : "p" + pid.toString(16).toUpperCase().padStart(2, "0");
        values[key] = null;
        continue;
      }
      const hex = pid.toString(16).toUpperCase().padStart(2, "0");
      const tail = extractTail(await elm.query("01" + hex, 3000), [0x41, pid]);
      let decoded = null;
      if (tail) {
        try {
          decoded = PID_DECODERS[pid](tail);
        } catch (_) {
          decoded = null;
        }
      }
      if (pid === 0x42) values.aux_v = decoded;
      else values["p" + hex] = decoded;
    }

    if (values.p06 !== null && values.p06 !== undefined && values.p07 !== null && values.p07 !== undefined) {
      values.total_trim = values.p06 + values.p07;
    } else {
      values.total_trim = null;
    }

    // 4. قراءة حساسات بطارية الهايبرد (745) والقير (7E1)
    if (elm.can11) {
      await elm.setEcu("745");
      let t = extractTail(await elm.query("224923", 3500), [0x62, 0x49, 0x23]);
      values.soc = t && t.length >= 2 ? (u16(t, 0) * 100.0) / 65536.0 : null;

      t = extractTail(await elm.query("22490B", 3500), [0x62, 0x49, 0x0b]);
      values.pack_v = t && t.length >= 2 ? Engine.packVolts(u16(t, 0), true) : null;

      t = extractTail(await elm.query("22A911", 3500), [0x62, 0xa9, 0x11]);
      values.mod_delta = t && t.length >= 1 ? t[0] * 0.05 : null;

      t = extractTail(await elm.query("224911", 3500), [0x62, 0x49, 0x11]);
      if (t && t.length >= 2) {
        const mt = Engine.decodeModuleTemps(t);
        values.mod_tmax = mt.max;
        values.mod_tmin = mt.min;
        values.mod_tavg = mt.avg;
        values.batt_temp_spread =
          mt.max !== null && mt.min !== null ? mt.max - mt.min : null;
      } else {
        values.mod_tmax = null;
        values.mod_tmin = null;
        values.mod_tavg = null;
        values.batt_temp_spread = null;
      }

      t = extractTail(await elm.query("22A912", 3500), [0x62, 0xa9, 0x12]);
      values.chg_lim = t && t.length >= 1 ? t[0] * 0.5 : null;

      t = extractTail(await elm.query("22A90F", 3500), [0x62, 0xa9, 0x0f]);
      values.dis_lim = t && t.length >= 1 ? t[0] * 0.5 : null;

      await elm.setEcu("7E1");
      t = extractTail(await elm.query("22490B", 3500), [0x62, 0x49, 0x0b]);
      values.pack_v_tcm = t && t.length >= 2 ? Engine.packVolts(u16(t, 0), false) : null;

      t = extractTail(await elm.query("224983", 3500), [0x62, 0x49, 0x83]);
      values.mect = t && t.length >= 1 ? t[0] - 40 : null;

      t = extractTail(await elm.query("224970", 3500), [0x62, 0x49, 0x70]);
      values.mot_t = t && t.length >= 2 ? s16(t, 0) : null;

      t = extractTail(await elm.query("224972", 3500), [0x62, 0x49, 0x72]);
      values.gen_t = t && t.length >= 2 ? s16(t, 0) : null;

      t = extractTail(await elm.query("221674", 3500), [0x62, 0x16, 0x74]);
      values.tft = t && t.length >= 2 ? (s16(t, 0) / 8.0 - 32.0) / 1.8 : null;
    }

    // 5. حساب فرق حساسات الحرارة الستة (للمقارنة الباردة)
    const tempCandidates = [
      values.p05,
      values.p0F,
      values.p46,
      values.mod_tavg,
      values.mect,
      values.tft
    ].filter((x) => typeof x === "number" && Number.isFinite(x));

    if (tempCandidates.length >= 3) {
      const minT = Math.min(...tempCandidates);
      const maxT = Math.max(...tempCandidates);
      values.cold_temp_spread = maxT - minT;
    } else {
      values.cold_temp_spread = null;
    }

    return {
      movingStopped: false,
      speedKmh,
      durationMs: Date.now() - t0,
      timestamp: Date.now(),
      values
    };
  }

  function formatSensorValue(sensorMeta, rawVal) {
    if (rawVal === null || rawVal === undefined || Number.isNaN(rawVal) || !Number.isFinite(rawVal)) {
      return null;
    }
    const sign =
      (sensorMeta.key === "p06" || sensorMeta.key === "p07" || sensorMeta.key === "total_trim") &&
      rawVal > 0
        ? "+"
        : "";
    return `${sign}${rawVal.toFixed(sensorMeta.digits)} ${sensorMeta.unit}`.trim();
  }

  function describeEngineState(values) {
    if (!values) return "لم تُقرأ حالة المحرك بعد";
    const rpm = values.p0C;
    const ect = values.p05;
    const running = typeof rpm === "number" && rpm > 0;
    const tempState =
      typeof ect !== "number"
        ? "حرارة غير مقروءة"
        : ect >= 78
          ? `دافئ (${Math.round(ect)}°C)`
          : ect >= 45
            ? `في طور التسخين (${Math.round(ect)}°C)`
            : `بارد (${Math.round(ect)}°C)`;
    return running
      ? `المحرك يدور (${Math.round(rpm)} rpm) — ${tempState}`
      : `المحرك متوقف (0 rpm) — ${tempState}`;
  }

  const api = {
    SENSOR_GROUPS,
    PID_DECODERS,
    readSensorsRound,
    formatSensorValue,
    describeEngineState
  };

  root.FordSensors = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
