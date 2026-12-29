"use strict";

/**
 * فاحص فورد إسكيب الهجينة (2005-2008) - المرحلة 1: اختبار اتصال القراءة الآمنة عبر Web Bluetooth (Bluefy)
 * مبني على منطق Elm327.java + BleLink.java + EscHybrid.java + Diag.java مع إصلاحات Karaji 0.4.
 * هذا الملف للقراءة فقط: يرفض برمجياً أي أمر مسح (04) أو كتابة أو تحكم.
 */

const APP_VERSION = "0.1.0-test";

// ---- 1. حارس القراءة فقط (Read-Only Guard) ----

const READ_SERVICES = new Set([
  0x01, 0x02, 0x03, 0x06, 0x07, 0x09, 0x0a,
  0x13, 0x17, 0x18, 0x19, 0x1a, 0x22
]);

const SAFE_AT_RE = /^AT(Z|D|I|RV|DPN?|E0|L0|S0|H[01]|CAF1|SPA?[0-9A-C]|SH[0-7][0-9A-F]{2}|CRA[0-7][0-9A-F]{2}|C[FM][0-7][0-9A-F]{2}|FCSH[0-7][0-9A-F]{2}|FCSD[0-9A-F]{2,10}|FCSM[0-2]|ST[0-9A-F]{2})$/;

function checkCommand(cmd) {
  if (!cmd || typeof cmd !== "string") {
    throw new Error("أمر فارغ مرفوض لمنع تكرار الأمر السابق في القطعة");
  }
  const clean = cmd.trim().toUpperCase();
  if (clean.startsWith("AT")) {
    if (!SAFE_AT_RE.test(clean)) {
      throw new Error(`أمر تهيئة غير مسموح به: ${clean}`);
    }
    return clean;
  }
  if (!/^([0-9A-F]{2})+$/.test(clean)) {
    throw new Error(`صيغة أمر غير صالحة: ${clean}`);
  }
  const svc = parseInt(clean.slice(0, 2), 16);
  if (!READ_SERVICES.has(svc)) {
    throw new Error(`الأمر ${clean} مرفوض: التطبيق للقراءة فقط ولا يرسل أوامر مسح أو كتابة`);
  }
  return clean;
}

// ---- 2. معرّفات البلوتوث منخفض الطاقة (BLE GATT UUIDs) لقطع KONNWEI / ELM327 ----

const OPTIONAL_BLE_SERVICES = [
  "0000fff0-0000-1000-8000-00805f9b34fb",
  "0000ffe0-0000-1000-8000-00805f9b34fb",
  "000018f0-0000-1000-8000-00805f9b34fb",
  "e7810a71-73ae-499d-8c15-faa9aef0c3f2",
  "49535343-fe7d-4ae5-8fa9-9fafd205e455",
  "6e400001-b5a3-f393-e0a9-e50e24dcca9e",
  "0000ae00-0000-1000-8000-00805f9b34fb",
  "0000ae30-0000-1000-8000-00805f9b34fb",
  "0000ff00-0000-1000-8000-00805f9b34fb",
  "0000ffe5-0000-1000-8000-00805f9b34fb",
  "0000abf0-0000-1000-8000-00805f9b34fb",
  "0000fee0-0000-1000-8000-00805f9b34fb",
  "0000fee7-0000-1000-8000-00805f9b34fb",
  "00001800-0000-1000-8000-00805f9b34fb",
  "00001801-0000-1000-8000-00805f9b34fb",
  "0000180a-0000-1000-8000-00805f9b34fb",
  "0000180f-0000-1000-8000-00805f9b34fb"
];

const PREFERRED_PREFIXES = [
  "0000fff0",
  "0000ffe0",
  "000018f0",
  "e7810a71",
  "49535343",
  "6e400001",
  "0000ae00",
  "0000ae30"
];

