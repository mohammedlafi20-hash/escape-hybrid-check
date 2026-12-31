package com.fordtool.escape.core;

import java.util.Locale;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Standard OBD2 data points, fault code decoding, VIN, readiness and self-test readers. */
public final class Obd {
    private Obd() {
    }

    public interface Formula {
        double f(int[] d);
    }

    public static final class Pid {
        public final int id;
        public final String name, unit;
        final Formula formula;

        Pid(int id, String name, String unit, Formula formula) {
            this.id = id;
            this.name = name;
            this.unit = unit;
            this.formula = formula;
        }
    }

    /** Counted by the engine computer whichever tool did the clear; they hardly change in a trip, so trips skip them. */
    static final int WARMUPS = 0x30, KM_SINCE_CLEAR = 0x31;

    public static final Map<Integer, Pid> PIDS = new LinkedHashMap<>();

    private static void p(int id, String name, String unit, Formula f) {
        PIDS.put(id, new Pid(id, name, unit, f));
    }

    static {
        p(0x04, "Engine load", "%", d -> d[0] * 100.0 / 255);
        p(0x05, "Coolant temp", "C", d -> d[0] - 40);
        p(0x06, "Short fuel trim B1", "%", d -> d[0] * 100.0 / 128 - 100);
        p(0x07, "Long fuel trim B1", "%", d -> d[0] * 100.0 / 128 - 100);
        p(0x0B, "Intake MAP", "kPa", d -> d[0]);
        p(0x0C, "Engine RPM", "rpm", d -> (d[0] * 256 + d[1]) / 4.0);
        p(0x0D, "Vehicle speed", "km/h", d -> d[0]);
        p(0x0E, "Timing advance", "deg", d -> d[0] / 2.0 - 64);
        p(0x0F, "Intake air temp", "C", d -> d[0] - 40);
        p(0x10, "MAF", "g/s", d -> (d[0] * 256 + d[1]) / 100.0);
        p(0x11, "Throttle", "%", d -> d[0] * 100.0 / 255);
        p(0x14, "O2 B1S1 voltage", "V", d -> d[0] / 200.0);
        p(0x15, "O2 B1S2 voltage", "V", d -> d[0] / 200.0);
        p(0x1F, "Run time since start", "s", d -> d[0] * 256 + d[1]);
        p(0x21, "Distance with MIL on", "km", d -> d[0] * 256 + d[1]);
        p(0x24, "A/F sensor lambda", "", d -> (d[0] * 256 + d[1]) * 2.0 / 65536);
        p(0x2E, "Purge valve command", "%", d -> d[0] * 100.0 / 255);
        p(0x2F, "Fuel level", "%", d -> d[0] * 100.0 / 255);
        p(WARMUPS, "Warm-ups since codes cleared", "", d -> d[0]);
        p(KM_SINCE_CLEAR, "Distance since codes cleared", "km", d -> d[0] * 256 + d[1]);
        p(0x32, "EVAP vapour pressure", "Pa", d -> (short) (d[0] * 256 + d[1]) / 4.0);
        p(0x33, "Barometric pressure", "kPa", d -> d[0]);
        p(0x3C, "Catalyst temp B1S1", "C", d -> (d[0] * 256 + d[1]) / 10.0 - 40);
        p(0x3E, "Catalyst temp B1S2", "C", d -> (d[0] * 256 + d[1]) / 10.0 - 40);
        p(0x42, "Control module voltage", "V", d -> (d[0] * 256 + d[1]) / 1000.0);
        p(0x43, "Absolute load", "%", d -> (d[0] * 256 + d[1]) * 100.0 / 255);
        p(0x45, "Relative throttle", "%", d -> d[0] * 100.0 / 255);
        p(0x46, "Ambient temp", "C", d -> d[0] - 40);
        p(0x49, "Accelerator pedal D", "%", d -> d[0] * 100.0 / 255);
        p(0x4A, "Accelerator pedal E", "%", d -> d[0] * 100.0 / 255);
        p(0x4C, "Commanded throttle", "%", d -> d[0] * 100.0 / 255);
        p(0x5C, "Oil temp", "C", d -> d[0] - 40);
    }

