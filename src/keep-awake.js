"use strict";

/**
 * إبقاء الشاشة مضاءة أثناء الفحص والرحلة — كراجي فورد إسكيب الهجينة (2005-2008)
 *
 * النظام يُسقط طلب Wake Lock كلما خفيت الصفحة، فيلزم تجديده عند العودة. وبعض نسخ WebKit
 * لا تقبل التجديد إلا مع لمسة، فيُعاد الطلب عند أول لمسة أيضاً.
 * وأمر Bluefy (setScreenDimEnabled) لا توثّق قيمته: الأشيع أن true تمنع النوم، ومشاريع تستعمل false.
 * لذلك يبدأ التطبيق بـ true، ويقلبها فحص الشاشة إن فشلت، وتُحفظ النتيجة على الهاتف.
 */
(function (root) {
  const METHOD_KEY = "karaji_awake_bluefy_value_v1";

  function createKeepAwake({ nav, doc, storage, onChange = () => {}, nowFn = () => Date.now() }) {
    let wanted = false;
    let sentinel = null;
    let requesting = false;
    let bluefyCalled = false;

    const hasBluefy = () => Boolean(nav.bluetooth && typeof nav.bluetooth.setScreenDimEnabled === "function");

    function bluefyValue() {
      try {
        return storage.getItem(METHOD_KEY) !== "false";
      } catch (_) {
        return true;
      }
    }

    // لا يُنتظر ردها: وعد لا يكتمل كان سيوقف بدء الرحلة
    function callBluefy(value) {
      if (!hasBluefy()) return false;
      try {
        Promise.resolve(nav.bluetooth.setScreenDimEnabled(value)).catch(() => {
          bluefyCalled = false;
          onChange();
        });
        return true;
      } catch (_) {
        return false;
      }
    }

    async function refresh() {
      if (!wanted || doc.visibilityState === "hidden") return;
      bluefyCalled = callBluefy(bluefyValue());
      if (!sentinel && !requesting && nav.wakeLock) {
        requesting = true;
        try {
          const s = await nav.wakeLock.request("screen");
          if (!wanted) await s.release();
          else if (!s.released) {
            sentinel = s;
            s.addEventListener("release", () => {
              if (sentinel !== s) return;
              sentinel = null;
              onChange();
            });
          }
        } catch (_) {
          // الرفض يظهر في status()
        } finally {
          requesting = false;
        }
      }
      onChange();
    }

    function on() {
      wanted = true;
      return refresh();
    }

    async function off() {
      if (!wanted) return;
      wanted = false;
      const s = sentinel;
      sentinel = null;
      if (bluefyCalled) callBluefy(!bluefyValue());
      bluefyCalled = false;
      onChange();
      try {
        if (s) await s.release();
      } catch (_) {}
    }

    // held: قبله النظام. tried: أُرسل أمر Bluefy ولا يُعلم أثره. refused: لا شيء يمنع انطفاء الشاشة
    function status() {
      if (!wanted) return "off";
      if (sentinel) return "held";
      if (requesting) return "pending";
      return bluefyCalled ? "tried" : "refused";
    }

    /**
     * فحص عملي: يترك المستخدم الهاتف بلا لمس، فإن خفيت الصفحة أو توقف المؤقت فقد انطفأت الشاشة.
     * عند الفشل تُقلب قيمة Bluefy للمحاولة التالية.
     */
    function runTest({ seconds = 75, onTick = () => {} } = {}) {
      const wasWanted = wanted;
      return new Promise((resolve) => {
        const start = nowFn();
        let last = start;
        const finish = (stayedOn) => {
          clearInterval(timer);
          doc.removeEventListener("visibilitychange", onHide);
          const switched = !stayedOn && hasBluefy();
          if (switched) {
            try {
              storage.setItem(METHOD_KEY, String(!bluefyValue()));
            } catch (_) {}
          }
          if (!wasWanted) off();
          resolve({ stayedOn, switched });
        };
        const onHide = () => {
          if (doc.visibilityState === "hidden") finish(false);
        };
        const timer = setInterval(() => {
          const now = nowFn();
          if (now - last > 5000) return finish(false);
          last = now;
          const left = seconds - Math.floor((now - start) / 1000);
          if (left <= 0) return finish(true);
          onTick(left);
        }, 1000);
        doc.addEventListener("visibilitychange", onHide);
        on();
      });
    }

    doc.addEventListener("visibilitychange", () => {
      if (doc.visibilityState !== "hidden") refresh();
    });
    doc.addEventListener("click", () => {
      if (wanted && !sentinel) refresh();
    });

    return Object.freeze({ on, off, status, runTest });
  }

  const api = { METHOD_KEY, createKeepAwake };
  root.FordKeepAwake = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