const SKIP_PREFIXES = ["00001800", "00001801", "0000180a", "0000180f"];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class WebBleLink {
  constructor(logFn) {
    this.log = logFn;
    this.device = null;
    this.server = null;
    this.rx = null;
    this.tx = null;
    this.serviceUuid = null;
    this.buffer = "";
    this.connected = false;
    this._onValueChanged = this._handleNotification.bind(this);
    this._onDisconnect = this._handleDisconnect.bind(this);
  }

  _handleNotification(event) {
    const dv = event.target.value;
    if (!dv) return;
    let chunk = "";
    for (let i = 0; i < dv.byteLength; i++) {
      chunk += String.fromCharCode(dv.getUint8(i));
    }
    this.buffer += chunk;
  }

  _handleDisconnect() {
    this.connected = false;
    this.log("[BLE] انقطع اتصال البلوتوث مع القطعة.");
  }

  static charPropsText(p) {
    if (!p) return "";
    const flags = [];
    if (p.read) flags.push("read");
    if (p.write) flags.push("write");
    if (p.writeWithoutResponse) flags.push("writeNoResp");
    if (p.notify) flags.push("notify");
    if (p.indicate) flags.push("indicate");
    return flags.join(",");
  }

  static pickPair(chars) {
    let rx = null;
    let txSeparate = null;
    let txAny = null;
    for (const c of chars) {
      const p = c.properties || {};
      if (!rx && (p.notify || p.indicate)) {
        rx = c;
      }
      if (p.writeWithoutResponse || p.write) {
        if (!txAny) txAny = c;
        if (c !== rx && !txSeparate) txSeparate = c;
      }
    }
    // إعادة الفحص إن وجدنا rx بعد txAny
    if (rx && !txSeparate) {
      for (const c of chars) {
        const p = c.properties || {};
        if (c !== rx && (p.writeWithoutResponse || p.write)) {
          txSeparate = c;
          break;
        }
      }
    }
    const tx = txSeparate || txAny;
    if (!rx || !tx) return null;
    return { rx, tx };
  }

  async connect() {
    if (!navigator.bluetooth) {
      throw new Error("هذا المتصفح لا يدعم Web Bluetooth. افتح الرابط داخل متصفح Bluefy على الآيفون.");
    }

    this.log("[BLE] فتح نافذة اختيار جهاز البلوتوث...");
    this.device = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: OPTIONAL_BLE_SERVICES
    });

    const devName = this.device.name || "(بدون اسم معلن)";
    this.log(`[BLE] تم اختيار الجهاز: ${devName}`);
    this.device.addEventListener("gattserverdisconnected", this._onDisconnect);

    this.log("[BLE] جاري الاتصال بخادم GATT...");
    this.server = await this.device.gatt.connect();
    this.connected = true;

    this.log("[BLE] جاري اكتشاف الخدمات والخصائص...");
    const services = await this.server.getPrimaryServices();
    this.log(`[BLE] عدد الخدمات المكتشفة: ${services.length}`);

    const serviceMap = [];
    for (const svc of services) {
      const uuid = String(svc.uuid).toLowerCase();
      let chars = [];
      try {
        chars = await svc.getCharacteristics();
      } catch (err) {
        this.log(`  [خدمة] ${uuid} -> تعذرت قراءة خصائصها (${err.message})`);
        continue;
      }
      const desc = chars
        .map((c) => `${String(c.uuid).toLowerCase()}[${WebBleLink.charPropsText(c.properties)}]`)
        .join(" | ");
      this.log(`  [خدمة] ${uuid} -> ${desc}`);
      serviceMap.push({ uuid, chars });
    }

    let chosen = null;
    for (const pref of PREFERRED_PREFIXES) {
      for (const entry of serviceMap) {
        if (!chosen && entry.uuid.startsWith(pref)) {
          const pair = WebBleLink.pickPair(entry.chars);
          if (pair) chosen = { serviceUuid: entry.uuid, ...pair };
        }
      }
    }
    if (!chosen) {
      for (const entry of serviceMap) {
        const skip = SKIP_PREFIXES.some((k) => entry.uuid.startsWith(k));
        if (!skip && !chosen) {
          const pair = WebBleLink.pickPair(entry.chars);
          if (pair) chosen = { serviceUuid: entry.uuid, ...pair };
        }
      }
    }

    if (!chosen) {
      this.close();
      throw new Error(
        "لم يُعثر في هذا الجهاز على خدمة OBD تسلسلية عبر BLE. تأكد من اختيار KONNWEI وأن نسختك تدعم BLE."
      );
    }

    this.serviceUuid = chosen.serviceUuid;
    this.rx = chosen.rx;
    this.tx = chosen.tx;
    this.log(
      `[BLE] الخدمة المختارة: ${this.serviceUuid} | RX: ${this.rx.uuid} | TX: ${this.tx.uuid}`
    );

    await this.rx.startNotifications();
    this.rx.addEventListener("characteristicvaluechanged", this._onValueChanged);
    this.log("[BLE] تم تفعيل الإشعارات بنجاح.");
  }

  clearIncoming() {
    this.buffer = "";
  }

  async sendAscii(str) {
    if (!this.connected || !this.tx) {
      throw new Error("لا يوجد اتصال بلوتوث نشط مع القطعة");
    }
    const bytes = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) {
      bytes[i] = str.charCodeAt(i) & 0x7f;
    }

    const chunkSize = 20;
    const props = this.tx.properties || {};
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const slice = bytes.slice(offset, Math.min(bytes.length, offset + chunkSize));
      if (props.writeWithoutResponse && typeof this.tx.writeValueWithoutResponse === "function") {
        try {
          await this.tx.writeValueWithoutResponse(slice);
        } catch (_) {
          await this.tx.writeValue(slice);
        }
      } else if (props.write && typeof this.tx.writeValueWithResponse === "function") {
        try {
          await this.tx.writeValueWithResponse(slice);
        } catch (_) {
          await this.tx.writeValue(slice);
        }
      } else {
        await this.tx.writeValue(slice);
      }
      if (offset + chunkSize < bytes.length) {
        await sleep(15);
      }
    }
  }

  async waitForPrompt(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const idx = this.buffer.indexOf(">");
      if (idx >= 0) {
        const raw = this.buffer.slice(0, idx);
        this.buffer = this.buffer.slice(idx + 1);
        return { prompt: true, raw };
      }
      if (!this.connected) {
        throw new Error("انقطع اتصال البلوتوث أثناء انتظار رد القطعة");
      }
      await sleep(15);
    }
    const leftover = this.buffer;
    this.buffer = "";
    return { prompt: false, raw: leftover };
  }

  describe() {
    const name = this.device && this.device.name ? this.device.name : "BLE Adapter";
    return `${name} (BLE)`;
  }

  close() {
    this.connected = false;
    try {
      if (this.rx) {
        this.rx.removeEventListener("characteristicvaluechanged", this._onValueChanged);
      }
    } catch (_) {}
    try {
      if (this.device) {
        this.device.removeEventListener("gattserverdisconnected", this._onDisconnect);
      }
    } catch (_) {}
    try {
      if (this.device && this.device.gatt && this.device.gatt.connected) {
        this.device.gatt.disconnect();
      }
    } catch (_) {}
  }
}

// ---- 3. محاكي ردود فورد إسكيب 2007 الحقيقية (من فحص 25 ديسمبر) ----