    static int[] tail(byte[] r, int from) {
        int[] d = new int[Math.max(0, r.length - from)];
        for (int i = 0; i < d.length; i++) d[i] = r[from + i] & 0xFF;
        return d;
    }

    /** Supported mode 01 data points of one control unit. */
    public static List<Integer> supported01(Elm327 elm, String ecu) throws IOException {
        elm.setEcu(ecu);
        List<Integer> out = new ArrayList<>();
        for (int base = 0; base < 0x100; base += 0x20) {
            byte[] r = elm.query(String.format(Locale.ROOT, "01%02X", base));
            if (!Elm327.startsWith(r, 0x41, base) || r.length < 6) break;
            long mask = ((long) (r[2] & 0xFF) << 24) | ((r[3] & 0xFF) << 16) | ((r[4] & 0xFF) << 8) | (r[5] & 0xFF);
            for (int n = 0; n < 32; n++)
                if ((mask & (1L << (31 - n))) != 0 && (base + n + 1) % 0x20 != 0) out.add(base + n + 1);
            if ((mask & 1) == 0) break;
        }
        return out;
    }

    /** Reads one data point (mode 01, or mode 02 freeze frame when frame >= 0). */
    public static Double readPid(Elm327 elm, int pid, int mode, int frame) throws IOException {
        String req = String.format(Locale.ROOT, "%02X%02X", mode, pid) + (frame >= 0 ? String.format(Locale.ROOT, "%02X", frame) : "");
        byte[] r = elm.query(req);
        int[] head = frame >= 0 ? new int[]{mode + 0x40, pid, frame} : new int[]{mode + 0x40, pid};
        int i = Elm327.find(r, head);
        Pid p = PIDS.get(pid);
        if (i < 0 || p == null) return null;
        try {
            return p.formula.f(tail(r, i + head.length));
        } catch (ArrayIndexOutOfBoundsException e) {
            return null;
        }
    }

    public static Double readPid(Elm327 elm, int pid) throws IOException {
        return readPid(elm, pid, 1, -1);
    }

    // ---- fault codes ----

    public static String decodeDtc(int a, int b) {
        return "" + "PCBU".charAt(a >> 6) + ((a >> 4) & 3) + String.format(Locale.ROOT, "%X%X%X", a & 0xF, b >> 4, b & 0xF);
    }

    public static List<String> decodeDtcs(int[] p) {
        List<String> out = new ArrayList<>();
        for (int i = 0; i + 1 < p.length; i += 2)
            if (p[i] != 0 || p[i + 1] != 0) out.add(decodeDtc(p[i], p[i + 1]));
        return out;
    }

    public static List<String> parseKwpCodes(int[] body) {
        List<String> out = new ArrayList<>();
        if (body.length == 0 || body[0] == 0) return out;
        int n = body[0];
        int len = body.length - 1;
        int size = len >= 3 * n ? 3 : 2;
        if (len < 2 * n) return out;          // cut short: the count says more codes than the reply holds
        for (int i = 0; i < n * size && i + 1 < len; i += size)
            out.add(decodeDtc(body[1 + i], body[2 + i]));
        return out;
    }

    /** label ("stored", "pending", "permanent") -> codes. Empty map: no code request answered. */
    /**
     * One code list (03 stored, 07 pending, 0A permanent), or null if it did not answer properly.
     * On CAN the first byte is the number of codes; anything after them is padding, never a code.
     */
    static List<String> codeList(Elm327 elm, String mode) throws IOException {
        byte[] r = elm.query(mode);
        elm.lastRefused = r.length > 0 && (r[0] & 0xFF) == 0x7F;
        if (!Elm327.positive(r, mode)) return null;
        int[] body = tail(r, 1);
        if (elm.can11) {
            if (body.length == 0) return null;
            int n = body[0], have = (body.length - 1) / 2;
            if (n > have) return null;              // fewer codes than the count says: the reply is cut short
            return decodeDtcs(java.util.Arrays.copyOfRange(body, 1, 1 + 2 * n));
        }
        if (body.length % 2 == 1) body = tail(r, 2);   // older protocols: 3 codes per reply, no count
        return decodeDtcs(body);
    }

