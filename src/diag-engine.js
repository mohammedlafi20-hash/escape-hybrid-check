"use strict";

/**
 * محرك الفحص والتشخيص لفورد إسكيب الهجينة (2005-2008).
 * كل المسارات للقراءة فقط، إلا Elm327Session.writeOnce: مسار الكتابة الوحيد (الخدمة 04 على 7E0 أو 7E1 بتذكرة).
 * يطابق منطق Elm327.java + Obd.java + EscHybrid.java + Diag.java + Findings.java + HomeVerdict.java
 * مع جميع إصلاحات Ford Tool_Karaji 0.4 الستة وفلتر البلوتوث المباشر لقطعة KONNWEI KW906.
 */

(function (root) {
  const DtcDb =
    root.FordDtcDb ||
    (typeof require === "function" ? require("./dtc-db.js") : null);

  const APP_VERSION = "0.6.5";

  // ---- 1. حارس القراءة فقط (Read-Only Guard) ----

  const READ_SERVICES = new Set([
    0x01, 0x02, 0x03, 0x06, 0x07, 0x09, 0x0a,
    0x13, 0x17, 0x18, 0x19, 0x1a, 0x22
  ]);

  const SAFE_AT_RE =
    /^AT(Z|D|I|RV|DPN?|E0|L0|S0|H[01]|CAF1|SPA?[0-9A-C]|SH[0-7][0-9A-F]{2}|CRA[0-7][0-9A-F]{2}|C[FM][0-7][0-9A-F]{2}|FCSH[0-7][0-9A-F]{2}|FCSD[0-9A-F]{2,10}|FCSM[0-2]|ST[0-9A-F]{2})$/;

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
      throw new Error(
        `الأمر ${clean} مرفوض برمجياً: التطبيق في وضع القراءة فقط ولا يرسل أوامر مسح أو كتابة`
      );
    }
    return clean;
  }

  // الطلبات الوحيدة التي يجوز لـ writeOnce إرسالها. لا يُضاف إليها 745 ولا 760 أبداً.
  const WRITE_ALLOWED = Object.freeze({ "7E0": "04", "7E1": "04" });

  function notSentError(msg) {
    const err = new Error(msg);
    err.notSent = true;
    return err;
  }

  /**
   * تفسير سطور الرد على الخدمة 04. الرد 7F 04 78 معناه «تسلّمت الطلب فانتظر» وليس رفضاً،
   * فلا يُحسم به شيء ما لم يتبعه رد نهائي.
   */
  function parseClearReply(lines) {
    let final = null;
    let pending = false;
    for (const line of lines) {
      const l = line.toUpperCase().replace(/\s+/g, "");
      if (/^44([0-9A-F]{2})*$/.test(l)) {
        final = { outcome: "ACCEPTED", nrc: null };
        continue;
      }
      const m = /^7F04([0-9A-F]{2})/.exec(l);
      if (!m) continue;
      if (m[1] === "78") pending = true;
      else final = { outcome: "REFUSED", nrc: parseInt(m[1], 16) };
    }
    return { final, pending };
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // ---- 2. اتصال Web Bluetooth المباشر بقطعة KONNWEI KW906 ----

  const OPTIONAL_BLE_SERVICES = [
    "0000fff0-0000-1000-8000-00805f9b34fb",
    "0000ffe0-0000-1000-8000-00805f9b34fb",
    "000018f0-0000-1000-8000-00805f9b34fb",
    "e7810a71-73ae-499d-8c15-faa9aef0c3f2",
    "49535343-fe7d-4ae5-8fa9-9fafd205e455",
    "6e400001-b5a3-f393-e0a9-e50e24dcca9e",
    "0000ae00-0000-1000-8000-00805f9b34fb",
    "0000ae30-0000-1000-8000-00805f9b34fb",
    "00001800-0000-1000-8000-00805f9b34fb",
    "0000180a-0000-1000-8000-00805f9b34fb"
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

  class WebBleLink {
    constructor(logFn, onDisconnectCb) {
      this.log = logFn || (() => {});
      this.onDisconnectCb = onDisconnectCb || (() => {});
      this.device = null;
      this.server = null;
      this.rx = null;
      this.tx = null;
      this.serviceUuid = null;
      this.workingWrite = null;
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
      const wasConnected = this.connected;
      this.connected = false;
      this.log("[BLE] انقطع اتصال البلوتوث مع القطعة.");
      if (wasConnected) this.onDisconnectCb();
    }

    static pickPair(chars) {
      let rx = null;
      let txSeparate = null;
      let txAny = null;
      for (const c of chars) {
        const p = c.properties || {};
        if (!rx && (p.notify || p.indicate)) rx = c;
        if (p.writeWithoutResponse || p.write) {
          if (!txAny) txAny = c;
          if (c !== rx && !txSeparate) txSeparate = c;
        }
      }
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
      return rx && tx ? { rx, tx } : null;
    }

    async connect(filterMode = "konnwei") {
      if (typeof navigator === "undefined" || !navigator.bluetooth) {
        throw new Error(
          "هذا المتصفح لا يدعم Web Bluetooth. افتح الرابط داخل متصفح Bluefy على الآيفون."
        );
      }

      const reqOpts =
        filterMode === "all"
          ? {
              acceptAllDevices: true,
              optionalServices: OPTIONAL_BLE_SERVICES
            }
          : {
              filters: [
                { namePrefix: "KONNWEI" },
                { namePrefix: "OBD" },
                { namePrefix: "IOS-Vlink" },
                { services: ["0000fff0-0000-1000-8000-00805f9b34fb"] },
                { services: ["0000ffe0-0000-1000-8000-00805f9b34fb"] }
              ],
              optionalServices: OPTIONAL_BLE_SERVICES
            };

      this.log(
        filterMode === "all"
          ? "[BLE] البحث عن جميع أجهزة البلوتوث القريبة..."
          : "[BLE] البحث عن قطعة KONNWEI مباشرة..."
      );
      this.device = await navigator.bluetooth.requestDevice(reqOpts);
      const devName = this.device.name || "KONNWEI";
      this.log(`[BLE] تم اختيار القطعة: ${devName}`);
      this.device.addEventListener("gattserverdisconnected", this._onDisconnect);

      this.server = await this.device.gatt.connect();
      this.connected = true;

      const services = await this.server.getPrimaryServices();
      const serviceMap = [];
      for (const svc of services) {
        const uuid = String(svc.uuid).toLowerCase();
        try {
          const chars = await svc.getCharacteristics();
          serviceMap.push({ uuid, chars });
        } catch (_) {}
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
          "لم يُعثر على خدمة OBD تسلسلية (مثل fff0) في هذا الجهاز. تأكد من اختيار KONNWEI."
        );
      }

      this.serviceUuid = chosen.serviceUuid;
      this.rx = chosen.rx;
      this.tx = chosen.tx;
      await this.rx.startNotifications();
      this.rx.addEventListener("characteristicvaluechanged", this._onValueChanged);
      this.log(`[BLE] متصل عبر الخدمة ${this.serviceUuid} (RX: ${this.rx.uuid}, TX: ${this.tx.uuid})`);
    }

    clearIncoming() {
      this.buffer = "";
    }

    /**
     * once: للأمر الذي لا يجوز تكراره. يُرسل بالطريقة التي نجحت في القراءات السابقة وحدها،
     * لأن التحول إلى طريقة ثانية بعد فشل الأولى قد يرسل الأمر مرتين.
     */
    async sendAscii(str, { once = false } = {}) {
      if (!this.connected || !this.tx) {
        throw new Error("انقطع الاتصال بالقطعة؛ أعد الاتصال أولاً.");
      }
      const bytes = new Uint8Array(str.length);
      for (let i = 0; i < str.length; i++) {
        bytes[i] = str.charCodeAt(i) & 0x7f;
      }
      const chunkSize = 20;
      const props = this.tx.properties || {};
      let preferred = "writeValue";
      if (props.writeWithoutResponse && typeof this.tx.writeValueWithoutResponse === "function") {
        preferred = "writeValueWithoutResponse";
      } else if (props.write && typeof this.tx.writeValueWithResponse === "function") {
        preferred = "writeValueWithResponse";
      }
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        const slice = bytes.slice(offset, Math.min(bytes.length, offset + chunkSize));
        if (once) {
          await this.tx[this.workingWrite || preferred](slice);
        } else {
          try {
            await this.tx[preferred](slice);
            this.workingWrite = preferred;
          } catch (err) {
            if (preferred === "writeValue") throw err;
            await this.tx.writeValue(slice);
            this.workingWrite = "writeValue";
          }
        }
        if (offset + chunkSize < bytes.length) await sleep(15);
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
        await sleep(12);
      }
      const leftover = this.buffer;
      this.buffer = "";
      return { prompt: false, raw: leftover };
    }

    describe() {
      const name = this.device && this.device.name ? this.device.name : "KONNWEI";
      return `${name} (BLE)`;
    }

    close() {
      this.connected = false;
      try {
        if (this.rx) this.rx.removeEventListener("characteristicvaluechanged", this._onValueChanged);
      } catch (_) {}
      try {
        if (this.device) this.device.removeEventListener("gattserverdisconnected", this._onDisconnect);
      } catch (_) {}
      try {
        if (this.device && this.device.gatt && this.device.gatt.connected) {
          this.device.gatt.disconnect();
        }
      } catch (_) {}
    }
  }

  // ---- 3. محاكي فورد إسكيب 2007 الهجينة (حالة أعطال السيارة المسجلة / حالة سليمة) ----

  class SimEscape2007Link {
    constructor(profile = "faulty_escape2007", logFn = () => {}) {
      this.profile = profile;
      this.log = logFn;
      this.connected = false;
      this.curEcu = "7E0";
      this.speedKmh = 0;
      this.delayMs = 10;
      this.simOverrides = {}; // يسمح بمحاكاة تغيّر الحمل أثناء السير
      this._reply = "";
      this._prompt = true;
      this.cleared = { "7E0": false, "7E1": false };
      this.sent = []; // كل أمر مع عنوان الوحدة الموجّه إليها وقتها
    }

    // يحاكي أثر الخدمة 04 على ردود 7E0: قوائم فارغة وP1000 وفحوص جاهزية غير مكتملة وعدّادات مصفّرة
    _clearedReply(c) {
      const back = this.simOverrides.returnAfterClear;
      const map = {
        "0101": "410100076565",
        "0121": "41210000",
        "0130": "413000",
        "0131": "41310000",
        "03": "4300",
        "07": back ? "4701" + back : "4700",
        "1800FF00": back
          ? `008\r0:58021000FF${back.slice(0, 2)}\r1:${back.slice(2)}FF0000000000`
          : "58011000FF",
        "020200": "4202000000",
        "063A": "00B\r0:463A01800000\r1:00000000000000"
      };
      return map[c];
    }

    _clearService() {
      const reply = this.simOverrides.clearReply || (WRITE_ALLOWED[this.curEcu] ? "44" : "7F0411");
      if (reply === "TIMEOUT") this._prompt = false;
      const applied =
        this.simOverrides.clearApplied !== undefined
          ? this.simOverrides.clearApplied
          : /(^|\r)44/.test(reply);
      if (applied && WRITE_ALLOWED[this.curEcu]) this.cleared[this.curEcu] = true;
      return reply === "TIMEOUT" ? "" : reply;
    }

    async connect() {
      this.connected = true;
      this.log(
        `[محاكي] تشغيل محاكي فورد إسكيب 2007 الهجينة (${
          this.profile === "healthy" ? "سيارة سليمة" : "حالة سيارتك المسجلة"
        })`
      );
    }

    clearIncoming() {
      this._reply = "";
    }

    async sendAscii(str) {
      const c = str.trim().toUpperCase();
      const healthy = this.profile === "healthy";
      const ov = this.simOverrides || {};
      const pct = (val, dflt) =>
        (typeof val === "number" ? Math.round((val * 255) / 100) : dflt).toString(16).toUpperCase().padStart(2, "0");
      let out = "OK";
      this._prompt = true;
      this.sent.push({ ecu: this.curEcu, cmd: c });

      if (c === "04") out = this._clearService();
      else if (this.cleared["7E0"] && this.curEcu === "7E0" && this._clearedReply(c)) {
        out = this._clearedReply(c);
      } else if (this.cleared["7E1"] && this.curEcu === "7E1" && c === "1800FF00") out = "5800";
      else if (c === "ATZ" || c === "ATI") out = "ELM327 v1.5";
      else if (c === "ATRV") out = ov.portV || "14.3V";
      else if (c === "ATDP") out = "AUTO, ISO 15765-4 (CAN 11/500)";
      else if (c === "ATDPN") out = "A6";
      else if (c.startsWith("ATSH")) {
        this.curEcu = c.slice(4);
        out = "OK";
      } else if (c.startsWith("AT")) {
        out = "OK";
      } else if (c === "0902" && this.curEcu === "7E0") {
        // VIN تجريبي قياسي لفورد إسكيب 2007 هجينة دون أي رقم شاصي خاص
        out = "014\r0:49020131464D\r1:59553439483037\r2:4B303030303030";
      } else if (c === "0904" && this.curEcu === "7E0") {
        out = "013\r0:490401374D36\r1:352D3132413635\r2:302D41420000";
      } else if (this.curEcu === "7E0") {
        if (c === "0100") out = "4100BE3FB813";
        else if (c === "0120") out = "4120900FE011";
        else if (c === "0140") out = ov.noThrottlePids ? "41407A0C0000" : "41407ADC0000";
        else if (c === "0101") out = healthy ? "410100076500" : "410182076504";
        else if (c === "0104") {
          const ld = typeof ov.loadPct === "number" ? Math.round((ov.loadPct * 255) / 100) : 0x3a;
          out = "4104" + Math.max(0, Math.min(255, ld)).toString(16).toUpperCase().padStart(2, "0");
        } else if (c === "0105") {
          const ectByte = typeof ov.ectC === "number" ? Math.round(ov.ectC + 40) : healthy ? 0x80 : 0x6a;
          out = "4105" + Math.max(0, Math.min(255, ectByte)).toString(16).toUpperCase().padStart(2, "0");
        } else if (c === "0106") out = healthy ? "410681" : "410686";
        else if (c === "0107") out = healthy ? "41077E" : "41078E";
        else if (c === "010B") out = "410B22"; // 34 kPa MAP
        else if (c === "010C") {
          const rpm4 = typeof ov.rpm === "number" ? Math.round(ov.rpm * 4) : 0x16c4;
          out = "410C" + Math.max(0, Math.min(65535, rpm4)).toString(16).toUpperCase().padStart(4, "0");
        } else if (c === "010D") out = ov.speedReply || "410D" + Math.max(0, Math.min(255, Math.round(this.speedKmh))).toString(16).toUpperCase().padStart(2, "0");
        else if (c === "010E") out = "410E9C"; // 14.0 deg
        else if (c === "010F") out = "410F37"; // 15C
        else if (c === "0110") {
          const maf100 = typeof ov.mafGs === "number" ? Math.round(ov.mafGs * 100) : 0x0195;
          out = "4110" + Math.max(0, Math.min(65535, maf100)).toString(16).toUpperCase().padStart(4, "0");
        } else if (c === "0111") out = "4111" + pct(ov.throttlePct, 0x26); // 14.9%
        else if (c === "0149" && !ov.noThrottlePids) out = "4149" + pct(ov.pedalPct, 0x28);
        else if (c === "014A" && !ov.noThrottlePids) out = "414A" + pct(ov.pedalPct, 0x28);
        else if (c === "014C" && !ov.noThrottlePids) out = "414C" + pct(ov.throttleCmdPct, 0x24);
        else if (c === "0114") out = "41148C00"; // 0.70V
        else if (c === "0115") out = "411586FF"; // 0.67V
        else if (c === "0121") out = healthy ? "41210000" : "4121027F";
        else if (c === "0124") out = "412480208000"; // ~1.001 lambda
        else if (c === "012E") out = "412E20"; // 12.5% purge
        else if (c === "012F") out = "412F99"; // 60% fuel
        else if (c === "0130") out = "413025"; // 37 warmups
        else if (c === "0131") out = "413104B0"; // 1200 km since clear
        else if (c === "0132") out = "41320008"; // 2.0 Pa
        else if (c === "0133") out = "41335C"; // 92 kPa (Amman elevation!)
        else if (c === "013C") out = "413C15AE"; // 515 C catalyst
        else if (c === "0142") {
          const mv = typeof ov.auxV === "number" ? Math.round(ov.auxV * 1000) : 0x383c; // 14.40 V
          out = "4142" + mv.toString(16).toUpperCase().padStart(4, "0");
        }
        else if (c === "0146") out = "414636"; // 14C ambient
        else if (c === "03") {
          // في الفحص الحقيقي: 7E0 أرجعت P0A1F و P0457
          out = healthy ? "4300" : ov.reply03 || "43020A1F0457";
        } else if (c === "07") {
          out = healthy ? "4700" : "47010457";
        } else if (c === "0A") {
          out = ov.reply0A || "7F0A11";
        } else if (c === "1800FF00") {
          // قائمة فورد الخاصة على 7E0: P0A1F, P1A0F, P1A10, B1600, P0457, P1000
          out = healthy
            ? "5800"
            : "014\r0:58060A1F201A\r1:0F201A10209600\r2:20045760100020";
        } else if (c === "020200") {
          out = healthy ? "4202000000" : "4202000A1F";
        } else if (c === "020500") {
          out = "42050050"; // 40C at freeze frame
        } else if (c === "020C00") {
          out = "420C0012C0"; // 1200 rpm
        } else if (c === "020D00") {
          out = "420D0017"; // 23 km/h
        } else if (c === "020400") {
          out = "42040080"; // 50.2%
        } else if (c === "020700") {
          out = "4207008E"; // +10.9%
        } else if (c === "0600") {
          out = "4600C0000001";
        } else if (c === "0620") {
          out = "462000000041";
        } else if (c === "0640") {
          out = "464000000000";
        } else if (c === "0601") {
          out = "00B\r0:4601010A0190\r1:006403E8000000"; // O2 B1S1 PASS
        } else if (c === "0602") {
          // اختبار لم يعمل بعد (0, المسموح 0..0) لاختبار إصلاح Karaji 0.3
          out = "00B\r0:4602010A0000\r1:00000000000000";
        } else if (c === "063A") {
          // EVAP 0.090 in leak: FAIL في الفحص الحقيقي
          out = healthy
            ? "00B\r0:463A01800050\r1:00000100000000"
            : "00B\r0:463A01800190\r1:00000100000000";
        } else out = "NO DATA";
      } else if (this.curEcu === "7E1") {
        if (c === "0100") out = "410098188013";
        else if (c === "03") out = "4300";
        else if (c === "07") out = "4700";
        else if (c === "0A") out = "7F0A11";
        else if (c === "1800FF00") out = ov.extra7E1OwnHex || "5800";
        else if (c === "22490B") out = "62490B2EBF"; // 365.2V
        else if (c === "224983") {
          const mectByte = typeof ov.mectC === "number" ? Math.round(ov.mectC + 40) : 0x37;
          out = "624983" + Math.max(0, Math.min(255, mectByte)).toString(16).toUpperCase().padStart(2, "0");
        }
        else if (c === "224970") out = "6249700014"; // 20C motor coil
        else if (c === "224972") out = "6249720013"; // 19C gen coil
        else if (c === "221674") out = "62167401E3"; // 15.8C eCVT
        else out = "NO DATA";
      } else if (this.curEcu === "745") {
        if (c === "0100") out = "7F0111";
        else if (c === "03") out = "7F0311";
        else if (c === "07") out = "7F0711";
        else if (c === "0A") out = "7F0A11";
        else if (c === "1800FF00") {
          // فحص DiagZone على BCM/745 أظهر: P0A1F-20 (مخزن سابقاً) و P0AA7-60 (حاضر لحظة الطلب!)
          out = healthy ? "5800" : "008\r0:58020A1F200A\r1:A7600000000000";
        } else if (c === "224923") out = "62492386A7"; // 52.6%
        else if (c === "22490B") out = "62490B2EBF"; // 365.2V
        else if (c === "22A911") {
          const mdByte = typeof ov.modDeltaV === "number" ? Math.round(ov.modDeltaV / 0.05) : 0x03;
          out = "62A911" + Math.max(0, Math.min(255, mdByte)).toString(16).toUpperCase().padStart(2, "0");
        } else if (c === "22A914") out = "7F2231"; // مرفوض في هذه السيارة
        else if (c === "224911") out = ov.modTempsHex || "6249113D3A2B3C"; // 21 / 20 / 18 C
        else if (c === "22A912") out = healthy ? "62A9128A" : "62A9121B"; // 69A vs 13.5A (cold battery)
        else if (c === "22A90F") {
          const disByte = typeof ov.disLimA === "number" ? Math.round(ov.disLimA * 2) : 0x70;
          out = "62A90F" + Math.max(0, Math.min(255, disByte)).toString(16).toUpperCase().padStart(2, "0");
        }
        else out = "NO DATA";
      } else if (this.curEcu === "760") {
        if (c === "0100") out = "7F0111";
        else if (c === "03" || c === "07" || c === "0A") out = "7F" + c + "11";
        else if (c === "1800FF00") out = "5800"; // لا توجد أعطال فرامل
        else out = "NO DATA";
      } else {
        out = "NO DATA";
      }

      if (this.delayMs > 0) await sleep(this.delayMs);
      this._reply = `${out}\r>`;
    }

    async waitForPrompt() {
      const idx = this._reply.indexOf(">");
      const raw = idx >= 0 ? this._reply.slice(0, idx) : this._reply;
      this._reply = "";
      return { prompt: this._prompt, raw };
    }

    describe() {
      return this.profile === "healthy"
        ? "محاكي إسكيب 2007 (سليمة)"
        : "محاكي إسكيب 2007 (حالة سيارتك المسجلة)";
    }

    close() {
      this.connected = false;
    }
  }

  // ---- 4. طبقة ELM327 (قراءة فقط، تجميع الإطارات، وكشف الردود المتأخرة) ----

  class Elm327Session {
    constructor(link, logFn) {
      this.link = link;
      this.log = logFn || (() => {});
      this.can11 = false;
      this.cur = null;
      this.craOk = true;
      this.fcOk = true;
      this.fcSet = false;
      this.oldFilter = false;
      this.noPrompt = 0;
      this.lastRefused = false;
      // إصلاح Karaji 0.4 رقم 5: إسقاط طلب 22A914 بعد رفضين متتاليين (7F 22 31)
      this.refused22A914Count = 0;
      this.rawRecorder = null; // يسجل كل طلب ورد خام أثناء القراءة الكاملة
      this.adapterName = "";
      this.protocolName = "";
      this.portVoltage = "";
      this.inFlight = 0;
      this.writeKey = null; // ما دام قائماً لا يمر أي أمر إلا من writeOnce نفسها
    }

    async cmd(command, timeoutMs = 6000, key = null) {
      const clean = checkCommand(command);
      if (this.writeKey && key !== this.writeKey) {
        throw new Error("القطعة محجوزة الآن لتنفيذ أمر المسح؛ أعد المحاولة بعد انتهائه.");
      }
      let prompt;
      let raw;
      this.inFlight += 1;
      try {
        this.link.clearIncoming();
        await this.link.sendAscii(clean + "\r");
        ({ prompt, raw } = await this.link.waitForPrompt(timeoutMs));
      } finally {
        this.inFlight -= 1;
      }
      if (prompt) {
        this.noPrompt = 0;
      } else {
        this.noPrompt += 1;
        if (this.noPrompt >= 3) {
          throw new Error("توقفت القطعة عن الرد (3 طلبات متتالية بلا استجابة)");
        }
      }
      const lines = [];
      for (const part of raw.replace(/\n/g, "\r").split("\r")) {
        const t = part.trim();
        if (t && t.toUpperCase() !== clean) lines.push(t);
      }
      this.log(`> ${clean} => ${lines.length ? lines.join(" / ") : "(فارغ)"}`);
      return lines;
    }

    async init(protocol = "0") {
      const z = await this.cmd("ATZ", 4000);
      if (z.length === 0) {
        const i = await this.cmd("ATI", 3000);
        if (i.length === 0) {
          throw new Error(
            "لم ترد القطعة. تأكد من كبسها في المنفذ وإضاءة مصباحها وفتح السويتش على ON أو READY."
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
          "القطعة متصلة بالبلوتوث، لكن كمبيوتر السيارة لا يرد. افتح السويتش على ON أو شغّل السيارة في وضع P."
        );
      }
      let dpn = await this.cmd("ATDPN", 3000);
      for (let k = 0; k < 2 && (dpn.length === 0 || !/^A?[0-9A-C]$/i.test(dpn[0])); k++) {
        dpn = await this.cmd("ATDPN", 3000);
      }
      const proto = dpn.length === 0 ? "0" : dpn[0].toUpperCase().replace("A", "");
      this.can11 = proto === "6" || proto === "8";
      this.adapterName = (await this.cmd("ATI", 3000)).join(" ").trim();
      this.portVoltage = (await this.cmd("ATRV", 3000)).join(" ").trim();
      this.protocolName = (await this.cmd("ATDP", 3000)).join(" ").trim();
      if (!/^[1-9A-C]$/.test(proto)) {
        this.can11 =
          this.protocolName.toUpperCase().includes("CAN") &&
          this.protocolName.includes("11/");
      }
    }

    async _confirmed(at, optional, key = null) {
      for (let i = 0; i < 3; i++) {
        const r = await this.cmd(at, 3000, key);
        if (r.some((l) => l.toUpperCase() === "OK")) return true;
        if (optional && r.some((l) => l.includes("?"))) return false;
      }
      throw new Error(`لم تؤكد القطعة ضبط عنوان الوحدة (${at})`);
    }

    forgetAddress() {
      this.cur = null;
    }

    async setEcu(addr, key = null) {
      const target = addr.toUpperCase();
      if (!this.can11 || target === this.cur) return;
      if (!/^[0-7][0-9A-F]{2}$/.test(target)) {
        throw new Error(`عنوان وحدة غير صالح: ${target}`);
      }
      this.cur = null;
      await this._confirmed("ATSH" + target, false, key);
      const reply = (parseInt(target, 16) + 8).toString(16).toUpperCase().padStart(3, "0");
      if (this.craOk) {
        const ok = await this._confirmed("ATCRA" + reply, true, key);
        if (!ok) this.craOk = false;
      }
      if (this.oldFilter && !/^7E[0-7]$/.test(target)) {
        await this.cmd("ATCF" + reply, 3000, key);
        await this.cmd("ATCM7FF", 3000, key);
      }
      if (this.fcOk) {
        const fcResp = await this.cmd("ATFCSH" + target, 3000, key);
        if (fcResp.some((l) => l.includes("?"))) {
          this.fcOk = false;
        } else if (!this.fcSet) {
          await this.cmd("ATFCSD300000", 3000, key);
          await this.cmd("ATFCSM1", 3000, key);
          this.fcSet = true;
        }
      }
      this.cur = target;
    }

    /**
     * مسار الكتابة الوحيد في التطبيق كله: الخدمة 04 لوحدة واحدة، مرة واحدة، بلا إعادة محاولة.
     * كل خطأ يسبق خروج الأمر يُرمى وعليه notSent = true. أما بعد خروجه فلا يُرمى شيء،
     * بل يُرجع NO_ANSWER لأن السيارة قد تكون نفّذت الطلب وإن لم يصل ردها.
     */
    async writeOnce(ticket, unit, timeoutMs = 8000) {
      if (!ticket || typeof ticket.take !== "function" || typeof ticket.assertLive !== "function") {
        throw notSentError("لا كتابة بلا تذكرة صالحة.");
      }
      if (!unit || !WRITE_ALLOWED[unit.addr] || unit.request !== WRITE_ALLOWED[unit.addr]) {
        throw notSentError("هذه الوحدة أو هذا الطلب خارج المسموح به للمسح.");
      }
      if (this.writeKey || this.inFlight > 0) {
        throw notSentError("القطعة مشغولة بقراءة أخرى؛ لم يُرسل أمر المسح.");
      }
      if (this.noPrompt > 0) {
        throw notSentError("آخر طلب لم تردّ عليه القطعة؛ لم يُرسل أمر المسح.");
      }

      const key = {};
      this.writeKey = key; // الحجز قبل أول await حتى لا تغيّر قراءة أخرى عنوان الوحدة
      let sent = false;
      const lines = [];
      try {
        ticket.take(unit, this);
        if (!this.can11 || !this.craOk) {
          throw new Error("لا يُسمح بالمسح إلا على CAN 11-bit مع فلتر رد مؤكد لوحدة بعينها.");
        }
        this.forgetAddress();
        await this.setEcu(unit.addr, key);
        // مهلة رد أطول داخل القطعة، لأن مسح الذاكرة أبطأ من القراءة
        await this.cmd("ATSTFF", 3000, key);
        if (this.cur !== unit.addr || !this.craOk || this.noPrompt > 0) {
          throw new Error("لم يتأكد توجيه القطعة إلى الوحدة المطلوبة وحدها.");
        }
        ticket.assertLive(this); // قد يكون الوضع أُقفل أثناء التوجيه

        this.link.clearIncoming();
        const deadline = Date.now() + timeoutMs;
        sent = true;
        await this.link.sendAscii("04\r", { once: true });
        for (;;) {
          const { prompt, raw } = await this.link.waitForPrompt(Math.max(1, deadline - Date.now()));
          const got = raw.split(/[\r\n]+/).map((x) => x.trim()).filter((x) => x && x !== "04");
          lines.push(...got);
          const { final, pending } = parseClearReply(lines);
          if (final || !pending || !prompt || got.length === 0 || Date.now() >= deadline) break;
        }
      } catch (err) {
        if (!sent) throw notSentError(err && err.message ? err.message : String(err));
        lines.push(`[${err && err.message ? err.message : err}]`);
      } finally {
        try {
          await this.cmd("ATST32", 3000, key); // المهلة الافتراضية للقطعة
        } catch (_) {}
        this.writeKey = null;
        this.forgetAddress();
      }

      const { final, pending } = parseClearReply(lines);
      const raw = lines.join(" / ");
      this.log(`> 04 [${unit.addr}] => ${raw || "(فارغ)"}`);
      return {
        outcome: final ? final.outcome : "NO_ANSWER",
        nrc: final ? final.nrc : null,
        pending: pending && !final,
        raw
      };
    }

    static answers(bytes, req) {
      if (bytes.length === 0) return true;
      const svc = parseInt(req.slice(0, 2), 16);
      if (bytes[0] === 0x7f) return bytes.length < 2 || bytes[1] === svc;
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
      for (const line of out) {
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
        if (!isFrame && /^7F[0-9A-F]{2}78$/.test(l)) continue;
        if (isFrame) {
          anyFrame = true;
          if (!/^[0-9A-F]$/.test(idx) || parseInt(idx, 16) !== nextFrame) framesOk = false;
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
      const bytes = single.concat(m);
      if (this.rawRecorder) {
        this.rawRecorder(this.cur || "default", req, hexBytes(bytes));
      }
      return bytes;
    }

    async query(req, timeoutMs = 6000) {
      const clean = checkCommand(req.replace(/\s+/g, ""));
      let r = await this._exchange(clean, timeoutMs);
      if (this.can11 && !Elm327Session.answers(r, clean)) {
        await sleep(150);
        r = await this._exchange(clean, timeoutMs);
        if (!Elm327Session.answers(r, clean)) return [];
      }
      this.lastRefused = r.length > 0 && r[0] === 0x7f;
      return r;
    }
  }

  // ---- 5. أدوات فك التشفير والمعادلات ----

  function hexBytes(arr, spaced = true) {
    return arr
      .map((b) => (b & 0xff).toString(16).toUpperCase().padStart(2, "0"))
      .join(spaced ? " " : "");
  }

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

  function startsWithBytes(arr, ...head) {
    if (!arr || arr.length < head.length) return false;
    for (let i = 0; i < head.length; i++) {
      if ((arr[i] & 0xff) !== head[i]) return false;
    }
    return true;
  }

  function positiveReply(arr, req) {
    return arr.length > 0 && (arr[0] & 0xff) === parseInt(req.slice(0, 2), 16) + 0x40;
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

  function decodeDtcWord(a, b) {
    const prefix = "PCBU"[(a >> 6) & 3];
    const d1 = (a >> 4) & 3;
    const d2 = (a & 0xf).toString(16).toUpperCase();
    const d3 = ((b >> 4) & 0xf).toString(16).toUpperCase();
    const d4 = (b & 0xf).toString(16).toUpperCase();
    return `${prefix}${d1}${d2}${d3}${d4}`;
  }

  function decodeDtcPairs(bytes) {
    const out = [];
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      if (bytes[i] !== 0 || bytes[i + 1] !== 0) {
        const c = decodeDtcWord(bytes[i], bytes[i + 1]);
        if (!out.includes(c)) out.push(c);
      }
    }
    return out;
  }

  // أثبت الفحص الحقيقي على فورد إسكيب 2007 يوم 31 ديسمبر أن كمبيوتر المحرك 7E0 يرجع بايت الحالة 0xFF
  // لكل الأكواد في الخدمة 1800FF00 (حشو ثابت)، بينما يرجع كمبيوتر البطارية 745 حالة حقيقية (0x20 مخزن سابقاً، 0x60 حاضر الآن).
  function isFillerMode18Status(s) {
    return s !== null && s !== undefined && (s & 0x100) === 0 && (s & 0xff) === 0xff;
  }

  function presentNowStatus(s) {
    if (s === null || s === undefined || isFillerMode18Status(s)) return false;
    return (s & 0x100) !== 0 ? (s & 0x01) !== 0 : (s & 0x40) !== 0;
  }

  // حالة الكود بأمانة: غياب «المعلّق» لا يثبت أن الكود قديم، وبايت FF لا يحدد شيئاً
  function codeStateArabic(entry) {
    if (presentNowStatus(entry.status)) return "حاضر الآن";
    if (entry.status !== null && entry.status !== undefined && !isFillerMode18Status(entry.status)) {
      return "مخزن من قبل، غير حاضر لحظة القراءة";
    }
    return (entry.labels || []).includes("pending")
      ? "معلّق: رُصد حديثاً، ولا يُعرف أحاضر هو الآن"
      : "مخزن، ولا يُعرف أحاضر هو الآن";
  }

  function statusByteArabic(s) {
    if (s === null || s === undefined) return "";
    if (isFillerMode18Status(s)) {
      return "مسجّل في الذاكرة (بايت FF لا يحدّد هل العطل حاضر الآن أم سابق)";
    }
    let now = false;
    let stored = false;
    if ((s & 0x100) !== 0) {
      now = (s & 0x01) !== 0;
      stored = (s & 0x08) !== 0;
      if (!now && !stored) return "معلّق (رُصد ولم يتأكد بعد)";
    } else {
      now = (s & 0x40) !== 0;
      stored = (s & 0x20) !== 0;
    }
    const base = now
      ? stored
        ? "حاضر الآن في هذه اللحظة"
        : "حاضر الآن (قيد التأكيد)"
      : "مخزن من قبل وغير حاضر في هذه اللحظة";
    const mil = (s & 0x80) !== 0 ? "، يطلب إضاءة لمبة التحذير" : "";
    return base + mil;
  }

  // بصمة محلية غير عكسية (FNV-1a) لربط الملاحظات بالسيارة دون حفظ رقم الشاصي الخام في مفاتيح التخزين
  function fnv1aHex(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, "0");
  }

  async function readCarIdentity(elm) {
    if (!elm.can11) {
      return {
        carKey: "car_default",
        maskedVin: null,
        summary: "بروتوكول غير CAN",
        isEscapeHybrid: false
      };
    }
    await elm.setEcu("7E0");
    const r = await elm.query("0902", 8000);
    const idx = findSeq(r, [0x49, 0x02]);
    if (idx >= 0) {
      let chars = "";
      for (let i = idx + 2; i < r.length; i++) {
        const b = r[i] & 0xff;
        if (b >= 48 && b <= 90) chars += String.fromCharCode(b);
      }
      const vin = chars.length > 17 ? chars.slice(chars.length - 17) : chars;
      if (/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) {
        const isFord =
          /^(1FA|1FB|1FC|1FD|1FM|1FT|2FA|2FM|3FA|3FM|4M2)/.test(vin);
        const isHybrid = vin[7] === "H";
        const yearMap = { "5": 2005, "6": 2006, "7": 2007, "8": 2008 };
        const year = yearMap[vin[9]] || null;
        return {
          carKey: "car_" + fnv1aHex(vin),
          maskedVin: vin.slice(0, 11) + "******",
          year,
          isEscapeHybrid: Boolean(isFord && isHybrid && (!year || (year >= 2005 && year <= 2008))),
          summary:
            isFord && isHybrid
              ? `فورد إسكيب هجينة ${year || "2005-2008"} (2.3L Hybrid)`
              : `مركبة (${year || "سنة غير محددة"})`
        };
      }
    }
    // في حال عدم إرجاع VIN، نتحقق من رد كمبيوتر القير أو البطارية
    await elm.setEcu("7E1");
    const tcmProbe = await elm.query("224983", 3500);
    if (startsWithBytes(tcmProbe, 0x62, 0x49, 0x83)) {
      return {
        carKey: "car_escape_novin",
        maskedVin: null,
        year: null,
        isEscapeHybrid: true,
        summary: "فورد إسكيب هجينة (تعرّف تلقائي من وحدة القير بدون شاصي)"
      };
    }
    return {
      carKey: "car_unknown",
      maskedVin: null,
      year: null,
      isEscapeHybrid: true,
      summary: "فورد إسكيب هجينة (وضع افتراضي)"
    };
  }

  // ---- 6. قراءة أكواد الأعطال (03 / 07 / 0A + قائمة فورد الخاصة 1800FF00 / 19020D) ----

  const KNOWN_ECUS = [
    { addr: "7E0", name: "كمبيوتر المحرك والقدرة (PCM)", hasOwnList: true },
    { addr: "7E1", name: "كمبيوتر القير الهجين والعواكس (TCM)", hasOwnList: true },
    { addr: "745", name: "كمبيوتر بطارية الهايبرد (TBCM)", hasOwnList: true },
    { addr: "760", name: "كمبيوتر الفرامل (ABS)", hasOwnList: true }
  ];

  async function readStandardModeCodes(elm, mode) {
    const r = await elm.query(mode, 5000);
    const refused = elm.lastRefused;
    if (!positiveReply(r, mode)) return { codes: null, refused };
    const body = r.slice(1);
    if (elm.can11) {
      if (body.length === 0) return { codes: null, refused: false };
      const count = body[0];
      const have = Math.floor((body.length - 1) / 2);
      if (count > have) return { codes: null, refused: false };
      return { codes: decodeDtcPairs(body.slice(1, 1 + 2 * count)), refused: false };
    }
    const cleanBody = body.length % 2 === 1 ? r.slice(2) : body;
    return { codes: decodeDtcPairs(cleanBody), refused: false };
  }

  async function readFordOwnCodes(elm, spoke) {
    let r = await elm.query("1800FF00", 5000);
    if (r.length === 0 && spoke) {
      r = await elm.query("1800FF00", 5000);
    }
    if (r.length === 0) return { codes: null, statusByCode: {}, subByteByCode: {}, refusal: null };

    const statusByCode = {};
    const subByteByCode = {};
    if (positiveReply(r, "18")) {
      const n = r.length < 2 ? -1 : r[1] & 0xff;
      if (n < 0 || r.length < 2 + 3 * n) {
        return { codes: null, statusByCode, subByteByCode, refusal: "رد مقطوع" };
      }
      const out = [];
      for (let i = 0; i < n; i++) {
        const a = r[2 + 3 * i] & 0xff;
        const b = r[3 + 3 * i] & 0xff;
        const st = r[4 + 3 * i] & 0xff;
        if (a === 0 && b === 0) continue;
        const code = decodeDtcWord(a, b);
        if (!out.includes(code)) out.push(code);
        statusByCode[code] = st;
        subByteByCode[code] = st.toString(16).toUpperCase().padStart(2, "0");
      }
      return { codes: out, statusByCode, subByteByCode, refusal: null };
    }

    const refusal18 = hexBytes(r);
    r = await elm.query("19020D", 5000);
    if (!startsWithBytes(r, 0x59, 0x02) || r.length < 3 || (r.length - 3) % 4 !== 0) {
      return { codes: null, statusByCode, subByteByCode, refusal: refusal18 };
    }
    const out = [];
    for (let i = 3; i + 3 < r.length; i += 4) {
      const st = r[i + 3] & 0xff;
      if ((st & 0x0d) !== 0) {
        const a = r[i] & 0xff;
        const b = r[i + 1] & 0xff;
        const sub = r[i + 2] & 0xff;
        if (a === 0 && b === 0) continue;
        const code = decodeDtcWord(a, b);
        if (!out.includes(code)) out.push(code);
        statusByCode[code] = 0x100 | st;
        subByteByCode[code] = sub.toString(16).toUpperCase().padStart(2, "0");
      }
    }
    return { codes: out, statusByCode, subByteByCode, refusal: null };
  }

  async function readUnitCodes(elm, ecuMeta) {
    const addr = ecuMeta.addr;
    await elm.setEcu(addr);

    const lists = {};
    let refused03 = false;
    let pendingLost = false;

    const r03 = await readStandardModeCodes(elm, "03");
    refused03 = r03.refused;
    if (r03.codes !== null) lists.stored = r03.codes;

    let r07 = await readStandardModeCodes(elm, "07");
    if (r07.codes === null && !r07.refused && Object.keys(lists).length > 0) {
      r07 = await readStandardModeCodes(elm, "07");
      if (r07.codes === null && !r07.refused) pendingLost = true;
    }
    if (r07.codes !== null) lists.pending = r07.codes;

    const r0A = await readStandardModeCodes(elm, "0A");
    if (r0A.codes !== null) lists.permanent = r0A.codes;

    if (!lists.stored && Object.keys(lists).length > 0 && !refused03) {
      const retry03 = await readStandardModeCodes(elm, "03");
      if (retry03.codes !== null) lists.stored = retry03.codes;
    }

    let ownRead = false;
    let statusByCode = {};
    let subByteByCode = {};
    let ownRefusal = null;

    if (elm.can11) {
      const ownRes = await readFordOwnCodes(elm, Object.keys(lists).length > 0 || refused03);
      statusByCode = ownRes.statusByCode;
      subByteByCode = ownRes.subByteByCode;
      ownRefusal = ownRes.refusal;
      if (ownRes.codes !== null) {
        ownRead = true;
        const asStored = !lists.stored && (refused03 || !/^7E[0-7]$/.test(addr));
        lists[asStored ? "stored" : "own"] = ownRes.codes;
        if (asStored) lists.own = ownRes.codes;
      }
    }

    if (Object.keys(lists).length === 0 && elm.can11) {
      let fb = await elm.query("13", 4000);
      if (!positiveReply(fb, "13")) {
        fb = await elm.query("1802FF00", 4000);
      }
      if (fb.length >= 2 && (fb[0] === 0x53 || fb[0] === 0x58)) {
        const count = fb[1];
        const body = fb.slice(2);
        const step = body.length >= 3 * count ? 3 : 2;
        const parsed = [];
        if (body.length >= 2 * count) {
          for (let i = 0; i < count * step && i + 1 < body.length; i += step) {
            const c = decodeDtcWord(body[i], body[i + 1]);
            if (!parsed.includes(c)) parsed.push(c);
          }
          lists.stored = parsed;
        }
      }
    }

    const answeredAny = Object.keys(lists).length > 0;
    const storedOk = Array.isArray(lists.stored);
    const byCode = new Map();

    for (const [listName, arr] of Object.entries(lists)) {
      for (const code of arr) {
        if (!byCode.has(code)) {
          byCode.set(code, {
            addr,
            ecuName: ecuMeta.name,
            code,
            labels: [],
            status: statusByCode[code] !== undefined ? statusByCode[code] : null,
            subByte: subByteByCode[code] || null,
            info: DtcDb.lookupDtc(code)
          });
        }
        const item = byCode.get(code);
        if (!item.labels.includes(listName)) item.labels.push(listName);
      }
    }

    return {
      addr,
      ecuName: ecuMeta.name,
      answeredAny,
      storedOk,
      ownRead,
      ownRefusal,
      pendingLost,
      entries: Array.from(byCode.values())
    };
  }

  async function probeBattery745IfSilent(elm) {
    for (const way of [1, 2]) {
      elm.oldFilter = way === 2;
      elm.forgetAddress();
      await elm.setEcu("745");
      for (const req of ["224923", "1800FF00", "22490B"]) {
        const r = await elm.query(req, 3500);
        if (r.length > 0) return true;
      }
    }
    elm.oldFilter = false;
    elm.forgetAddress();
    return false;
  }

  async function readAllFaultCodes(elm) {
    const units = [];
    const allEntries = [];
    const unread = [];

    for (const meta of KNOWN_ECUS) {
      let u = await readUnitCodes(elm, meta);
      if (meta.addr === "745" && !u.answeredAny && elm.can11) {
        const ok = await probeBattery745IfSilent(elm);
        if (ok) u = await readUnitCodes(elm, meta);
      }
      units.push(u);

      if (!u.answeredAny) {
        unread.push(meta.addr);
        continue;
      }
      if (!u.storedOk) unread.push(`${meta.addr} (الأعطال المخزنة)`);
      if (meta.hasOwnList && /^7E0|7E1|745$/.test(meta.addr) && !u.ownRead) {
        unread.push(`${meta.addr} (قائمة فورد الخاصة)`);
      }
      if (u.pendingLost) unread.push(`${meta.addr} (الأعطال المعلّقة)`);

      for (const e of u.entries) allEntries.push(e);
    }

    return { units, entries: allEntries, unread };
  }

  // ---- 7. قراءات بطارية الهايبرد والمحرك الحية (مع إصلاحات Karaji 0.4) ----

  function packVolts(raw, fromBatteryUnit) {
    const a = (raw * 1000.0) / 131072.0;
    const b = (raw * 1000.0) / 32768.0;
    const first = fromBatteryUnit ? a : b;
    const other = fromBatteryUnit ? b : a;
    const okFirst = first >= 150 && first <= 450;
    const okOther = other >= 150 && other <= 450;
    return !okFirst && okOther ? other : first;
  }

  // إصلاح Karaji 0.4 رقم 1: اختيار البايت الواقع بين الأدنى والأعلى متوسطاً لحرارة وحدات البطارية
  function decodeModuleTemps(tail) {
    if (!tail || tail.length < 2) return { max: null, min: null, avg: null };
    const tmax = tail[0] - 40;
    const tmin = tail[1] - 40;
    const lo = Math.min(tmin, tmax);
    const hi = Math.max(tmin, tmax);
    let avg = null;
    for (let i = 2; i < tail.length; i++) {
      const cand = tail[i] - 40;
      if (cand >= lo && cand <= hi) {
        avg = cand;
        break;
      }
    }
    if (avg === null) avg = (tmax + tmin) / 2.0;
    return { max: tmax, min: tmin, avg };
  }

  function plausible(key, v) {
    if (v === null || v === undefined || Number.isNaN(v) || !Number.isFinite(v)) return false;
    if (key === "soc") return v >= 0 && v <= 100;
    if (key === "pack_v" || key === "pack_v_tcm") return v >= 150 && v <= 450;
    if (key === "mod_delta") return v >= 0 && v <= 12.75;
    if (key === "aux_v") return v >= 6 && v <= 17.5;
    if (key === "chg_lim" || key === "dis_lim") return v >= 0 && v <= 127.5;
    if (key === "mect") return v > -40 && v <= 150;
    if (key === "mot_t" || key === "gen_t" || key === "tft") return v >= -40 && v <= 250;
    if (key === "batt_t" || key.startsWith("mod_t")) return v > -40 && v <= 100;
    return true;
  }

  async function readHybridAndEngine(elm) {
    const v = {
      soc: null,
      pack_v: null,
      mod_delta: null,
      batt_t: null,
      mod_tmax: null,
      mod_tmin: null,
      mod_tavg: null,
      chg_lim: null,
      dis_lim: null,
      pack_v_tcm: null,
      mect: null,
      mot_t: null,
      gen_t: null,
      tft: null,
      aux_v: null,
      aux_from_adapter: false,
      engine_c: null,
      rpm: null,
      stft: null,
      ltft: null,
      total_trim: null,
      km_with_mil: null,
      warmups_since_clear: null,
      km_since_clear: null
    };

    if (!elm.can11) return v;

    // 745: كمبيوتر بطارية الهايبرد
    await elm.setEcu("745");
    let t = extractTail(await elm.query("224923", 4000), [0x62, 0x49, 0x23]);
    if (!t) {
      // محاولة استعادة 745 إن كانت صامتة
      if (await probeBattery745IfSilent(elm)) {
        await elm.setEcu("745");
        t = extractTail(await elm.query("224923", 4000), [0x62, 0x49, 0x23]);
      }
    }
    if (t && t.length >= 2) v.soc = (u16(t, 0) * 100.0) / 65536.0;

    t = extractTail(await elm.query("22490B", 4000), [0x62, 0x49, 0x0b]);
    if (t && t.length >= 2) v.pack_v = packVolts(u16(t, 0), true);

    t = extractTail(await elm.query("22A911", 4000), [0x62, 0xa9, 0x11]);
    if (t && t.length >= 1) v.mod_delta = t[0] * 0.05;

    // إصلاح Karaji 0.4 رقم 5: التوقف عن سؤال 22A914 بعد رفضين (7F 22 31)
    if (elm.refused22A914Count < 2) {
      const rBattT = await elm.query("22A914", 3500);
      if (startsWithBytes(rBattT, 0x7f, 0x22)) {
        elm.refused22A914Count += 1;
      } else {
        const tailBt = extractTail(rBattT, [0x62, 0xa9, 0x14]);
        if (tailBt && tailBt.length >= 1) v.batt_t = tailBt[0] - 40;
      }
    }

    t = extractTail(await elm.query("224911", 4000), [0x62, 0x49, 0x11]);
    if (t && t.length >= 2) {
      const mt = decodeModuleTemps(t);
      v.mod_tmax = mt.max;
      v.mod_tmin = mt.min;
      v.mod_tavg = mt.avg;
    }

    t = extractTail(await elm.query("22A912", 4000), [0x62, 0xa9, 0x12]);
    if (t && t.length >= 1) v.chg_lim = t[0] * 0.5;

    t = extractTail(await elm.query("22A90F", 4000), [0x62, 0xa9, 0x0f]);
    if (t && t.length >= 1) v.dis_lim = t[0] * 0.5;

    // 7E1: كمبيوتر القير الهجين والعواكس
    await elm.setEcu("7E1");
    t = extractTail(await elm.query("22490B", 4000), [0x62, 0x49, 0x0b]);
    if (t && t.length >= 2) v.pack_v_tcm = packVolts(u16(t, 0), false);

    t = extractTail(await elm.query("224983", 4000), [0x62, 0x49, 0x83]);
    if (t && t.length >= 1) v.mect = t[0] - 40;

    t = extractTail(await elm.query("224970", 4000), [0x62, 0x49, 0x70]);
    if (t && t.length >= 2) v.mot_t = s16(t, 0);

    t = extractTail(await elm.query("224972", 4000), [0x62, 0x49, 0x72]);
    if (t && t.length >= 2) v.gen_t = s16(t, 0);

    t = extractTail(await elm.query("221674", 4000), [0x62, 0x16, 0x74]);
    if (t && t.length >= 2) v.tft = (s16(t, 0) / 8.0 - 32.0) / 1.8;

    // 7E0: كمبيوتر المحرك (حرارة، دوران، 12V، تصحيح الوقود، المسافة منذ المسح)
    await elm.setEcu("7E0");
    t = extractTail(await elm.query("0105", 3500), [0x41, 0x05]);
    if (t && t.length >= 1) v.engine_c = t[0] - 40;

    t = extractTail(await elm.query("010C", 3500), [0x41, 0x0c]);
    if (t && t.length >= 2) v.rpm = u16(t, 0) / 4.0;

    t = extractTail(await elm.query("0142", 3500), [0x41, 0x42]);
    if (t && t.length >= 2) v.aux_v = u16(t, 0) / 1000.0;

    t = extractTail(await elm.query("0106", 3500), [0x41, 0x06]);
    if (t && t.length >= 1) v.stft = (t[0] * 100.0) / 128.0 - 100.0;

    t = extractTail(await elm.query("0107", 3500), [0x41, 0x07]);
    if (t && t.length >= 1) v.ltft = (t[0] * 100.0) / 128.0 - 100.0;

    if (v.stft !== null && v.ltft !== null) v.total_trim = v.stft + v.ltft;
    else if (v.ltft !== null) v.total_trim = v.ltft;

    t = extractTail(await elm.query("0121", 3500), [0x41, 0x21]);
    if (t && t.length >= 2) v.km_with_mil = u16(t, 0);

    t = extractTail(await elm.query("0130", 3500), [0x41, 0x30]);
    if (t && t.length >= 1) v.warmups_since_clear = t[0];

    t = extractTail(await elm.query("0131", 3500), [0x41, 0x31]);
    if (t && t.length >= 2) v.km_since_clear = u16(t, 0);

    // تنظيف القيم غير المنطقية
    for (const key of Object.keys(v)) {
      if (typeof v[key] === "number" && !plausible(key, v[key])) {
        v[key] = null;
      }
    }

    if (v.aux_v === null && elm.portVoltage) {
      const m = parseFloat(elm.portVoltage.replace(/[^0-9.]/g, ""));
      if (plausible("aux_v", m)) {
        v.aux_v = m;
        v.aux_from_adapter = true;
      }
    }

    return v;
  }

  function batteryUnreadable(v) {
    if (!v) return true;
    const keys = ["soc", "pack_v", "mod_delta", "batt_t", "mod_tmax", "mod_tmin", "mod_tavg", "chg_lim", "dis_lim"];
    let count = 0;
    for (const k of keys) {
      if (typeof v[k] === "number" && !Number.isNaN(v[k])) count++;
    }
    return count < 3 || v.soc === null;
  }

  function battTempMax(v) {
    if (!v) return null;
    let mx = null;
    for (const k of ["batt_t", "mod_tmax", "mod_tavg"]) {
      if (typeof v[k] === "number" && (mx === null || v[k] > mx)) mx = v[k];
    }
    return mx;
  }

  function coldOrFullBattery(v) {
    const bt = battTempMax(v);
    return (bt !== null && bt < 25) || (v && v.soc !== null && v.soc >= 65);
  }

  function buildBatteryNotes(v) {
    const notes = [];
    if (!v) return notes;
    if (v.soc !== null) {
      notes.push({
        tone: v.soc < 25 || v.soc > 85 ? "warn" : "normal",
        text: `نسبة شحن البطارية: ${Math.round(v.soc)}% (تحافظ السيارة عليها في القيادة العادية قرب 53%؛ ينبّه التطبيق تحت 25% أو فوق 85%).`
      });
    }
    const pv = v.pack_v !== null ? v.pack_v : v.pack_v_tcm;
    if (pv !== null) {
      notes.push({
        tone: "normal",
        text: `فولتية بطارية الهايبرد: ${pv.toFixed(1)} V${v.pack_v === null ? " (مقروءة من كمبيوتر القير)" : ""} — الجهد الاسمي نحو 330V ويرتفع مع الشحن.`
      });
    }
    if (v.pack_v !== null && v.pack_v_tcm !== null && Math.abs(v.pack_v - v.pack_v_tcm) > 25) {
      notes.push({
        tone: "warn",
        text: `اختلاف بين قراءة البطارية (${v.pack_v.toFixed(0)}V) وقراءة القير (${v.pack_v_tcm.toFixed(0)}V). إن استمر الفرق فراجع الحساس.`
      });
    }
    if (v.mod_delta !== null) {
      notes.push({
        tone: v.mod_delta >= 1.0 ? "warn" : "normal",
        text: `فرق جهد مجموعات البطارية: ${v.mod_delta.toFixed(2)} V (لا تنشر فورد حداً رسمياً؛ تزايده يدل على عدم توازن الخلايا).`
      });
    }
    const tmax = battTempMax(v);
    if (tmax !== null) {
      if (tmax >= 60) {
        notes.push({
          tone: "danger",
          text: `البطارية ساخنة جداً (${Math.round(tmax)}°C): عند نحو 60°C قد تفصل السيارة البطارية وتتوقف. أوقفها لتبرد وافحص المروحتين والفلتر والمكيّف فوراً.`
        });
      } else if (tmax >= 50) {
        notes.push({
          tone: "warn",
          text: `حرارة البطارية مرتفعة (${Math.round(tmax)}°C): افحص مروحتي البطارية وفلتر الهواء الخلفي الأيسر وتبريد المكيّف.`
        });
      } else {
        notes.push({
          tone: "normal",
          text: `حرارة خلايا البطارية: أعلى ${v.mod_tmax ?? Math.round(tmax)}°C / متوسط ${v.mod_tavg !== null ? Math.round(v.mod_tavg) : "?"}°C / أدنى ${v.mod_tmin ?? "?"}°C.`
        });
      }
    }
    if (v.mod_tmax !== null && v.mod_tmin !== null && v.mod_tmax - v.mod_tmin >= 10) {
      notes.push({
        tone: "warn",
        text: `فرق الحرارة بين أسخن وأبرد مجموعة في البطارية (${Math.round(v.mod_tmax - v.mod_tmin)}°C): قد يشير لانسداد مجرى هواء أو ضعف مروحة أو خلل حساس.`
      });
    }
    if (v.chg_lim !== null || v.dis_lim !== null) {
      const low = (v.chg_lim !== null && v.chg_lim < 30) || (v.dis_lim !== null && v.dis_lim < 30);
      if (low && coldOrFullBattery(v)) {
        notes.push({
          tone: "normal",
          text: `حدود تيار البطارية: شحن ${v.chg_lim ?? "?"} A / تفريغ ${v.dis_lim ?? "?"} A — منخفضة. قد يكون ذلك من برودة البطارية (أقل من 25°C) أو امتلائها، ولا يُجزم به من قراءة واحدة.`
        });
      } else if (low) {
        notes.push({
          tone: "warn",
          text: `تخفيض في حدود تيار البطارية: شحن ${v.chg_lim ?? "?"} A / تفريغ ${v.dis_lim ?? "?"} A (السليمة الدافئة تقارب 69A) — السيارة تحمي البطارية.`
        });
      } else {
        notes.push({
          tone: "normal",
          text: `حدود تيار البطارية المسموحة: شحن ${v.chg_lim ?? "?"} A / تفريغ ${v.dis_lim ?? "?"} A.`
        });
      }
    }
    if (v.mect !== null) {
      notes.push({
        tone: v.mect > 65 ? "danger" : "normal",
        text:
          v.mect > 65
            ? `حرارة سائل تبريد إلكترونيات الهايبرد MECS مرتفعة (${Math.round(v.mect)}°C — الحد الطبيعي في دليل فورد لا يتجاوز 65°C). افحص مضخة التبريد فوراً (استدعاء 14S19).`
            : `حرارة سائل تبريد إلكترونيات الهايبرد (MECS): ${Math.round(v.mect)}°C (الطبيعي <= 65°C).`
      });
    }
    if (v.aux_v !== null) {
      const started = v.rpm !== null && v.rpm > 0;
      if (v.aux_v < 11.8) {
        notes.push({
          tone: "danger",
          text: `فولتية 12V منخفضة جداً (${v.aux_v.toFixed(2)}V). إن كانت السيارة في وضع READY فمحوّل DC/DC لا يشحن البطارية الصغيرة.`
        });
      } else if (v.aux_v < 13.0 && started) {
        notes.push({
          tone: "warn",
          text: `فولتية 12V (${v.aux_v.toFixed(2)}V) أقل من المعتاد والمحرك دائر (الطبيعي في READY بين 13.5 و 14.5V).`
        });
      } else {
        notes.push({
          tone: "normal",
          text: `فولتية نظام 12V: ${v.aux_v.toFixed(2)} V${v.aux_from_adapter ? " (من منفذ القطعة)" : ""}.`
        });
      }
    }
    return notes;
  }

  // ---- 8. قراءة الجاهزية والفحص الذاتي (Mode 01 PID 01 + Mode 06 مع إصلاح Karaji 0.3) ----

  const MONITORS_SPARK_AR = [
    "دبة التلوث (Catalyst)",
    "سخان دبة التلوث",
    "منظومة بخار الوقود (EVAP)",
    "الهواء الثانوي",
    "غاز التبريد",
    "حساسات الأكسجين",
    "سخانات حساسات الأكسجين",
    "تدوير غاز العادم (EGR) / توقيت الصمامات"
  ];

  function midNameAr(mid) {
    const names = {
      0x01: "حساس الأكسجين الأمامي (B1S1)",
      0x02: "حساس الأكسجين الخلفي (B1S2)",
      0x21: "كفاءة دبة التلوث (Catalyst B1)",
      0x31: "مراقب نظام EGR",
      0x35: "توقيت الصمامات المتغير (VCT)",
      0x39: "بخار الوقود — غطاء مفتوح / تسرب كبير",
      0x3a: "بخار الوقود — اختبار تسرب 0.090 بوصة",
      0x3b: "بخار الوقود — اختبار تسرب 0.040 بوصة",
      0x3c: "بخار الوقود — اختبار تسرب 0.020 بوصة",
      0x3d: "تدفق صمام تصريف البخار (Purge)",
      0x41: "سخان حساس الأكسجين الأمامي",
      0x42: "سخان حساس الأكسجين الخلفي",
      0x81: "نظام الوقود (الضفة 1)",
      0xa1: "مراقب تقطيع الإشعال (كل الأسطوانات)"
    };
    if (names[mid]) return names[mid];
    if (mid >= 0xa2 && mid <= 0xa9) return `تقطيع إشعال الأسطوانة ${mid - 0xa1}`;
    return `مراقب فحص ذاتي 0x${mid.toString(16).toUpperCase().padStart(2, "0")}`;
  }

  async function readReadiness(elm) {
    if (!elm.can11) return null;
    await elm.setEcu("7E0");
    const r = await elm.query("0101", 4000);
    if (!startsWithBytes(r, 0x41, 0x01) || r.length < 6) return null;
    const a = r[2] & 0xff;
    const b = r[3] & 0xff;
    const c = r[4] & 0xff;
    const d = r[5] & 0xff;

    const monitors = [];
    const baseNames = ["تقطيع الإشعال (Misfire)", "منظومة الوقود", "المكونات الشاملة"];
    for (let bit = 0; bit < 3; bit++) {
      if ((b & (1 << bit)) !== 0) {
        monitors.push({
          name: baseNames[bit],
          done: (b & (1 << (bit + 4))) === 0
        });
      }
    }
    if ((b & 0x08) === 0) {
      for (let bit = 0; bit < 8; bit++) {
        if ((c & (1 << bit)) !== 0) {
          monitors.push({
            name: MONITORS_SPARK_AR[bit],
            done: (d & (1 << bit)) === 0
          });
        }
      }
    }
    return {
      mil: (a & 0x80) !== 0,
      count: a & 0x7f,
      monitors
    };
  }

  async function readMode06(elm) {
    if (!elm.can11) return [];
    await elm.setEcu("7E0");
    const mids = [];
    for (let base = 0; base < 0x100; base += 0x20) {
      const hexBase = base.toString(16).toUpperCase().padStart(2, "0");
      const r = await elm.query("06" + hexBase, 4000);
      if (!startsWithBytes(r, 0x46, base) || r.length < 6) break;
      const mask =
        (((r[2] & 0xff) * 16777216) +
          ((r[3] & 0xff) << 16) +
          ((r[4] & 0xff) << 8) +
          (r[5] & 0xff)) >>>
        0;
      for (let n = 0; n < 32; n++) {
        if (((mask >>> (31 - n)) & 1) !== 0) mids.push(base + n + 1);
      }
      if ((mask & 1) === 0) break;
    }

    const results = [];
    for (const mid of mids) {
      if (mid % 0x20 === 0) continue;
      const hexMid = mid.toString(16).toUpperCase().padStart(2, "0");
      const r = await elm.query("06" + hexMid, 4000);
      if (!startsWithBytes(r, 0x46, mid)) continue;
      const body = r.slice(1);
      for (let j = 0; j + 8 < body.length; j += 9) {
        if (body[j] !== mid) break;
        const vals = [
          (body[j + 3] << 8) | body[j + 4],
          (body[j + 5] << 8) | body[j + 6],
          (body[j + 7] << 8) | body[j + 8]
        ];
        if (body[j + 2] >= 0x80) {
          for (let k = 0; k < 3; k++) {
            if ((vals[k] & 0x8000) !== 0) vals[k] -= 0x10000;
          }
        }
        // إصلاح Karaji 0.3: القيم الصفرية (0..0) أو (0..65535) تعني لم يُختبر بعد وليست نجاحاً!
        const notRun =
          (vals[0] === 0 && vals[1] === 0 && vals[2] === 0) ||
          (vals[1] === 0 && vals[2] === 65535);
        const passed = !notRun && vals[1] <= vals[0] && vals[0] <= vals[2];
        results.push({
          mid,
          midName: midNameAr(mid),
          tid: body[j + 1],
          value: vals[0],
          min: vals[1],
          max: vals[2],
          status: notRun ? "not_run" : passed ? "pass" : "fail"
        });
      }
    }
    return results;
  }

  // ---- 9. محرك الاستنتاج التشخيصي (Findings + HomeVerdict) ----

  const SHUTDOWN_CODES = ["P1A0A", "P1A04", "P1A10", "P1A14", "P1A0C", "P1A0F"];
  const HV_OFF_CODES = ["P0A0A", "P0A27", "P0A95", "P0AA6", "P0AA7", "P1A0A", "P1A0F", "P1A10", "P1A14"];
  const HV_DANGER_CODES = ["P0AA6", "P0AA7", "P0A0A", "P0A95", "P0A27", "P0A1F"];
  const PUMP_CIRCUIT_CODES = ["P0A05", "P0A06", "P0A07"];
  const INVERTER_CODES = [
    "P0A7A", "P0A78", "P1A07", "P0A90", "P0A92",
    "P0A7C", "P0A3C", "P0A3E", "P1A0D", "P1A0E", "P1A0F",
    "P0A05", "P0A06", "P0A07"
  ];
  const SUPPLY_CODES = ["P0A8D", "P0562", "P0A08", "P0A09", "B1318", "B1016", "B1342", "U0100", "U0101", "U1900", "U2023"];
  const FAN_CODES = ["P0A81", "P0A96", "P0A7E"];
  const PACK_CODES = ["P0A7F", "P0A80"];

  function analyzeFindings(codeEntries, live, unread, driverFlags, savedWarnings, readiness) {
    const out = [];
    const distinct = new Set();
    const presentSet = new Set();
    const explicitPastSet = new Set();
    const unsureSet = new Set();

    for (const ce of codeEntries || []) {
      if (ce.code === "P1000") continue;
      distinct.add(ce.code);
      if (ce.status === null || ce.status === undefined || isFillerMode18Status(ce.status)) {
        unsureSet.add(ce.code);
      } else if (presentNowStatus(ce.status)) {
        presentSet.add(ce.code);
      } else {
        explicitPastSet.add(ce.code);
      }
    }

    const pastSet = new Set();
    for (const c of distinct) {
      if (presentSet.has(c)) continue;
      if (explicitPastSet.has(c) || !unsureSet.has(c)) {
        pastSet.add(c);
      }
    }

    const flags = driverFlags || {};
    const covered = new Set();
    const hasAny = (arr) => arr.some((c) => distinct.has(c));
    const markCovered = (arr) => {
      for (const c of arr) if (distinct.has(c)) covered.add(c);
    };

    const started = live && live.rpm !== null && live.rpm > 0;
    const haveLive =
      live &&
      Object.entries(live).some(
        ([k, val]) => k !== "aux_from_adapter" && typeof val === "number"
      );
    const haveBattery = haveLive && !batteryUnreadable(live);

    // 1. سخونة المحرك الآن
    if (live && live.engine_c !== null && live.engine_c >= 115) {
      const own = distinct.has("P1285") || distinct.has("P1299");
      if (own) markCovered(["P1285", "P1299"]);
      out.push({
        title: "حرارة المحرك مرتفعة بشكل خطير الآن",
        confidence: own ? "مؤكد" : "قراءة حية",
        why: `حرارة سائل تبريد المحرك وصلت ${Math.round(live.engine_c)}°C (الطبيعي حول 90°C).`,
        drive: "أوقف المحرك فوراً ودعه يبرد تماماً ولا تفتح غطاء الرديتر الساخن. انقل السيارة بسطحة.",
        action: "افحص مستوى ماء التبريد والتهريبات والمراوح والترموستات.",
        level: 4
      });
    }

    // 2. مضخة تبريد إلكترونيات الهايبرد (MECS - استدعاء 14S19)
    const hasPumpCircuit = hasAny(PUMP_CIRCUIT_CODES);
    const hasInverter = hasAny(["P0A7A", "P0A78", "P1A07", "P0A90", "P0A92", "P0A7C", "P0A3C", "P0A3E", "P1A0D", "P1A0E"]);
    const mectHot = live && live.mect !== null && live.mect > 65;

    if (hasPumpCircuit || hasInverter || mectHot) {
      markCovered(PUMP_CIRCUIT_CODES);
      markCovered(["P0A7A", "P0A78", "P1A07", "P0A90", "P0A92", "P0A7C", "P0A3C", "P0A3E", "P1A0D", "P1A0E"]);
      const shutdown = hasAny(SHUTDOWN_CODES) || Boolean(flags.stopSeen);
      const lvl = shutdown ? 4 : 3;
      out.push({
        title: hasPumpCircuit
          ? "عطل كهربائي في دائرة مضخة تبريد إلكترونيات الهايبرد (MECS)"
          : "سخونة أو عطل في إلكترونيات الهايبرد — افحص مضخة التبريد MECS أولاً",
        confidence: hasPumpCircuit || mectHot ? "مرتفع" : "متوسط",
        why:
          (hasPumpCircuit
            ? "سجلت السيارة عطلاً في الدائرة الكهربائية لمضخة تبريد الإلكترونيات. "
            : hasInverter
              ? "يوجد كود عاكس/حرارة مدرج في نشرة مضخة التبريد TSB 08-24-5 (استدعاء فورد 14S19). "
              : "") +
          (live && live.mect !== null
            ? `حرارة سائل الإلكترونيات الآن ${Math.round(live.mect)}°C (الطبيعي <= 65°C).`
            : ""),
        drive:
          lvl === 4
            ? "لا تقُد السيارة قبل الفحص؛ قد تتوقف فجأة في الطريق. انقلها بسطحة."
            : "أوقفها لتبرد ولا تقُد إلا لكراج قريب بهدوء.",
        action:
          "مع فتح السويتش على RUN يجب أن تدور مضخة الإلكترونيات باستمرار (راقب حركة السائل في قربتها الصغيرة والسيارة باردة) وافحص فيوزها وكتاوتها واسأل الوكيل عن استدعاء 14S19.",
        level: lvl
      });
    }

    // 3. تغذية 12V وشحن DC/DC
    const hasSupply = hasAny(SUPPLY_CODES);
    const hvOff = hasAny(HV_OFF_CODES);
    const notCharging = live && live.aux_v !== null && live.aux_v < 12.8 && started;
    if (hasSupply || (notCharging && !hvOff)) {
      markCovered(SUPPLY_CODES);
      out.push({
        title: notCharging
          ? "بطارية 12V لا تُشحن أثناء دوران المحرك"
          : "ضعف في بطارية 12V أو اتصال الشبكة",
        confidence: notCharging ? "مرتفع" : "متوسط",
        why:
          live && live.aux_v !== null
            ? `قراءة 12V الحالية ${live.aux_v.toFixed(2)}V (الطبيعي في وضع READY بين 13.5 و 14.5V). ضعف بطارية 12V يسبب أعطال شبكة وإيقافات متكررة.`
            : "ظهرت أكواد جهد منخفض أو فقدان اتصال على الشبكة.",
        drive: notCharging
          ? "قد تنطفئ السيارة متى فرغت بطارية 12V؛ لا تقُد إلا لكراج قريب جداً نهاراً أو انقلها بسطحة."
          : "افحص بطارية 12V وأقطابها قريباً.",
        action: "اختبر بطارية 12V تحت الحمل ونظّف الأقطاب والتأريض وتأكد من شحن محوّل DC/DC في وضع READY.",
        level: notCharging || hasAny(["P0A8D", "P0562", "B1318"]) ? 3 : 2
      });
    }

    // 4. تبريد ومراوح بطارية الهايبرد
    const btMax = battTempMax(live);
    if (hasAny(FAN_CODES) || (btMax !== null && btMax >= 50)) {
      markCovered(FAN_CODES);
      const veryHot = (btMax !== null && btMax >= 60) || distinct.has("P0A7E");
      out.push({
        title: veryHot
          ? "بطارية الهايبرد ساخنة جداً — خطر فصل البطارية"
          : "خلل في مراوح أو تهوية بطارية الهايبرد",
        confidence: "متوسط",
        why:
          (btMax !== null ? `حرارة البطارية ${Math.round(btMax)}°C. ` : "") +
          (hasAny(["P0A81", "P0A96"])
            ? "يوجد كود عطل في مراوح البطارية (نشرة فورد TSB 16-0118 تستبدل المروحتين معاً بطقم 5M6Z-10C659-B)."
            : "انسداد فلتر هواء البطارية أو ضعف المراوح يرفع حرارة الحزمة."),
        drive: veryHot
          ? "أوقف السيارة في الظل لتبرد ثم توجه لكراج مختص بهدوء."
          : "تجنب الحر الشديد والطلوع الطويل وأصلح التبريد قريباً.",
        action: "افحص فلتر هواء البطارية خلف الديكور الخلفي الأيسر، وفتحة التهوية الجانبية، ومروحتي البطارية وتكييفها.",
        level: veryHot ? 3 : 2
      });
    }

    // 5. تدهور حزمة البطارية
    if (hasAny(PACK_CODES)) {
      markCovered(PACK_CODES);
      out.push({
        title: "بطارية الهايبرد ضعيفة السعة (كود نهاية العمر مخزن)",
        confidence: "مرتفع",
        why:
          "سجل كمبيوتر البطارية كود تدهور الحزمة." +
          (live && live.mod_delta !== null ? ` فرق جهد المجموعات الحالي ${live.mod_delta.toFixed(2)}V.` : ""),
        drive: "مشوار واحد هادئ إلى مختص هايبرد.",
        action: "افحص الحزمة لدى مختص هايبرد مع فحص المراوح والفلتر والمكيّف أولاً.",
        level: 3
      });
    }

    // 6. إصلاح Karaji 0.4 رقم 4: إظهار تصحيح الوقود (Fuel Trim >= 12%) على صفحة الفحص للهايبرد
    if (live && !distinct.has("P0171") && !distinct.has("P0172")) {
      const trimVal =
        live.total_trim !== null ? live.total_trim : live.ltft;
      if (trimVal !== null && Math.abs(trimVal) >= 12) {
        const isLean = trimVal > 0;
        out.push({
          title: isLean
            ? `تصحيح وقود مرتفع باتجاه الفقر (+${trimVal.toFixed(1)}%)`
            : `تصحيح وقود مرتفع باتجاه الغنى (${trimVal.toFixed(1)}%)`,
          confidence: "قراءة حية",
          why: `مجموع تصحيح الوقود الحالي ${trimVal > 0 ? "+" : ""}${trimVal.toFixed(1)}% (الطبيعي ضمن ±10%). ${
            isLean
              ? "يدل غالباً على سحب هواء إضافي (تهريب فاكيوم بعد حساس MAF)، أو اتساخ حساس MAF، أو ضعف ضغط الوقود."
              : "يدل على وقود زائد أو اتساخ حساس الهواء أو صمام البخار."
          }`,
          drive: "يمكن القيادة بهدوء، لكن يُفحص لتحسين الصرف ومنع تطور كود P0171/P0172.",
          action: "افحص خراطيم الهواء والفاكيوم بعد حساس MAF ونظّف حساس MAF.",
          level: 2
        });
      }
    }

    // 7. التأكد من عدم تخفيف أي كود مغطى عن مستوى شرحه الأصلي (مثل P1A0F = مستوى 4)
    let ruleMax = 0;
    for (const f of out) if (f.level > ruleMax) ruleMax = f.level;
    for (const c of Array.from(covered)) {
      const ex = DtcDb.EXPLAIN_BY_CODE[c];
      if (ex && ex.driveLevel > ruleMax) covered.delete(c);
    }

    // 8. بقية الأكواد المخزنة (كل كود يظهر ولا يسقط أي كود!)
    const groupedByExplain = new Map();
    const ungroupedCodes = [];

    for (const c of Array.from(distinct).sort()) {
      if (covered.has(c)) continue;
      const ex = DtcDb.EXPLAIN_BY_CODE[c];
      if (ex) {
        if (!groupedByExplain.has(ex.title)) {
          groupedByExplain.set(ex.title, { ex, codes: [] });
        }
        groupedByExplain.get(ex.title).codes.push(c);
      } else {
        ungroupedCodes.push(c);
      }
    }

    for (const { ex, codes } of groupedByExplain.values()) {
      let lvl = ex.driveLevel;
      let drive = ex.driveText;
      if (
        codes.some((c) => c === "P1A10" || c === "P1A14") &&
        (presentSet.has("P1A10") || presentSet.has("P1A14"))
      ) {
        lvl = 4;
        drive = "لا تقُد السيارة: منظومة الهايبرد معطّلة في هذه اللحظة. انقلها بسطحة.";
      }
      const allPast = codes.every((c) => pastSet.has(c));
      const allPresent = codes.some((c) => presentSet.has(c));
      const statusPrefix = allPresent
        ? "العطل حاضر في هذه اللحظة. "
        : allPast
          ? "مخزن من قبل وغير حاضر في هذه اللحظة (قد يظهر ويختفي فلا يعني زوال الخطر). "
          : "مخزن، ولا يُعرف من رد الوحدة أحاضر هو الآن. ";

      out.push({
        title: `${codes.join("، ")}: ${ex.title}`,
        confidence: "كود مسجّل",
        why: `${statusPrefix}${ex.owner} ${ex.reaction}`,
        drive,
        action: `${ex.safety ? ex.safety + " " : ""}أخبر الميكانيكي: ${ex.tell}`,
        level: lvl
      });
    }

    for (const c of ungroupedCodes) {
      const info = DtcDb.lookupDtc(c);
      const lvl = info.level === DtcDb.LEVEL.URGENT || c.startsWith("C") ? 3 : 2;
      out.push({
        title: `${c}: ${info.text}`,
        confidence: "كود مسجّل",
        why: `النظام: ${info.system}.`,
        drive: DtcDb.driveHint(lvl),
        action: info.hint,
        level: lvl
      });
    }

    // 9. ملاحظات السائق
    if (flags.brakeSeen && !["C1478", "C1479", "C1480", "C1481", "C1095"].some((c) => distinct.has(c))) {
      out.push({
        title: "أبلغت عن إضاءة لمبة BRAKE أو تغير ملمس دواسة الفرامل",
        confidence: "ملاحظة السائق",
        why: "فرامل هذه السيارة إلكترونية التحكم ولا يمكن للتطبيق اختبار سلامتها الميكانيكية.",
        drive: "لا تقُد السيارة. انقلها على ونش سطحة.",
        action: "افحص زيت الفرامل والخراطيم المرنة ووحدة ABS (نشرة فورد SSM 45870).",
        level: 4
      });
    }
    if (flags.stopSeen) {
      out.push({
        title: "أبلغت عن ظهور تحذير Stop safely now أو المثلث الأحمر أو فقدان العزم",
        confidence: "ملاحظة السائق",
        why: "هذا التحذير يعني إيقافاً طارئاً لمنظومة الهايبرد وقد يتكرر فجأة أثناء السير.",
        drive: "لا تعتمد على السيارة في الطرق؛ اعرضها على مختص هايبرد.",
        action: "افحص جميع الأكواد ومضخة تبريد الإلكترونيات (استدعاء 14S19) قبل مسح أي كود.",
        level: 3
      });
    }

    // 10. التحذيرات الخطيرة المحفوظة سابقاً للسيارة (تبقى حتى يُضغط «تم إصلاحها»)
    for (const sw of savedWarnings || []) {
      if (sw.code && distinct.has(sw.code)) continue;
      out.push({
        title: `تحذير محفوظ من فحص سابق (${sw.date}): ${sw.title}`,
        confidence: "محفوظ سابقاً",
        why: "يبقى هذا التحذير ظاهراً لحمايتك حتى تؤكد إصلاح السيارة فعلياً في الكراج (مسح الكود وحده لا يزيل التحذير).",
        drive: sw.drive || DtcDb.driveHint(sw.level || 4),
        action: sw.action || "لا تزل هذا التحذير إلا بعد إصلاح العطل عند مختص هايبرد.",
        level: Math.max(2, Math.min(4, sw.level || 4))
      });
    }

    // 11. فحص الفجوات والبيانات غير المقروءة
    let clearedRecently = false;
    let lightWithoutCode = false;
    // قائمة لم تُقرأ أو خلت من أي مراقب لا تُعدّ مكتملة
    const pendingMonitors =
      readiness && readiness.monitors.length > 0
        ? readiness.monitors.filter((m) => !m.done).map((m) => m.name)
        : null;
    if (readiness) {
      const notDone = readiness.monitors.filter((m) => !m.done).length;
      clearedRecently = notDone >= 4 && readiness.count === 0 && distinct.size === 0;
      lightWithoutCode = (readiness.mil || readiness.count > 0) && distinct.size === 0;
    }

    if (lightWithoutCode) {
      out.push({
        title: "لمبة المحرك مضاءة حسب الكمبيوتر لكن لم يظهر الكود في القوائم المقروءة",
        confidence: "نقص قراءة",
        why: `يبلّغ كمبيوتر المحرك عن ${readiness.count} كود، لكن القوائم لم تُرجعه.`,
        drive: "راجع مختصاً بجهاز FORScan لقراءة كافة الشبكات.",
        action: "أعد القراءة والسيارة في وضع READY.",
        level: 2
      });
    }

    if (haveLive && !haveBattery) {
      out.push({
        title: "تعذرت قراءة بيانات بطارية الهايبرد (745) — حالتها غير معروفة",
        confidence: "نقص قراءة",
        why: "لم تكتمل قراءات الشحن والفولتية والحرارة من وحدة البطارية؛ هذا لا يعني أنها سليمة.",
        drive: "",
        action: "تأكد أن السيارة في وضع READY وأعد الفحص.",
        level: 1
      });
    }

    if (unread && unread.length > 0) {
      const missedKey = unread.some((u) => u.startsWith("7E0") && !u.includes("الخاصة"));
      out.push({
        title: `بعض القوائم أو الوحدات لم تُقرأ (${unread.join("، ")}) — أعطالها غير معروفة وليست صفراً`,
        confidence: "نقص قراءة",
        why: "البيانات التي لم تُقرأ لا تُعتبر خالية من الأعطال أبداً.",
        drive: "",
        action: "تأكد أن السويتش في وضع ON أو READY والسيارة في P وأعد المحاولة.",
        level: missedKey ? 2 : 1
      });
    }

    // ترتيب النتائج: الأشد خطورة أولاً، ونقص القراءة أخيراً ضمن نفس المستوى
    out.sort((a, b) => {
      if (b.level !== a.level) return b.level - a.level;
      const aGap = a.confidence === "نقص قراءة" ? 1 : 0;
      const bGap = b.confidence === "نقص قراءة" ? 1 : 0;
      return aGap - bGap;
    });

    // قاعدة السلامة الصارمة: إن كان الحكم الأعلى «لا تقُد السيارة» (4)، لا نعرض نصائح قيادة أخف في البنود التالية
    const worstLevel = out.length > 0 ? out[0].level : 0;
    if (worstLevel === 4) {
      for (const item of out) {
        if (item.level < 4) item.drive = "";
      }
    }

    const incomplete =
      Boolean(unread && unread.length > 0) ||
      out.some((f) => f.confidence === "نقص قراءة");

    return {
      findings: out,
      worstLevel,
      incomplete,
      clearedRecently,
      brakesUnread: Boolean(unread && unread.some((u) => u.startsWith("760"))),
      pendingMonitors,
      distinctCodes: Array.from(distinct)
    };
  }

  /**
   * حكم البطاقة الرئيسية. لا تخضرّ البطاقة ما دام للسيارة تحذير محفوظ لم يؤكَّد إصلاحه،
   * أو كانت مراقبات الجاهزية ناقصة أو غير مقروءة.
   */
  function buildHomeVerdict(known, analysis, savedWarnings) {
    const verdict = computeHomeVerdict(known, analysis, savedWarnings);
    if (known && analysis.brakesUnread && analysis.worstLevel < 4) {
      verdict.body += " لم تُفحص الفرامل: كمبيوترها لم يردّ.";
    }
    if (verdict.tone !== "ok") return verdict;
    if (savedWarnings && savedWarnings.length > 0) return computeHomeVerdict(false, null, savedWarnings);
    const pendingMonitors = analysis.pendingMonitors;
    if (pendingMonitors && pendingMonitors.length === 0) return verdict;
    return {
      tone: "warn",
      tag: "الفحوص الذاتية غير مكتملة",
      head: "لا توجد أعطال مخزنة، لكن السيارة لم تُتمّ فحص نفسها بعد",
      body: pendingMonitors
        ? `لم يكتمل: ${pendingMonitors.join("، ")}. قد يعود عطل قديم للظهور بعد اكتمال دورات القيادة، فلا تعدّ السيارة سليمة قبلها.`
        : "حالة مراقبات الجاهزية غير مقروءة، فلا تُعدّ السيارة سليمة قبل قراءتها."
    };
  }

  function computeHomeVerdict(known, analysis, savedWarnings) {
    // حتى قبل الاتصال، إن كان للسيارة تحذير خطير محفوظ نُظهره فوراً في البطاقة الرئيسية!
    if (!known) {
      if (savedWarnings && savedWarnings.length > 0) {
        const top = [...savedWarnings].sort((a, b) => (b.level || 4) - (a.level || 4))[0];
        const lvl = top.level || 4;
        return {
          tone: lvl >= 3 ? "danger" : "warn",
          tag: DtcDb.driveLabel(lvl),
          head: top.title,
          body: `تحذير محفوظ من فحص سابق (${top.date}). يبقى ظاهراً حتى يتم إصلاح العطل في الكراج وتأكيد «تم إصلاحها».`
        };
      }
      return {
        tone: "neutral",
        tag: "لم تُفحص بعد",
        head: "ما حالة السيارة الآن؟",
        body: "والسيارة واقفة تماماً في وضع P مع فرامل اليد، اتصل بقطعة KONNWEI ثم اضغط «افحص السيارة الآن» لقراءة الكمبيوترات الأربع وبطارية الهايبرد وإصدار الخلاصة."
      };
    }

    const { findings, worstLevel, incomplete, clearedRecently } = analysis;

    if (worstLevel <= 0 || findings.length === 0) {
      if (clearedRecently) {
        return {
          tone: "warn",
          tag: "مُسحت الذاكرة مؤخراً",
          head: "لا توجد أعطال مخزنة حالياً، لكن الفحوص الذاتية لم تكتمل بعد",
          body: "ذاكرة الأعطال فُرّغت مؤخراً (بسبب فصل بطارية 12V أو مسح سابق)؛ قد يعود عطل قديم للظهور بعد اكتمال دورات الفحص."
        };
      }
      if (incomplete) {
        return {
          tone: "warn",
          tag: "قراءة ناقصة — ليست شهادة سلامة",
          head: "لم يظهر عطل في الوحدات المقروءة، لكن بعض القوائم لم تُقرأ",
          body: "لا تعتبر هذه النتيجة خلوّاً كاملاً من الأعطال لأن جزءاً من الوحدات لم يُجب."
        };
      }
      return {
        tone: "ok",
        tag: "لم يُعثر على أعطال مخزنة",
        head: "لا توجد أكواد أعطال في الوحدات الأربع المقروءة",
        body: "القراءات الحية الأساسية ضمن النطاق المقبول حالياً. تذكّر أن الفحص الإلكتروني لا يغني عن الفحص الميكانيكي إن لاحظت أي عرض غير طبيعي."
      };
    }

    const top = findings[0];
    if (worstLevel <= 1 && incomplete) {
      return {
        tone: "warn",
        tag: "قراءة ناقصة — ليست شهادة سلامة",
        head: top.title,
        body: `${DtcDb.driveHint(1, true)} ${top.action}`.trim()
      };
    }

    const tone = worstLevel >= 3 ? "danger" : worstLevel === 2 ? "warn" : "ok";
    return {
      tone,
      tag: DtcDb.driveLabel(worstLevel, incomplete),
      head: top.title,
      body: `${top.drive ? top.drive + " " : ""}${top.action}${
        incomplete ? " (تنبيه: بعض القوائم لم تُقرأ فالقراءة قد لا تكون شاملة)." : ""
      }`.trim()
    };
  }

  // ---- 10. صياغة تقرير الميكانيكي النصي وتقرير القراءة الكاملة ----

  function buildMechanicReportText(scanResult) {
    if (!scanResult) return "لا توجد بيانات فحص حالية.";
    const lines = [];
    lines.push(`=== تقرير فحص فورد إسكيب الهجينة (2007) للميكانيكي [إصدار v${scanResult.version || APP_VERSION}] ===`);
    lines.push(`التاريخ: ${scanResult.timestamp}`);
    lines.push(`تعريف المركبة: ${scanResult.car.summary} (${scanResult.car.maskedVin || "الشاصي محجوب"})`);
    lines.push(
      scanResult.clearNote
        ? `ملاحظة: ${scanResult.clearNote}`
        : "ملاحظة: هذا الفحص قراءة فقط ولم يمسح أي كود."
    );

    if (scanResult.unread && scanResult.unread.length > 0) {
      lines.push(`غير مقروء (الأعطال مجهولة): ${scanResult.unread.join("، ")}`);
    }

    if (scanResult.live && scanResult.live.km_since_clear !== null) {
      const miSince = Math.round(scanResult.live.km_since_clear / 1.609344);
      const kmSince = Math.round(scanResult.live.km_since_clear);
      const milStr =
        scanResult.live.km_with_mil !== null
          ? `${Math.round(scanResult.live.km_with_mil / 1.609344)} ميل (${Math.round(scanResult.live.km_with_mil)} كم)`
          : "غير مقروء";
      lines.push(
        `المسافة منذ آخر مسح/فصل بطارية: ${miSince} ميل (${kmSince} كم — ${
          scanResult.live.warmups_since_clear ?? "?"
        } دورة تسخين) | المسافة بلمبة المحرك: ${milStr}`
      );
    }

    lines.push("");
    lines.push("--- 1. الخلاصة التشخيصية المرتبة بالأخطر ---");
    if (scanResult.analysis.findings.length === 0) {
      lines.push("  لم تُسجّل أعطال في الوحدات المستجيبة.");
    } else {
      lines.push(`  الحكم الأعلى: ${DtcDb.driveLabel(scanResult.analysis.worstLevel, scanResult.analysis.incomplete)}`);
      scanResult.analysis.findings.forEach((f, idx) => {
        lines.push(`  ${idx + 1}. ${f.title} [${f.confidence}]`);
        lines.push(`     السبب: ${f.why}`);
        if (f.drive) lines.push(`     القيادة: ${f.drive}`);
        if (f.action) lines.push(`     الإجراء المطلوب: ${f.action}`);
      });
    }

    lines.push("");
    lines.push("--- 2. أكواد الأعطال المقروءة حسب الوحدة ---");
    for (const u of scanResult.codesResult.units) {
      if (!u.answeredAny) {
        lines.push(`  [${u.addr}] ${u.ecuName}: غير مقروء (لم ترد على طلب الأعطال)`);
        continue;
      }
      if (u.entries.length === 0) {
        lines.push(
          `  [${u.addr}] ${u.ecuName}: لا توجد أكواد${
            !u.ownRead && /^7E0|7E1|745$/.test(u.addr) ? " (قائمة فورد الخاصة غير مقروءة)" : ""
          }`
        );
        continue;
      }
      lines.push(`  [${u.addr}] ${u.ecuName}:`);
      for (const e of u.entries) {
        const stTxt = statusByteArabic(e.status);
        const sub = e.subByte ? `-${e.subByte}` : "";
        const listAr = e.labels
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
        lines.push(`    * ${e.code}${sub}: ${e.info.text} [${listAr}${stTxt ? " — " + stTxt : ""}]`);
        if (e.info.explain) {
          lines.push(`      - ما يُطلب من الميكانيكي: ${e.info.explain.tell}`);
          if (e.info.explain.tsb) lines.push(`      - نشرة/استدعاء فورد: ${e.info.explain.tsb}`);
          for (const c of e.info.explain.causes) {
            lines.push(`      - سبب محتمل (${c.likelihood}): ${c.name} — التأكد: ${c.confirm}`);
          }
        } else if (e.info.hint) {
          lines.push(`      - افحص: ${e.info.hint}`);
        }
      }
    }

    lines.push("");
    lines.push("--- 3. قراءات بطارية الهايبرد والمحرك لحظة الفحص ---");
    const lv = scanResult.live || {};
    const fmt = (val, d, u) => (val === null || val === undefined ? "غير مقروء" : `${val.toFixed(d)} ${u}`);
    lines.push(`  شحن بطارية الهايبرد (SoC): ${fmt(lv.soc, 1, "%")}`);
    lines.push(`  فولتية بطارية الهايبرد (745 / 7E1): ${fmt(lv.pack_v, 1, "V")} / ${fmt(lv.pack_v_tcm, 1, "V")}`);
    lines.push(`  فرق جهد المجموعات: ${fmt(lv.mod_delta, 2, "V")}`);
    lines.push(
      `  حرارة خلايا البطارية (أعلى / متوسط / أدنى): ${
        lv.mod_tmax !== null ? `${lv.mod_tmax} / ${Math.round(lv.mod_tavg)} / ${lv.mod_tmin} C` : "غير مقروء"
      }`
    );
    lines.push(`  حد تيار الشحن / التفريغ: ${fmt(lv.chg_lim, 1, "A")} / ${fmt(lv.dis_lim, 1, "A")}`);
    lines.push(`  حرارة تبريد إلكترونيات الهايبرد (MECS): ${fmt(lv.mect, 0, "C")}`);
    lines.push(`  حرارة ملف المحرك / المولّد: ${fmt(lv.mot_t, 0, "C")} / ${fmt(lv.gen_t, 0, "C")}`);
    lines.push(`  حرارة زيت القير الهجين (eCVT): ${fmt(lv.tft, 1, "C")}`);
    lines.push(`  حرارة سائل تبريد المحرك: ${fmt(lv.engine_c, 0, "C")} | الدوران: ${fmt(lv.rpm, 0, "rpm")}`);
    lines.push(`  تصحيح الوقود القصير / الطويل / المجموع: ${fmt(lv.stft, 1, "%")} / ${fmt(lv.ltft, 1, "%")} / ${fmt(lv.total_trim, 1, "%")}`);
    lines.push(`  فولتية 12V: ${fmt(lv.aux_v, 2, "V")}${lv.aux_from_adapter ? " (من القطعة)" : ""}`);

    return lines.join("\n");
  }

  // قراءة كاملة (Full Read) تشمل كل الأعطال، اللقطة المجمدة Freeze Frame، Mode 01 المدعومة، الجاهزية وMode 06، والبطارية + كل الردود الخام
  async function performFullScan(elm, options = {}) {
    const { includeMode06 = true, includeFreezeFrame = true, driverFlags = {}, savedWarnings = [], onStep = () => {} } = options;
    const rawLog = [];
    elm.rawRecorder = (ecu, req, hex) => {
      // حجب البيانات الخام لأمر 0902 (رقم الشاصي) دائماً
      if (req === "0902") {
        rawLog.push(`${ecu},0902,[VIN_REDACTED_FOR_PRIVACY]`);
      } else {
        rawLog.push(`${ecu},${req},${hex}`);
      }
    };

    try {
      onStep("التحقق من هوية السيارة...");
      const car = await readCarIdentity(elm);

      onStep("قراءة أكواد الأعطال القياسية وقوائم فورد الخاصة (7E0, 7E1, 745, 760)...");
      const codesResult = await readAllFaultCodes(elm);

      onStep("قراءة بيانات بطارية الهايبرد والتبريد وتصحيح الوقود...");
      const live = await readHybridAndEngine(elm);

      onStep("قراءة مراقبات الجاهزية ولمبة المحرك...");
      const readiness = await readReadiness(elm);

      let mode06 = [];
      if (includeMode06 && elm.can11) {
        onStep("قراءة نتائج اختبارات القطع الذاتية (Mode 06)...");
        mode06 = await readMode06(elm);
      }

      let freezeFrame = null;
      if (includeFreezeFrame && elm.can11) {
        onStep("فحص اللقطة المجمدة (Freeze Frame) عند تسجيل العطل...");
        await elm.setEcu("7E0");
        const ff = await elm.query("020200", 3500);
        if (startsWithBytes(ff, 0x42, 0x02, 0x00) && ff.length >= 5 && (ff[3] !== 0 || ff[4] !== 0)) {
          const ffCode = decodeDtcWord(ff[3], ff[4]);
          const ffCoolantTail = extractTail(await elm.query("020500", 3000), [0x42, 0x05, 0x00]);
          const ffRpmTail = extractTail(await elm.query("020C00", 3000), [0x42, 0x0c, 0x00]);
          const ffSpdTail = extractTail(await elm.query("020D00", 3000), [0x42, 0x0d, 0x00]);
          freezeFrame = {
            code: ffCode,
            coolantC: ffCoolantTail && ffCoolantTail.length >= 1 ? ffCoolantTail[0] - 40 : null,
            rpm: ffRpmTail && ffRpmTail.length >= 2 ? Math.round(u16(ffRpmTail, 0) / 4) : null,
            speedKmh: ffSpdTail && ffSpdTail.length >= 1 ? ffSpdTail[0] : null
          };
        }
      }

      const analysis = analyzeFindings(
        codesResult.entries,
        live,
        codesResult.unread,
        driverFlags,
        savedWarnings,
        readiness
      );

      const verdict = buildHomeVerdict(true, analysis, savedWarnings);

      const result = {
        version: APP_VERSION,
        timestamp: new Date().toISOString(),
        adapter: `${elm.adapterName || "ELM327"} | ${elm.link.describe()}`,
        protocol: elm.protocolName || "ISO 15765-4 CAN",
        portVoltage: elm.portVoltage || "غير مقروء",
        car,
        codesResult,
        unread: codesResult.unread,
        live,
        readiness,
        mode06,
        freezeFrame,
        analysis,
        verdict,
        rawCsv: "ecu,request,reply_hex\n" + rawLog.join("\n")
      };

      result.mechanicReport = buildMechanicReportText(result);
      return result;
    } finally {
      elm.rawRecorder = null;
    }
  }

  const api = {
    APP_VERSION,
    KNOWN_ECUS,
    HV_DANGER_CODES,
    explainDtc: (code) => DtcDb.lookupDtc(code).explain,
    checkCommand,
    parseClearReply,
    WebBleLink,
    SimEscape2007Link,
    Elm327Session,
    decodeDtcWord,
    decodeModuleTemps,
    packVolts,
    presentNowStatus,
    statusByteArabic,
    codeStateArabic,
    readCarIdentity,
    readUnitCodes,
    readAllFaultCodes,
    readHybridAndEngine,
    readReadiness,
    readMode06,
    batteryUnreadable,
    buildBatteryNotes,
    analyzeFindings,
    buildHomeVerdict,
    buildMechanicReportText,
    performFullScan
  };

  root.FordDiagEngine = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