class SimEscape2007Link {
  constructor(logFn) {
    this.log = logFn;
    this.connected = true;
    this.curEcu = "7E0";
    this._reply = "";
  }

  async connect() {
    this.connected = true;
    this.log("[SIM] تم تشغيل المحاكي بردود فورد إسكيب 2007 الهجينة المسجلة يوم 25 ديسمبر.");
  }

  clearIncoming() {
    this._reply = "";
  }

  async sendAscii(str) {
    const c = str.trim().toUpperCase();
    let out = "OK";
    if (c === "ATZ") out = "ELM327 v1.5";
    else if (c === "ATI") out = "ELM327 v1.5";
    else if (c === "ATRV") out = "13.5V";
    else if (c === "ATDP") out = "AUTO, ISO 15765-4 (CAN 11/500)";
    else if (c === "ATDPN") out = "A6";
    else if (c.startsWith("ATSH")) {
      this.curEcu = c.slice(4);
      out = "OK";
    } else if (c.startsWith("AT")) {
      out = "OK";
    } else if (c === "0100") {
      out = this.curEcu === "7E0" || this.curEcu === "7E1" ? "4100BE3FA813" : "NO DATA";
    } else if (c === "0902" && this.curEcu === "7E0") {
      // VIN تجريبي مطابق لهيكل فورد إسكيب 2007 هجينة (الحرف الثامن H، العاشر 7) بدون أي رقم شاصي حقيقي
      out = "014\r0:49020131464D\r1:59553439483037\r2:4B303030303030";
    } else if (this.curEcu === "745") {
      if (c === "224923") out = "62492387AE"; // ~53.0%
      else if (c === "22490B") out = "62490B2A85"; // 332.2V (الرد الحقيقي من الفحص)
      else if (c === "22A911") out = "62A91103"; // 0.15V
      else if (c === "22A914") out = "7F2231"; // مرفوض في هذه السيارة كما ثبت في الفحص الحقيقي
      else if (c === "224911") out = "62491146442A45"; // الرد الحقيقي: 30C, 28C, 2C(خاطئ), 29C(المتوسط الصحيح)
      else if (c === "22A912") out = "62A9128A"; // 69.0A
      else if (c === "22A90F") out = "62A90F8A"; // 69.0A
      else out = "NO DATA";
    } else if (this.curEcu === "7E1") {
      if (c === "22490B") out = "62490B2A85";
      else if (c === "224983") out = "62498349"; // 33C MECS coolant
      else if (c === "224970") out = "624970002B"; // 43C
      else if (c === "224972") out = "6249720029"; // 41C
      else if (c === "221674") out = "6216740368"; // ~42.8C
      else out = "NO DATA";
    } else if (this.curEcu === "7E0") {
      if (c === "0105") out = "41056A"; // 66C
      else if (c === "010C") out = "410C1130"; // 1100 RPM
      else if (c === "0142") out = "414234BC"; // 13.5V
      else out = "NO DATA";
    } else if (this.curEcu === "760") {
      if (c === "1A80" || c === "0100") out = "NO DATA";
      else out = "NO DATA";
    } else {
      out = "NO DATA";
    }
    await sleep(25);
    this._reply = `${out}\r>`;
  }

  async waitForPrompt() {
    const idx = this._reply.indexOf(">");
    const raw = idx >= 0 ? this._reply.slice(0, idx) : this._reply;
    this._reply = "";
    return { prompt: true, raw };
  }

  describe() {
    return "محاكي فورد إسكيب 2007 (بدون سيارة)";
  }

  close() {
    this.connected = false;
  }
}

// ---- 4. بروتوكول ELM327 (قراءة فقط + تجميع CAN متعدد الإطارات + كشف الردود المتأخرة) ----

class Elm327ReadOnly {
  constructor(link, logFn) {
    this.link = link;
    this.log = logFn;
    this.can11 = false;
    this.cur = null;
    this.craOk = true;
    this.fcOk = true;
    this.fcSet = false;
    this.oldFilter = false;
    this.noPrompt = 0;
    this.refused22A914 = 0;
  }

  async cmd(command, timeoutMs = 6000) {
    const clean = checkCommand(command);
    this.link.clearIncoming();
    await this.link.sendAscii(clean + "\r");
    const { prompt, raw } = await this.link.waitForPrompt(timeoutMs);
    if (prompt) {
      this.noPrompt = 0;
    } else {
      this.noPrompt += 1;
      if (this.noPrompt >= 3) {
        throw new Error("توقفت القطعة عن الرد (3 طلبات متتالية بلا محث >)");
      }
    }
    const lines = [];
    for (const part of raw.replace(/\n/g, "\r").split("\r")) {
      const t = part.trim();
      if (t && t.toUpperCase() !== clean) {
        lines.push(t);
      }
    }
    this.log(`> ${clean}  =>  ${lines.length ? lines.join(" / ") : "(فارغ)"}`);
    return lines;
  }