    /**
     * The unit's OWN fault list, asked the way Ford scan tools of these years do (1800FF00; reply 58, count, then code + status).
     * The standard lists (03 / 07) only have to show emission faults: on a Ford a hybrid shutdown code such as P1A0A can be stored
     * while they are empty, the same trap as P0AA6 on the Prius. Newer units refuse 18 and answer 19 02. Read-only.
     * Null when the unit gives neither list: its hybrid codes are then unknown.
     */
    static List<String> ownCodes(Elm327 elm, String addr, boolean spoke) throws IOException {
        byte[] r = elm.query("1800FF00");
        if (r.length == 0 && spoke) r = elm.query("1800FF00");
        if (r.length == 0) return null;
        List<String> out = null;
        if (Elm327.positive(r, "18")) {
            int n = r.length < 2 ? -1 : r[1] & 0xFF;
            if (n < 0 || r.length < 2 + 3 * n) return null;             // cut short: never guess
            out = new ArrayList<>();
            for (int i = 0; i < n; i++) own(elm, addr, out, r[2 + 3 * i] & 0xFF, r[3 + 3 * i] & 0xFF, r[4 + 3 * i] & 0xFF);
        } else {
            elm.ownListRefusal.put(addr, Elm327.hex(r, true));
            r = elm.query("19020D");                                   // failed now, pending or confirmed
            if (!Elm327.startsWith(r, 0x59, 0x02) || r.length < 3 || (r.length - 3) % 4 != 0) return null;       // cut short: never guess
            out = new ArrayList<>();
            for (int i = 3; i + 3 < r.length; i += 4)
                if ((r[i + 3] & 0x0D) != 0) own(elm, addr, out, r[i] & 0xFF, r[i + 1] & 0xFF, 0x100 | r[i + 3] & 0xFF);
        }
        elm.ownListRead.add(addr);
        return out;
    }

    private static void own(Elm327 elm, String addr, List<String> out, int a, int b, int status) {
        if (a == 0 && b == 0) return;
        String c = decodeDtc(a, b);
        if (!out.contains(c)) out.add(c);
        elm.codeStatus.put(addr + " " + c, status);
    }

    /** True when the status byte says the fault is present at this moment. */
    static boolean presentNow(int s) {
        return (s & 0x100) != 0 ? (s & 0x01) != 0 : (s & 0x40) != 0;
    }

    /** The status byte in words, read the way the diagnostic standards define it (not yet confirmed on a real Escape). */
    public static String statusText(int s) {
        boolean now, stored;
        if ((s & 0x100) != 0) {
            now = (s & 0x01) != 0;
            stored = (s & 0x08) != 0;
            if (!now && !stored) return "pending: seen, not confirmed yet";
        } else {
            now = (s & 0x40) != 0;
            stored = (s & 0x20) != 0;
        }
        return (now ? stored ? "present now" : "present now, not confirmed yet" : "stored earlier, not present at this moment")
                + ((s & 0x80) != 0 ? ", asks for a warning light" : "");
    }