  async init(protocol = "0") {
    let z = await this.cmd("ATZ", 4000);
    if (z.length === 0) {
      const i = await this.cmd("ATI", 3000);
      if (i.length === 0) {
        throw new Error(
          "لم ترد القطعة. تأكد أنها موصولة جيداً وأن ضوءها يعمل، والسيارة في وضع ON أو READY، ولا يوجد تطبيق آخر متصل بها."
        );
      }
      await this.cmd("ATD", 3000);
    }
    for (const c of ["ATE0", "ATL0", "ATS0", "ATH0", "ATCAF1"]) {
      await this.cmd(c, 3000);
    }
    await this.cmd("ATSP" + protocol, 3000);

    const out = await this.cmd("0100", 15000);
    const badWords = ["UNABLE", "NO DATA", "ERROR"];
    if (
      out.length === 0 ||
      out.some((l) => badWords.some((w) => l.toUpperCase().includes(w)))
    ) {
      throw new Error(
        "القطعة ترد عبر البلوتوث، لكن كمبيوتر السيارة لم يرد على (0100). افتح السويتش على ON أو شغّل السيارة في وضع P وتأكد من كبس القطعة جيداً."
      );
    }

    let dpn = await this.cmd("ATDPN", 3000);
    for (let k = 0; k < 2 && (dpn.length === 0 || !/^A?[0-9A-C]$/i.test(dpn[0])); k++) {
      dpn = await this.cmd("ATDPN", 3000);
    }
    const proto = dpn.length === 0 ? "0" : dpn[0].toUpperCase().replace("A", "");
    this.can11 = proto === "6" || proto === "8";
    if (!/^[1-9A-C]$/.test(proto)) {
      const name = (await this.cmd("ATDP", 3000)).join(" ").toUpperCase();
      this.can11 = name.includes("CAN") && name.includes("11/");
    }
  }

  async adapterInfo(atCmd) {
    const lines = await this.cmd(atCmd, 3500);
    return lines.join(" ").trim();
  }

  async _confirmed(at, optional) {
    for (let i = 0; i < 3; i++) {
      const r = await this.cmd(at, 3000);
      if (r.some((l) => l.toUpperCase() === "OK")) return true;
      if (optional && r.some((l) => l.includes("?"))) return false;
    }
    throw new Error(`لم تؤكد القطعة أمر توجيه العنوان (${at})`);
  }

  forgetAddress() {
    this.cur = null;
  }

  async setEcu(addr) {
    const target = addr.toUpperCase();
    if (!this.can11 || target === this.cur) return;
    if (!/^[0-7][0-9A-F]{2}$/.test(target)) {
      throw new Error(`عنوان وحدة غير صالح: ${target}`);
    }
    this.cur = null;
    await this._confirmed("ATSH" + target, false);
    const reply = (parseInt(target, 16) + 8).toString(16).toUpperCase().padStart(3, "0");
    if (this.craOk) {
      const ok = await this._confirmed("ATCRA" + reply, true);
      if (!ok) this.craOk = false;
    }
    if (this.oldFilter && !/^7E[0-7]$/.test(target)) {
      await this.cmd("ATCF" + reply, 3000);
      await this.cmd("ATCM7FF", 3000);
    }
    if (this.fcOk) {
      const fcResp = await this.cmd("ATFCSH" + target, 3000);
      if (fcResp.some((l) => l.includes("?"))) {
        this.fcOk = false;
      } else if (!this.fcSet) {
        await this.cmd("ATFCSD300000", 3000);
        await this.cmd("ATFCSM1", 3000);
        this.fcSet = true;
      }
    }
    this.cur = target;
  }

  static answers(bytes, req) {
    if (bytes.length === 0) return true;
    const svc = parseInt(req.slice(0, 2), 16);
    if (bytes[0] === 0x7f) {
      return bytes.length < 2 || bytes[1] === svc;
    }
    if (bytes[0] !== svc + 0x40) return false;
    const echo =
      svc === 0x22
        ? 2
        : svc === 0x01 || svc === 0x02 || svc === 0x06 || svc === 0x09 || svc === 0x1a
          ? 1
          : 0;
    for (let i = 1; i <= echo && i < bytes.length && 2 * i + 2 <= req.length; i++) {
      if (bytes[i] !== parseInt(req.slice(2 * i, 2 * i + 2), 16)) return false;
    }
    return true;
  }

  async _exchange(req, timeoutMs) {
    const out = await this.cmd(req, timeoutMs);
    const single = [];
    const multi = [];
    let expected = -1;
    let lengthLines = 0;
    let nextFrame = 0;
    let framesOk = true;
    let anyFrame = false;

    const ignoreWords = ["NO DATA", "UNABLE", "ERROR", "SEARCHING", "STOPPED", "BUFFER", "?"];
    for (let line of out) {
      const up = line.toUpperCase();
      if (ignoreWords.some((w) => up.includes(w))) continue;
      let l = up.replace(/\s+/g, "");
      if (/^[0-9A-F]{3}$/.test(l)) {
        lengthLines += 1;
        if (lengthLines > 1 || anyFrame) framesOk = false;
        expected = parseInt(l, 16);
        continue;
      }
      const colon = l.indexOf(":");
      const isFrame = colon >= 0;
      const idx = isFrame ? l.slice(0, colon) : "";
      if (isFrame) l = l.slice(colon + 1);
      if (l.length % 2 !== 0 || !/^[0-9A-F]*$/.test(l)) continue;
      if (!isFrame && /^7F[0-9A-F]{2}78$/.test(l)) continue; // مشغول والرد قادم
      if (isFrame) {
        anyFrame = true;
        if (!/^[0-9A-F]$/.test(idx) || parseInt(idx, 16) !== nextFrame) {
          framesOk = false;
        }
        nextFrame = (nextFrame + 1) % 16;
      }
      const target = isFrame ? multi : single;
      for (let i = 0; i < l.length; i += 2) {
        target.push(parseInt(l.slice(i, i + 2), 16));
      }
    }

    let m = multi;
    if (anyFrame && (expected < 0 || !framesOk)) m = [];
    if (expected >= 0 && m.length > expected) m = m.slice(0, expected);
    if (expected >= 0 && m.length < expected) m = [];
    return single.concat(m);
  }

  async query(req, timeoutMs = 6000) {
    const clean = checkCommand(req.replace(/\s+/g, ""));
    let r = await this._exchange(clean, timeoutMs);
    if (this.can11 && !Elm327ReadOnly.answers(r, clean)) {
      await sleep(150);
      r = await this._exchange(clean, timeoutMs);
      if (!Elm327ReadOnly.answers(r, clean)) return [];
    }
    return r;
  }
}

// ---- 5. معادلات فورد إسكيب الهجينة (2005-2008) مع إصلاحات Karaji 0.4 ----

function u16(d, i = 0) {
  return ((d[i] & 0xff) << 8) | (d[i + 1] & 0xff);
}

function s16(d, i = 0) {
  const v = u16(d, i);
  return v >= 0x8000 ? v - 0x10000 : v;
}

function findSeq(arr, head) {
  for (let i = 0; i + head.length <= arr.length; i++) {
    let match = true;
    for (let j = 0; j < head.length; j++) {
      if ((arr[i + j] & 0xff) !== head[j]) {
        match = false;
        break;
      }
    }
    if (match) return i;
  }
  return -1;
}

function packVolts(raw, fromBatteryUnit) {
  const a = (raw * 1000.0) / 131072.0;
  const b = (raw * 1000.0) / 32768.0;
  const first = fromBatteryUnit ? a : b;
  const other = fromBatteryUnit ? b : a;
  const okFirst = first >= 150 && first <= 450;
  const okOther = other >= 150 && other <= 450;
  return !okFirst && okOther ? other : first;
}

/**
 * إصلاح Karaji 0.4 لحساب متوسط حرارة وحدات البطارية من رد 224911:
 * البايت الأول = الأعلى، الثاني = الأدنى. نختار من البايتات اللاحقة القيمة الواقعة بين الأدنى والأعلى.
 */
function decodeModuleTemps(tail) {
  if (!tail || tail.length < 2) return { max: null, min: null, avg: null };
  const tmax = tail[0] - 40;
  const tmin = tail[1] - 40;
  const lo = Math.min(tmin, tmax);
  const hi = Math.max(tmin, tmax);
  let avg = null;
  for (let i = 2; i < tail.length; i++) {
    const candidate = tail[i] - 40;
    if (candidate >= lo && candidate <= hi) {
      avg = candidate;
      break;
    }
  }
  if (avg === null) {
    avg = (tmax + tmin) / 2.0;
  }
  return { max: tmax, min: tmin, avg };
}

function decodeVinPrivacySafe(bytes) {
  const idx = findSeq(bytes, [0x49, 0x02]);
  if (idx < 0) return null;
  let chars = "";
  for (let i = idx + 3; i < bytes.length; i++) {
    const b = bytes[i];
    if (b >= 0x30 && b <= 0x5a) chars += String.fromCharCode(b);
  }
  const vin = chars.trim().slice(0, 17);
  if (vin.length !== 17) return null;

  const isFord = vin.startsWith("1FM") || vin.startsWith("1FA") || vin.startsWith("4M2");
  const isHybridEngine = vin[7] === "H";
  const yearCode = vin[9];
  const yearMap = { "5": 2005, "6": 2006, "7": 2007, "8": 2008, "9": 2009 };
  const year = yearMap[yearCode] || null;

  // حجب آخر 6 خانات دائماً لحماية خصوصية السيارة حتى لو نُسخ التقرير
  const masked = vin.slice(0, 11) + "******";
  const summary =
    isFord && isHybridEngine && year
      ? `فورد إسكيب هجينة ${year} (محرك 2.3L Hybrid)`
      : `تمت قراءة الشاصي (${year || "سنة غير محددة"})`;

  return { masked, summary, isEscapeHybrid: Boolean(isFord && isHybridEngine) };
}

async function pingEcu(elm, addr) {
  await elm.setEcu(addr);
  for (const req of ["0100", "224923", "1A80"]) {
    const r = await elm.query(req, 3000);
    if (r.length > 0 && r[0] !== 0x7f) return { answered: true, detail: `استجابت (${req})` };
    if (r.length >= 2 && r[0] === 0x7f) return { answered: true, detail: `موجودة (رد رفض قياسي 7F على ${req})` };
  }
  return { answered: false, detail: "غير مقروء (لا رد)" };
}

async function probeBattery745(elm, logFn) {
  logFn("[فحص 745] وحدة بطارية الهايبرد لم ترد بالفلتر الافتراضي؛ تجريب ATCF/ATCM...");
  for (const way of [1, 2]) {
    elm.oldFilter = way === 2;
    elm.forgetAddress();
    await elm.setEcu("745");
    for (const req of ["224923", "22490B", "1800FF00"]) {
      const lines = await elm.cmd(req, 3500);
      const joined = lines.join(" ").replace(/\s+/g, "").toUpperCase();
      if (/(62|58|41|7F)[0-9A-F]{2,}/.test(joined)) {
        logFn(`[فحص 745] نجح الوصول إلى 745 بالطريقة ${way}.`);
        return true;
      }
    }
  }
  elm.oldFilter = false;
  elm.forgetAddress();
  return false;
}

// ---- 6. منطق الواجهة وتشغيل الاختبار ----

const ECUS_META = [
  { addr: "7E0", name: "كمبيوتر المحرك والقدرة (PCM)" },
  { addr: "7E1", name: "كمبيوتر القير الهجين والعواكس (TCM)" },
  { addr: "745", name: "كمبيوتر بطارية الهايبرد (TBCM)" },
  { addr: "760", name: "كمبيوتر الفرامل (ABS)" }
];

const state = {
  running: false,
  wakeLock: null,
  logs: [],
  reportSummary: null
};