    public static Map<String, List<String>> readCodes(Elm327 elm, String addr) throws IOException {
        elm.setEcu(addr);
        Map<String, List<String>> res = new LinkedHashMap<>();
        String[][] modes = {{"03", "stored"}, {"07", "pending"}, {"0A", "permanent"}};
        boolean refused03 = false;
        elm.pendingLost.remove(addr);
        for (String[] m : modes) {
            List<String> codes = codeList(elm, m[0]);
            if (m[0].equals("03")) refused03 = elm.lastRefused;
            if (m[0].equals("07") && codes == null && !elm.lastRefused && !res.isEmpty()) {      // one lost reply must not hide a pending code
                codes = codeList(elm, "07");
                if (codes == null && !elm.lastRefused) elm.pendingLost.add(addr);
            }
            if (codes != null) res.put(m[1], codes);
        }
        if (!res.containsKey("stored") && !res.isEmpty()) {
            // The stored list is the one that matters: one lost reply must never look like "no codes".
            List<String> again = codeList(elm, "03");
            if (again != null) {
                Map<String, List<String>> ordered = new LinkedHashMap<>();
                ordered.put("stored", again);
                ordered.putAll(res);
                res = ordered;
            }
        }
        if (elm.can11) {
            elm.ownListRead.remove(addr);
            elm.codeStatus.keySet().removeIf(k -> k.startsWith(addr + " "));
            elm.ownListRefusal.remove(addr);
            List<String> own = ownCodes(elm, addr, !res.isEmpty() || refused03);
            // the own list stands in for the standard one only when the unit REFUSES 03; a lost 03 stays unknown
            if (own != null) res.put(res.containsKey("stored") || !refused03 && addr.matches("7E[0-7]") ? "own" : "stored", own);
        }
        if (res.isEmpty() && elm.can11) {
            byte[] r = elm.query("13");
            if (Elm327.positive(r, "13")) res.put("stored", parseKwpCodes(tail(r, 1)));
            else {
                r = elm.query("1802FF00");
                if (Elm327.positive(r, "18")) res.put("stored", parseKwpCodes(tail(r, 1)));
            }
        }
        return res;
    }

    // ---- VIN ----

    private static final String YEAR_CODES = "ABCDEFGHJKLMNPRSTVWXY123456789";
    private static final int[] WEIGHTS = {8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2};
    private static final Map<String, String> WMI = new LinkedHashMap<>();

    static {
        for (String s : "1FA 1FB 1FC 1FD 1FM 1FT 1FU 1FV 2FA 2FM 2FT 3FA 3FE 3FM 3FT 5LM 6FP".split(" ")) WMI.put(s, "Ford");
        for (String s : "1ME 2ME 3ME 4M2 4M3 5L1".split(" ")) WMI.put(s, "Mercury");
    }

    public static boolean validVinText(String s) {
        return s != null && s.matches("[A-HJ-NPR-Z0-9]{17}");
    }

    private static int translit(char c) {
        if (Character.isDigit(c)) return c - '0';
        String a = "ABCDEFGH", b = "JKLMN", z = "STUVWXYZ";
        if (a.indexOf(c) >= 0) return a.indexOf(c) + 1;
        if (b.indexOf(c) >= 0) return b.indexOf(c) + 1;
        if (c == 'P') return 7;
        if (c == 'R') return 9;
        return z.indexOf(c) + 2;
    }

    public static boolean vinCheckDigitOk(String vin) {
        int sum = 0;
        for (int i = 0; i < 17; i++) sum += translit(vin.charAt(i)) * WEIGHTS[i];
        int r = sum % 11;
        return vin.charAt(8) == (r == 10 ? 'X' : (char) ('0' + r));
    }

    public static Integer vinModelYear(String vin) {
        int i = YEAR_CODES.indexOf(vin.charAt(9));
        if (i < 0) return null;
        int now = Calendar.getInstance().get(Calendar.YEAR);
        List<Integer> c = new ArrayList<>();
        for (int y : new int[]{1980 + i, 2010 + i}) if (y >= 1996 && y <= now + 1) c.add(y);
        if (c.size() == 1) return c.get(0);
        if (c.isEmpty()) return null;
        if ("12345".indexOf(vin.charAt(0)) >= 0)
            return Character.isLetter(vin.charAt(6)) ? 2010 + i : 1980 + i;
        return Math.max(c.get(0), c.get(1));
    }

    public static String vinMake(String vin) {
        return WMI.get(vin.substring(0, 3));
    }

    public static String readVin(Elm327 elm) throws IOException {
        elm.setEcu("7E0");
        byte[] r = elm.query("0902", 10000);
        int i = Elm327.find(r, 0x49, 0x02);
        if (i < 0) return null;
        StringBuilder sb = new StringBuilder();
        for (int j = i + 2; j < r.length; j++) {
            int b = r[j] & 0xFF;
            if (b >= 48 && b <= 90) sb.append((char) b);
        }
        String t = sb.length() > 17 ? sb.substring(sb.length() - 17) : sb.toString();
        return validVinText(t) ? t : null;
    }