function el(id) {
  return document.getElementById(id);
}

function appendLog(line) {
  const ts = new Date().toLocaleTimeString("en-GB", { hour12: false });
  const entry = `[${ts}] ${line}`;
  state.logs.push(entry);
  const box = el("log-output");
  if (box) {
    box.textContent = state.logs.join("\n");
    box.scrollTop = box.scrollHeight;
  }
}

function setStatusBadge(text, level = "neutral") {
  const badge = el("conn-status-badge");
  badge.textContent = text;
  badge.className = "status-badge" + (level !== "neutral" ? ` ${level}` : "");
}

function setKv(id, value, isArabic = false) {
  const node = el(id);
  if (!node) return;
  if (value === null || value === undefined || value === "") {
    node.textContent = "غير مقروء";
    node.className = "kv-value unknown";
  } else {
    node.textContent = value;
    node.className = isArabic ? "kv-value arabic-val" : "kv-value";
  }
}

function renderEcuStatus(results) {
  const container = el("ecu-list");
  container.innerHTML = "";
  for (const meta of ECUS_META) {
    const res = results ? results[meta.addr] : null;
    const row = document.createElement("div");
    row.className = "ecu-row";

    const info = document.createElement("div");
    info.className = "ecu-info";

    const name = document.createElement("span");
    name.className = "ecu-name";
    name.textContent = meta.name;

    const addr = document.createElement("span");
    addr.className = "ecu-addr";
    addr.textContent = `ECU 0x${meta.addr}`;

    info.appendChild(name);
    info.appendChild(addr);

    const badge = document.createElement("span");
    if (!res) {
      badge.className = "status-badge";
      badge.textContent = "لم يُفحص بعد";
    } else if (res.answered) {
      badge.className = "status-badge ok";
      badge.textContent = res.detail;
    } else {
      badge.className = "status-badge warn";
      badge.textContent = "غير مقروء";
    }

    row.appendChild(info);
    row.appendChild(badge);
    container.appendChild(row);
  }
}

function renderReadings(rows) {
  const tbody = el("readings-tbody");
  tbody.innerHTML = "";
  for (const r of rows) {
    const tr = document.createElement("tr");

    const tdName = document.createElement("td");
    tdName.textContent = r.label;

    const tdEcu = document.createElement("td");
    tdEcu.className = "mono-cell";
    tdEcu.textContent = `${r.ecu} / ${r.req}`;

    const tdVal = document.createElement("td");
    if (r.value === null) {
      tdVal.textContent = "غير مقروء";
      tdVal.style.color = "var(--text-muted)";
    } else {
      tdVal.className = "mono-cell";
      tdVal.textContent = r.value;
    }

    tr.appendChild(tdName);
    tr.appendChild(tdEcu);
    tr.appendChild(tdVal);
    tbody.appendChild(tr);
  }
}

async function acquireWakeLock() {
  try {
    if ("wakeLock" in navigator) {
      state.wakeLock = await navigator.wakeLock.request("screen");
    }
  } catch (_) {}
}

async function releaseWakeLock() {
  try {
    if (state.wakeLock) {
      await state.wakeLock.release();
      state.wakeLock = null;
    }
  } catch (_) {}
}

function extractTail(replyBytes, head) {
  const i = findSeq(replyBytes, head);
  if (i < 0) return null;
  const tail = replyBytes.slice(i + head.length);
  if (tail.length === 0) return null;
  if (tail.length > 1 && (tail.every((b) => b === 0x00) || tail.every((b) => b === 0xff))) {
    return null;
  }
  return tail;
}

function fmtNum(val, digits, unit) {
  if (val === null || val === undefined || Number.isNaN(val) || !Number.isFinite(val)) return null;
  return `${val.toFixed(digits)} ${unit}`;
}