    public static String ascii(int[] b) {
        StringBuilder sb = new StringBuilder();
        int alnum = 0;
        for (int x : b) {
            char c = (x >= 32 && x < 127) ? (char) x : '.';
            if (Character.isLetterOrDigit(c)) alnum++;
            sb.append(c);
        }
        String t = sb.toString().replaceAll("^[. ]+|[. ]+$", "");
        return alnum >= 3 ? t : null;
    }

    /** Calibration ID, calibration check number and control unit name (mode 09). */
    public static Map<String, String> readInfo09(Elm327 elm) throws IOException {
        elm.setEcu("7E0");
        Map<String, String> out = new LinkedHashMap<>();
        String[][] items = {{"0904", "Calibration ID"}, {"0906", "Calibration check number"},
                {"090A", "Control unit name"}};
        for (String[] it : items) {
            byte[] r = elm.query(it[0]);
            if (Elm327.positive(r, it[0]) && r.length > 3) {
                int[] body = tail(r, 3);
                String a = ascii(body);
                byte[] bb = java.util.Arrays.copyOfRange(r, 3, r.length);
                out.put(it[1], it[0].equals("0906") || a == null ? Elm327.hex(bb, false) : a);
            }
        }
        return out;
    }

    // ---- readiness monitors and self-test results ----

    public static final String[] MONITORS_SPARK = {"Catalyst", "Heated catalyst",
            "Evaporative system (fuel vapour)", "Secondary air", "A/C refrigerant", "Oxygen sensors",
            "Oxygen sensor heaters", "EGR / variable valve timing"};

    public static final class Readiness {
        public boolean mil;
        public int count;
        public final List<String> names = new ArrayList<>();
        public final List<Boolean> done = new ArrayList<>();
    }

    public static Readiness readReadiness(Elm327 elm) throws IOException {
        elm.setEcu("7E0");
        byte[] r = elm.query("0101");
        if (!Elm327.startsWith(r, 0x41, 0x01) || r.length < 6) return null;
        int a = r[2] & 0xFF, b = r[3] & 0xFF, c = r[4] & 0xFF, d = r[5] & 0xFF;
        Readiness rd = new Readiness();
        rd.mil = (a & 0x80) != 0;
        rd.count = a & 0x7F;
        String[] base = {"Misfire", "Fuel system", "Components"};
        for (int bit = 0; bit < 3; bit++)
            if ((b & (1 << bit)) != 0) {
                rd.names.add(base[bit]);
                rd.done.add((b & (1 << (bit + 4))) == 0);
            }
        if ((b & 0x08) == 0)
            for (int bit = 0; bit < 8; bit++)
                if ((c & (1 << bit)) != 0) {
                    rd.names.add(MONITORS_SPARK[bit]);
                    rd.done.add((d & (1 << bit)) == 0);
                }
        return rd;
    }

    public static String midName(int mid) {
        switch (mid) {
            case 0x01: return "Oxygen sensor bank 1 sensor 1";
            case 0x02: return "Oxygen sensor bank 1 sensor 2";
            case 0x21: return "Catalyst bank 1";
            case 0x31: return "EGR monitor";
            case 0x35: return "Valve timing bank 1";
            case 0x39: return "Fuel vapour, cap off / large leak";
            case 0x3A: return "Fuel vapour 0.090 in leak";
            case 0x3B: return "Fuel vapour 0.040 in leak";
            case 0x3C: return "Fuel vapour 0.020 in leak";
            case 0x3D: return "Fuel vapour purge flow";
            case 0x41: return "Oxygen sensor heater bank 1 sensor 1";
            case 0x42: return "Oxygen sensor heater bank 1 sensor 2";
            case 0x71: return "Secondary air";
            case 0x81: return "Fuel system bank 1";
            case 0xA1: return "Misfire, all cylinders";
            default:
                if (mid >= 0xA2 && mid <= 0xA9) return "Misfire cylinder " + (mid - 0xA1);
                return String.format(Locale.ROOT, "Monitor %02X", mid);
        }
    }

    public static final class TestResult {
        public int mid, tid, value, min, max;
        public boolean passed;
    }