async function runConnectionProbe(useSimulator) {
  if (state.running) return;
  state.running = true;
  state.logs = [];
  state.reportSummary = null;

  el("btn-connect-ble").disabled = true;
  el("btn-run-sim").disabled = true;
  el("toast-msg").textContent = "";

  setKv("kv-adapter", null);
  setKv("kv-protocol", null);
  setKv("kv-port-v", null);
  setKv("kv-car-id", null);
  renderEcuStatus(null);
  renderReadings([]);

  const link = useSimulator ? new SimEscape2007Link(appendLog) : new WebBleLink(appendLog);
  await acquireWakeLock();

  try {
    setStatusBadge(useSimulator ? "جاري تشغيل المحاكي..." : "جاري الاتصال بالبلوتوث...", "warn");
    appendLog(`=== بدء اختبار الاتصال (${APP_VERSION}) - وضع القراءة فقط ===`);

    await link.connect();
    setStatusBadge("متصل بالقطعة - جاري فحص السيارة...", "warn");

    const elm = new Elm327ReadOnly(link, appendLog);
    await elm.init("0");

    const ati = await elm.adapterInfo("ATI");
    const atrv = await elm.adapterInfo("ATRV");
    const atdp = await elm.adapterInfo("ATDP");

    setKv("kv-adapter", `${ati || "?"} (${link.describe()})`);
    setKv("kv-port-v", atrv || null);
    setKv("kv-protocol", `${atdp || "?"}${elm.can11 ? " [CAN-11]" : ""}`);

    // قراءة VIN للتحقق من الطراز مع حجب الرقم للخصوصية
    let carLabel = null;
    if (elm.can11) {
      await elm.setEcu("7E0");
      const vinBytes = await elm.query("0902", 5000);
      const vinInfo = decodeVinPrivacySafe(vinBytes);
      if (vinInfo) {
        carLabel = `${vinInfo.summary} (${vinInfo.masked})`;
      }
    }
    setKv("kv-car-id", carLabel, true);

    // فحص استجابة الوحدات الأربع
    const ecuResults = {};
    if (elm.can11) {
      for (const meta of ECUS_META) {
        ecuResults[meta.addr] = await pingEcu(elm, meta.addr);
        renderEcuStatus(ecuResults);
      }
      if (!ecuResults["745"].answered) {
        const recovered = await probeBattery745(elm, appendLog);
        if (recovered) {
          ecuResults["745"] = { answered: true, detail: "استجابت بفلتر ATCF/ATCM" };
          renderEcuStatus(ecuResults);
        }
      }
    }

    // قراءة عينة سريعة آمنة من القيم الحية والسيارة واقفة
    const readings = [];

    if (elm.can11 && ecuResults["745"] && ecuResults["745"].answered) {
      await elm.setEcu("745");

      const rSoc = extractTail(await elm.query("224923", 4000), [0x62, 0x49, 0x23]);
      const soc = rSoc && rSoc.length >= 2 ? (u16(rSoc, 0) * 100.0) / 65536.0 : null;
      readings.push({
        label: "نسبة شحن بطارية الهايبرد (SoC)",
        ecu: "745",
        req: "224923",
        value: soc !== null && soc >= 0 && soc <= 100 ? fmtNum(soc, 1, "%") : null
      });

      const rPv = extractTail(await elm.query("22490B", 4000), [0x62, 0x49, 0x0b]);
      const pv = rPv && rPv.length >= 2 ? packVolts(u16(rPv, 0), true) : null;
      readings.push({
        label: "فولتية بطارية الهايبرد",
        ecu: "745",
        req: "22490B",
        value: pv !== null && pv >= 150 && pv <= 450 ? fmtNum(pv, 1, "V") : null
      });

      const rDelta = extractTail(await elm.query("22A911", 4000), [0x62, 0xa9, 0x11]);
      const delta = rDelta && rDelta.length >= 1 ? rDelta[0] * 0.05 : null;
      readings.push({
        label: "فرق جهد مجموعات البطارية",
        ecu: "745",
        req: "22A911",
        value: delta !== null && delta >= 0 && delta <= 12.75 ? fmtNum(delta, 2, "V") : null
      });

      const rTemps = extractTail(await elm.query("224911", 4000), [0x62, 0x49, 0x11]);
      const temps = decodeModuleTemps(rTemps);
      readings.push({
        label: "حرارة خلايا البطارية (أعلى / متوسط / أدنى)",
        ecu: "745",
        req: "224911",
        value:
          temps.max !== null
            ? `${temps.max} / ${Math.round(temps.avg)} / ${temps.min} C`
            : null
      });

      const rChg = extractTail(await elm.query("22A912", 4000), [0x62, 0xa9, 0x12]);
      const rDis = extractTail(await elm.query("22A90F", 4000), [0x62, 0xa9, 0x0f]);
      const chg = rChg && rChg.length >= 1 ? rChg[0] * 0.5 : null;
      const dis = rDis && rDis.length >= 1 ? rDis[0] * 0.5 : null;
      readings.push({
        label: "حد تيار الشحن / التفريغ المسموح",
        ecu: "745",
        req: "22A912/0F",
        value:
          chg !== null || dis !== null
            ? `${chg !== null ? chg.toFixed(1) : "?"} A / ${dis !== null ? dis.toFixed(1) : "?"} A`
            : null
      });
    } else {
      readings.push({
        label: "بيانات وحدة بطارية الهايبرد (745)",
        ecu: "745",
        req: "22xxxx",
        value: null
      });
    }

    if (elm.can11 && ecuResults["7E1"] && ecuResults["7E1"].answered) {
      await elm.setEcu("7E1");

      const rMect = extractTail(await elm.query("224983", 4000), [0x62, 0x49, 0x83]);
      const mect = rMect && rMect.length >= 1 ? rMect[0] - 40 : null;
      readings.push({
        label: "حرارة تبريد إلكترونيات الهايبرد (MECS)",
        ecu: "7E1",
        req: "224983",
        value: mect !== null && mect > -40 && mect <= 150 ? fmtNum(mect, 0, "C") : null
      });

      const rTft = extractTail(await elm.query("221674", 4000), [0x62, 0x16, 0x74]);
      const tft = rTft && rTft.length >= 2 ? (s16(rTft, 0) / 8.0 - 32.0) / 1.8 : null;
      readings.push({
        label: "حرارة زيت القير الهجين (eCVT)",
        ecu: "7E1",
        req: "221674",
        value: tft !== null && tft >= -40 && tft <= 250 ? fmtNum(tft, 1, "C") : null
      });
    }

    if (elm.can11 && ecuResults["7E0"] && ecuResults["7E0"].answered) {
      await elm.setEcu("7E0");

      const rEct = extractTail(await elm.query("0105", 4000), [0x41, 0x05]);
      const ect = rEct && rEct.length >= 1 ? rEct[0] - 40 : null;
      readings.push({
        label: "حرارة سائل تبريد المحرك",
        ecu: "7E0",
        req: "0105",
        value: ect !== null && ect >= -40 && ect <= 215 ? fmtNum(ect, 0, "C") : null
      });

      const rRpm = extractTail(await elm.query("010C", 4000), [0x41, 0x0c]);
      const rpm = rRpm && rRpm.length >= 2 ? u16(rRpm, 0) / 4.0 : null;
      readings.push({
        label: "دوران المحرك (RPM)",
        ecu: "7E0",
        req: "010C",
        value: rpm !== null ? fmtNum(rpm, 0, "rpm") : null
      });

      const rAux = extractTail(await elm.query("0142", 4000), [0x41, 0x42]);
      const aux = rAux && rAux.length >= 2 ? u16(rAux, 0) / 1000.0 : null;
      readings.push({
        label: "فولتية بطارية 12V",
        ecu: "7E0",
        req: "0142",
        value:
          aux !== null && aux >= 6 && aux <= 17
            ? fmtNum(aux, 2, "V")
            : atrv
              ? `${atrv} (من القطعة)`
              : null
      });
    }

    renderReadings(readings);

    const readableCount = readings.filter((x) => x.value !== null).length;
    setStatusBadge(
      useSimulator
        ? `اكتمل فحص المحاكي (${readableCount}/${readings.length} مقروءة)`
        : `نجح اتصال البلوتوث (${readableCount}/${readings.length} مقروءة)`,
      "ok"
    );
    appendLog(`=== اكتمل اختبار الاتصال بنجاح (${readableCount} من ${readings.length} قيم مقروءة) ===`);

    state.reportSummary = {
      version: APP_VERSION,
      mode: useSimulator ? "SIMULATOR" : "REAL_BLE",
      userAgent: navigator.userAgent,
      adapter: `${ati || "?"} | ${link.describe()}`,
      bleService: link.serviceUuid || "N/A",
      portVoltage: atrv || "غير مقروء",
      protocol: atdp || "غير مقروء",
      carId: carLabel || "غير مقروء",
      ecus: ecuResults,
      readings
    };
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    appendLog(`[خطأ] ${msg}`);
    setStatusBadge("تعذر إتمام الاتصال", "danger");
  } finally {
    link.close();
    await releaseWakeLock();
    state.running = false;
    el("btn-connect-ble").disabled = false;
    el("btn-run-sim").disabled = false;
  }
}

function buildReportText() {
  const lines = [
    `تقرير اختبار اتصال فورد إسكيب 2007 الهجينة (${APP_VERSION})`,
    `التاريخ: ${new Date().toISOString()}`,
    `المتصفح: ${navigator.userAgent}`
  ];
  if (state.reportSummary) {
    const s = state.reportSummary;
    lines.push(`الوضع: ${s.mode}`);
    lines.push(`القطعة: ${s.adapter}`);
    lines.push(`خدمة BLE: ${s.bleService}`);
    lines.push(`فولتية المنفذ: ${s.portVoltage}`);
    lines.push(`البروتوكول: ${s.protocol}`);
    lines.push(`تعريف السيارة: ${s.carId}`);
    lines.push("--- الوحدات ---");
    for (const m of ECUS_META) {
      const r = s.ecus[m.addr];
      lines.push(`  ${m.addr} (${m.name}): ${r ? r.detail : "غير مقروء"}`);
    }
    lines.push("--- القراءات ---");
    for (const r of s.readings) {
      lines.push(`  ${r.ecu}/${r.req} ${r.label}: ${r.value || "غير مقروء"}`);
    }
  }
  lines.push("--- السجل الخام ---");
  for (const l of state.logs) {
    // حجب أي رد خام لأمر 0902 (رقم الشاصي) في السجل المنسوخ حفاظاً على الخصوصية
    if (l.includes("> 0902")) {
      lines.push("[تم حجب البيانات الخام لأمر 0902 حفاظاً على خصوصية رقم الشاصي VIN]");
    } else {
      lines.push(l);
    }
  }
  return lines.join("\n");
}

async function copyReport() {
  const text = buildReportText();
  try {
    await navigator.clipboard.writeText(text);
    el("toast-msg").textContent = "تم نسخ تقرير الاختبار (مع حجب رقم الشاصي للخصوصية). الصقه في المحادثة.";
  } catch (_) {
    // بديل للمتصفحات المقيدة
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
    el("toast-msg").textContent = "تم نسخ تقرير الاختبار.";
  }
}

function downloadReport() {
  const text = buildReportText();
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `escape2007-ble-test-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.txt`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function checkEnvironment() {
  const banner = el("env-banner");
  const ua = navigator.userAgent || "";
  const hasBle = Boolean(navigator.bluetooth);
  const isBluefy = /Bluefy/i.test(ua);
  const isIOS = /iPhone|iPad|iPod/i.test(ua);

  if (hasBle) {
    banner.className = "env-banner ok";
    banner.textContent = isBluefy
      ? "متصفح Bluefy جاهز: Web Bluetooth مدعوم ويمكن الاتصال مباشرة بقطعة KW906."
      : "Web Bluetooth مدعوم في هذا المتصفح ويمكن الاتصال بقطعة KW906.";
  } else if (isIOS) {
    banner.className = "env-banner warn";
    banner.textContent =
      "أنت تفتح الصفحة من متصفح لا يدعم البلوتوث على الآيفون (مثل Safari). ثبّت متصفح Bluefy المجاني من App Store وافتح هذا الرابط بداخله.";
  } else {
    banner.className = "env-banner warn";
    banner.textContent =
      "هذا المتصفح لا يدعم Web Bluetooth. استعمل Bluefy على الآيفون، أو Chrome / Edge على الحاسوب، أو جرّب زر المحاكي أدناه.";
  }
}

document.addEventListener("DOMContentLoaded", () => {
  checkEnvironment();
  renderEcuStatus(null);
  renderReadings([]);

  el("btn-connect-ble").addEventListener("click", () => runConnectionProbe(false));
  el("btn-run-sim").addEventListener("click", () => runConnectionProbe(true));
  el("btn-copy-report").addEventListener("click", copyReport);
  el("btn-download-report").addEventListener("click", downloadReport);
});