    public static List<TestResult> readMode06(Elm327 elm) throws IOException {
        elm.setEcu("7E0");
        List<Integer> mids = new ArrayList<>();
        for (int base = 0; base < 0x100; base += 0x20) {
            byte[] r = elm.query(String.format(Locale.ROOT, "06%02X", base));
            if (!Elm327.startsWith(r, 0x46, base) || r.length < 6) break;
            long mask = ((long) (r[2] & 0xFF) << 24) | ((r[3] & 0xFF) << 16) | ((r[4] & 0xFF) << 8) | (r[5] & 0xFF);
            for (int n = 0; n < 32; n++) if ((mask & (1L << (31 - n))) != 0) mids.add(base + n + 1);
            if ((mask & 1) == 0) break;
        }
        List<TestResult> res = new ArrayList<>();
        for (int mid : mids) {
            if (mid % 0x20 == 0) continue;
            byte[] r = elm.query(String.format(Locale.ROOT, "06%02X", mid));
            if (!Elm327.startsWith(r, 0x46, mid)) continue;
            int[] body = tail(r, 1);
            for (int j = 0; j + 8 < body.length; j += 9) {
                if (body[j] != mid) break;
                int[] v = {body[j + 3] * 256 + body[j + 4], body[j + 5] * 256 + body[j + 6], body[j + 7] * 256 + body[j + 8]};
                if (body[j + 2] >= 0x80) for (int k = 0; k < 3; k++) if ((v[k] & 0x8000) != 0) v[k] -= 0x10000;
                TestResult t = new TestResult();
                t.mid = mid;
                t.tid = body[j + 1];
                t.value = v[0];
                t.min = v[1];
                t.max = v[2];
                t.passed = v[1] <= v[0] && v[0] <= v[2];
                res.add(t);
            }
        }
        return res;
    }

    /** Which service 21 data numbers a unit answers (Toyota style; not used on the Ford); [0] = how it was found. */
    public static List<String> mode21List(Elm327 elm, String addr, String[] how) throws IOException {
        elm.setEcu(addr);
        byte[] r = elm.query("2100", 4000);
        List<String> found = new ArrayList<>();
        if (Elm327.startsWith(r, 0x61, 0x00) && r.length >= 6) {
            int base = 0;
            while (true) {
                long mask = ((long) (r[2] & 0xFF) << 24) | ((r[3] & 0xFF) << 16) | ((r[4] & 0xFF) << 8) | (r[5] & 0xFF);
                for (int n = 0; n < 32; n++)
                    if ((mask & (1L << (31 - n))) != 0 && (base + n + 1) % 0x20 != 0)
                        found.add(String.format(Locale.ROOT, "21%02X", base + n + 1));
                if ((mask & 1) == 0 || base >= 0xE0) break;
                base += 0x20;
                r = elm.query(String.format(Locale.ROOT, "21%02X", base), 4000);
                if (!Elm327.startsWith(r, 0x61, base) || r.length < 6) break;
            }
            how[0] = "the unit's own list";
            return found;
        }
        try {
            elm.fast(true);
            for (int p = 1; p < 0x100; p++) {
                String req = String.format(Locale.ROOT, "21%02X", p);
                if (Elm327.startsWith(elm.query(req, 3000), 0x61, p)) found.add(req);
            }
        } finally {
            elm.restoreTimeout();
        }
        how[0] = "tried every number";
        return found;
    }

    /** Identification records (service 1A) of a unit. */
    public static Map<String, byte[]> readIdent(Elm327 elm, String addr) throws IOException {
        elm.setEcu(addr);
        Map<String, byte[]> out = new LinkedHashMap<>();
        try {
            elm.fast(true);
            for (int opt = 0x80; opt < 0xA0; opt++) {
                byte[] r = elm.query(String.format(Locale.ROOT, "1A%02X", opt), 3000);
                if (Elm327.startsWith(r, 0x5A, opt)) out.put(String.format(Locale.ROOT, "1A%02X", opt),
                        java.util.Arrays.copyOfRange(r, 2, r.length));
            }
        } finally {
            elm.restoreTimeout();
        }
        return out;
    }
}
