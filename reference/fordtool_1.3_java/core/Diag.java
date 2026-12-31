package com.fordtool.escape.core;

import java.io.File;
import java.io.IOException;
import java.io.PrintWriter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** The diagnostic commands. Each writes readable text to an Out. */
public final class Diag {
    private Diag() {
    }

    /**
     * Freeze frame (service 02) of one unit, as raw values: the snapshot the unit took when it stored its first code.
     * Values the app has no name for are printed as received. Read-only. The first line says what happened.
     */
    public static List<String> freezeFrameRaw(Elm327 elm, String addr) throws IOException {
        List<String> out = new ArrayList<>();
        elm.setEcu(addr);
        byte[] r = elm.query("020200");
        if (r.length == 0) {
            out.add("this unit did not answer a freeze frame request");
            return out;
        }
        if (!Elm327.startsWith(r, 0x42, 0x02, 0x00) || r.length < 5 || (r[3] == 0 && r[4] == 0)) {
            out.add("no freeze frame stored, or this unit does not support the request (reply: " + Elm327.hex(r, true) + ")");
            return out;
        }
        out.add("snapshot taken when " + Obd.decodeDtc(r[3] & 0xFF, r[4] & 0xFF) + " was stored");
        List<Integer> pids = new ArrayList<>();
        for (int base = 0; base < 0x100 && pids.size() < 64; base += 0x20) {
            byte[] m = elm.query(String.format(Locale.ROOT, "02%02X00", base));
            if (!Elm327.startsWith(m, 0x42, base) || m.length < 7) break;
            long mask = ((long) (m[3] & 0xFF) << 24) | ((m[4] & 0xFF) << 16) | ((m[5] & 0xFF) << 8) | (m[6] & 0xFF);
            for (int n = 0; n < 32; n++)
                if ((mask & (1L << (31 - n))) != 0 && (base + n + 1) % 0x20 != 0) pids.add(base + n + 1);
            if ((mask & 1) == 0) break;
        }
        if (pids.isEmpty()) out.add("the unit lists no freeze frame values");
        for (int p : pids) {
            if (p == 0x02) continue;
            byte[] v = elm.query(String.format(Locale.ROOT, "02%02X00", p));
            Obd.Pid pid = Obd.PIDS.get(p);
            Double d = pid == null ? null : Obd.readPid(elm, p, 2, 0);
            out.add(String.format(Locale.ROOT, "%02X  ", p) + (pid != null && d != null ? pid.name + " " + String.format(Locale.ROOT, "%.2f %s", d, pid.unit)
                    : v.length == 0 ? "no answer" : "raw " + Elm327.hex(v, true)));
        }
        return out;
    }

    /**
     * When the battery computer (745) is silent: tries the known ways to reach it and prints the adapter's own words, so one visit to the
     * car shows why. Read-only. Keeps the older filter commands on if they are what works. The address is always set again afterwards.
     */
    static boolean probeBattery(Elm327 elm, Out out) throws IOException {
        out.line("");
        out.line(Out.HEADING, "Battery computer (745) did not answer: trying other ways");
        boolean found = false;
        try {
            for (int way = 1; way <= 2 && !found; way++) {
                elm.oldFilter = way == 2;
                elm.forgetAddress();
                elm.setEcu(EscHybrid.BATTERY_ECU);
                for (String req : new String[]{"224923", "22490B", "1800FF00", "0100"}) {
                    String raw = elm.rawText(req);
                    out.line(Out.DIM, "  way " + way + "  " + req + " -> " + raw);
                    if (raw.replace(" ", "").matches(".*(62|58|41|7F)[0-9A-F]{2,}.*")) found = true;
                }
            }
        } finally {
            if (!found) elm.oldFilter = false;
            elm.forgetAddress();
        }
        out.line(found ? Out.GOOD : Out.WARN, found ? "It answers now; the app keeps using the way that worked."
                : "Still silent. Some adapters only reach units at 7E0-7E7, so this can be the adapter, not the car. Battery voltage and the "
                + "electronics coolant may still come from the transaxle computer; charge, battery temperatures and fan codes need FORScan or another adapter.");
        return found;
    }

    /**
     * Full read only: asks the transaxle and battery computers for every data number in the two ranges Escape owners found values in
     * (2249xx and 22A9xx) and prints what answers, so unknown values can be worked out later. Read-only, 512 requests per unit.
     */
    static void dataSearch(Elm327 elm, Out out) throws IOException {
        for (String unit : new String[]{EscHybrid.TRANSAXLE_ECU, EscHybrid.BATTERY_ECU}) {
            elm.setEcu(unit);
            int silent = 0, hits = 0;
            StringBuilder sb = new StringBuilder();
            try {
                elm.fast(true);
                search:
                for (String range : new String[]{"2249", "22A9"})
                    for (int n = 0; n < 256; n++) {
                        String req = range + f("%02X", n);
                        byte[] r = elm.query(req, 3000);
                        silent = r.length == 0 ? silent + 1 : 0;
                        if (silent >= 12) break search;
                        if (!Elm327.positive(r, "22")) continue;
                        hits++;
                        sb.append(req.substring(2)).append('=').append(Elm327.hex(r, false).substring(6)).append("  ");
                    }
            } finally {
                elm.restoreTimeout();
            }
            out.line("  " + unit + ": " + hits + " data numbers answer" + (silent >= 12 ? " (stopped: the unit went silent)" : ""));
            if (hits > 0) out.line(Out.DIM, "    " + sb.toString().trim());
        }
    }

    private static String f(String fmt, Object... a) {
        return String.format(Locale.ROOT, fmt, a);
    }

    private static String pad(String s, int n) {
        StringBuilder sb = new StringBuilder(s);
        while (sb.length() < n) sb.append(' ');
        return sb.toString();
    }

    // ---- check ----

    public static void check(Car car, Out out) throws IOException {
        Elm327 elm = car.elm;
        out.line("Adapter:  " + elm.adapterInfo("ATI"));
        out.line("Voltage at the port:  " + elm.adapterInfo("ATRV"));
        out.line("Protocol:  " + elm.adapterInfo("ATDP"));
        if (car.vin != null) {
            out.line("VIN:  " + car.vin + " (" + car.vinSource + ")");
            out.line("Make / year:  " + (car.make != null ? car.make : "not Ford/Mercury (or not in the list)")
                    + " / " + (car.year != null ? car.year : "unknown"));
        } else out.line("VIN:  not reported (normal on some imports; you can type it in Settings)");
        out.line(Out.HEADING, "Profile: " + car.profileTitle() + " (" + car.profileNote + ")");
        if (car.profile.equals(Car.OTHER))
            out.line(Out.WARN, "This app is made for the Ford Escape Hybrid; other cars get standard data only.");
        if (!elm.can11) out.line(Out.WARN, "This car does not use CAN, so only standard engine data is available.");
        else if (!elm.craOk)
            out.line(Out.WARN, "The adapter does not support ATCRA, so units outside 7E0-7E7 (including the hybrid battery computer 745) may not show.");
        out.line("");
        out.line(Out.HEADING, "Main control units");
        if (elm.can11)
            for (String addr : Car.KNOWN_ECUS.keySet()) {
                boolean ok = Car.ping(elm, addr);
                out.line(ok ? Out.GOOD : Out.DIM, "  " + addr + "  " + pad(Car.ecuName(addr), 44) + (ok ? "answers a basic test message (reading its codes is a separate request and may still be refused)" : "-"));
            }
        if (car.isEscapeHybrid()) {
            Map<String, Double> v = EscHybrid.read(elm);
            if (elm.can11 && EscHybrid.batteryUnreadable(v) && probeBattery(elm, out)) v = EscHybrid.read(elm);
            int ok = 0;
            for (Double d : v.values()) if (d != null) ok++;
            out.line("");
            out.line(ok * 2 >= v.size() ? Out.GOOD : Out.WARN, "Escape Hybrid data: " + ok + " of " + v.size() + " values readable."
                    + (ok * 2 >= v.size() ? "" : " Part of it did not answer: the readings are incomplete (the battery data numbers are from owner forums and may not fit every car)."));
        }
        out.line("");
        out.line("If the engine unit answers, the adapter works with the car.");
        if (car.isEscapeHybrid() && elm.can11 && !Car.ping(elm, "760"))
            out.line(Out.WARN, "The BRAKE computer (760) did not answer: brake faults cannot be checked by this app here.");
        out.line(Out.WARN, "This only tests the connection. It does NOT say the car is healthy: use Fault codes or What's wrong.");
    }

    // ---- discover ----

    public static Map<String, Car.Ecu> discover(Car car, Out out) throws IOException {
        Elm327 elm = car.elm;
        Map<String, Car.Ecu> found = new LinkedHashMap<>();
        if (!elm.can11) {
            out.line(Out.WARN, "This car does not use CAN; searching addresses is not possible.");
            return found;
        }
        List<Integer> addrs = new ArrayList<>();
        for (int a = 0x700; a < 0x7E8; a++) if (a != 0x7DF) addrs.add(a);
        out.line("Searching " + addrs.size() + " addresses for control units. This takes 1-3 minutes...");
        int n = 0;
        try {
            elm.fast(true);
            for (int a : addrs) {
                String addr = f("%03X", a);
                if (Car.ping(elm, addr)) {
                    found.put(addr, new Car.Ecu(addr, Car.ecuName(addr)));
                    out.line(Out.GOOD, "  found " + addr + "  " + Car.ecuName(addr));
                }
                if (++n % 40 == 0) out.line(Out.DIM, "  checked " + n + " of " + addrs.size());
            }
        } finally {
            elm.restoreTimeout();
        }
        if (!elm.craOk)
            out.line(Out.WARN, "Note: this adapter cannot listen on other addresses (no ATCRA), so units "
                    + "outside 7E0-7E7 may be missing.");
        car.saveEcus(found);
        out.line(Out.GOOD, "Saved the list of control units.");
        return found;
    }

    // ---- fault codes ----

    public static final class CodeEntry {
        public String addr, ecuName, code;
        public final List<String> labels = new ArrayList<>();
        public DtcDb.Info info;
        /** Status byte from the unit's own list, or null. */
        public Integer status;
    }

    /** Units every Escape Hybrid has and that hold engine or hybrid codes; if one is silent its codes are unknown, not zero. */
    static final String BRAKE_UNIT = "760";
    static final String[] EXPECTED_UNITS = {"7E0", "7E1", "745"};
    /** Ending of an "unread" entry: the unit gave the standard list but not its own one. */
    static final String OWN_LIST = " own code list";
    static final String PENDING_LIST = " pending code list";

    public static List<CodeEntry> dtc(Car car, Out out, Map<String, Car.Ecu> ecus) throws IOException {
        return dtc(car, out, ecus, null);
    }

    /** unread, if given, receives the units (or code lists) that could not be read: their codes are unknown. */
    public static List<CodeEntry> dtc(Car car, Out out, Map<String, Car.Ecu> ecus, List<String> unread) throws IOException {
        List<String> silent = new ArrayList<>();
        if (ecus == null) {
            String[] how = new String[1];
            ecus = car.ecus(how);
            out.line(Out.DIM, "Control units: " + how[0]);
            out.line("");
        }
        if (car.isEscapeHybrid() && car.elm.can11)
            for (String a : EXPECTED_UNITS)
                if (!ecus.containsKey(a)) {
                    if (Car.ping(car.elm, a)) {        // missing from a saved list only because it once did not answer: ask it now
                        ecus = new LinkedHashMap<>(ecus);
                        ecus.put(a, new Car.Ecu(a, Car.ecuName(a)));
                        continue;
                    }
                    silent.add(a);
                    out.line(Out.WARN, "[" + a + "] " + Car.ecuName(a) + ": did not answer");
                }
        if (car.isEscapeHybrid() && car.elm.can11 && !ecus.containsKey(BRAKE_UNIT)) {
            silent.add(BRAKE_UNIT);
            out.line(Out.WARN, Findings.BRAKES_UNREAD);
        }
        if (car.elm.can11 && !car.elm.craOk)
            out.line(Out.WARN, "This adapter cannot reach control units outside 7E0-7E7 (the hybrid battery computer 745, ABS), "
                    + "so their codes are missing from this list.");
        List<CodeEntry> all = new ArrayList<>();
        List<String> distinct = new ArrayList<>();
        int answered = 0;
        boolean explained = false;
        for (Car.Ecu e : ecus.values()) {
            Map<String, List<String>> res = Obd.readCodes(car.elm, e.addr);
            if (res.isEmpty()) {
                silent.add(e.addr);
                out.line(Out.WARN, "[" + e.addr + "] " + e.name + ": did not answer a code request (its codes are unknown; "
                        + "many units stay silent to a plain code request, which is not a fault by itself"
                        + (e.addr.equals("745") ? "; the battery fan codes P0A81 and P0A96 are stored in this unit, so read it with FORScan or a Ford scan tool" : "")
                        + ")");
                continue;
            }
            boolean storedOk = res.containsKey("stored");
            if (storedOk) answered++;
            else silent.add(e.addr + " stored codes");
            boolean noOwn = car.isEscapeHybrid() && e.addr.matches("7E[01]|745") && !car.elm.ownListRead.contains(e.addr);
            if (noOwn) silent.add(e.addr + OWN_LIST);
            if (car.elm.pendingLost.contains(e.addr)) silent.add(e.addr + PENDING_LIST);
            Map<String, CodeEntry> byCode = new LinkedHashMap<>();
            for (Map.Entry<String, List<String>> m : res.entrySet())
                for (String c : m.getValue()) {
                    CodeEntry ce = byCode.get(c);
                    if (ce == null) {
                        ce = new CodeEntry();
                        ce.addr = e.addr;
                        ce.ecuName = e.name;
                        ce.code = c;
                        ce.info = DtcDb.info(c, car.isEscapeHybrid());
                        ce.status = car.elm.codeStatus.get(e.addr + " " + c);
                        byCode.put(c, ce);
                    }
                    ce.labels.add(m.getKey());
                }
            if (byCode.isEmpty()) {
                if (storedOk && noOwn) out.line(Out.WARN, "[" + e.addr + "] " + e.name + ": no codes in the standard list, but it did not give Ford's own list, "
                        + "so hybrid shutdown codes are NOT ruled out" + (car.elm.ownListRefusal.containsKey(e.addr) ? " (it replied " + car.elm.ownListRefusal.get(e.addr) + ")" : ""));
                else if (storedOk) out.line(Out.GOOD, "[" + e.addr + "] " + e.name + ": no codes");
                else out.line(Out.WARN, "[" + e.addr + "] " + e.name + ": stored codes could not be read (unknown)");
                continue;
            }
            out.line(Out.HEADING, "[" + e.addr + "] " + e.name);
            if (!storedOk) out.line(Out.WARN, "  Stored codes could not be read (unknown); only these were read:");
            for (CodeEntry ce : byCode.values()) {
                all.add(ce);
                if (!distinct.contains(ce.code)) distinct.add(ce.code);
                int style = DtcDb.URGENT.equals(ce.info.level) ? Out.URGENT
                        : DtcDb.SECONDARY.equals(ce.info.level) ? Out.DIM : Out.WARN;
                out.line(style, "  " + ce.code + "  " + ce.info.text);
                out.line(Out.DIM, "         " + String.join("/", labelsFor(ce)) + "  |  "
                        + (ce.info.system.isEmpty() ? "unknown system" : ce.info.system) + "  |  " + ce.info.levelTag());
                DtcExplain.Info ex = car.isEscapeHybrid() ? DtcExplain.get(ce.code) : null;
                if (ex != null) {
                    DtcExplain.ownerLines(ex, out, "         ");
                    explained = true;
                } else if (!ce.info.hint.isEmpty()) out.line("         What to check: " + ce.info.hint);
            }
        }
        if (unread != null) unread.addAll(silent);
        out.line("");
        if (answered == 0 && distinct.isEmpty()) {
            out.line(Out.URGENT, "No control unit answered, so the codes are UNKNOWN (not zero).");
            out.line("Check the car is ON (key at RUN) or READY (green car symbol) and the adapter is pushed fully in, then try again.");
            return all;
        }
        out.line(distinct.isEmpty() && silent.isEmpty() ? Out.GOOD : Out.HEADING, distinct.size() + " different code(s) found.");
        if (!silent.isEmpty())
            out.line(Out.WARN, silent.size() + " control unit(s) could not be read (" + String.join(", ", silent)
                    + "); those codes are unknown.");
        List<String> advice = DtcDb.advice(distinct, car.isEscapeHybrid());
        if (!advice.isEmpty()) {
            out.line("");
            out.line(Out.HEADING, "How these codes fit together");
            for (String a : advice) out.line("  - " + a);
        }
        if (explained) out.line(Out.DIM, DtcExplain.COST_FOOTNOTE);
        if (car.isEscapeHybrid())
            out.line(Out.DIM, "Not covered by this list: airbag, body, instrument cluster, power steering and other units on Ford's second network "
                    + "(this adapter only reaches the engine, transaxle, battery and a few other units). FORScan reads them all.");
        if (!distinct.isEmpty()) {
            out.line("");
            out.line(Out.DIM, car.isEscapeHybrid() ? "These descriptions are a guide for the 2005-2008 Escape Hybrid, not a final diagnosis."
                    : "These descriptions are a general guide, not a final diagnosis.");
        }
        return all;
    }

    /**
     * Labels shown under a code. Units outside the engine/hybrid addresses (brakes, dashboard, A/C) answer with
     * a list that does not say whether the fault is current or only history, so "stored" is not claimed for them.
     */
    static List<String> labelsFor(CodeEntry ce) {
        List<String> out = new ArrayList<>();
        if (ce.status != null || ce.addr != null && ce.addr.matches("7E[0-7]")) {
            for (String l : ce.labels) if (!"own".equals(l)) out.add(l);
            String st = ce.status == null ? "" : Obd.statusText(ce.status);
            if (ce.labels.contains("own")) out.add((out.isEmpty() ? "only" : "also") + " in Ford's own list" + (st.isEmpty() ? "" : " (" + st + ")"));
            else if (!st.isEmpty()) out.add(st);
            return out;
        }
        for (String l : ce.labels) out.add("stored".equals(l) ? "reported (current or only history: this unit does not say)" : l);
        return out;
    }

    /** The mechanic's layer for the codes just read: causes in order, how to confirm each, bulletins. */
    public static void mechanicDetails(List<CodeEntry> entries, boolean hybrid, Out out) {
        List<String> done = new ArrayList<>();
        boolean any = false;
        for (CodeEntry ce : entries) {
            if (done.contains(ce.code)) continue;
            done.add(ce.code);
            DtcExplain.Info ex = hybrid ? DtcExplain.get(ce.code) : null;
            if (ex == null) continue;
            if (!any) {
                out.line(Out.HEADING, "Mechanic details");
                out.line(Out.DIM, "Causes are our estimate, roughly most likely first, from Ford bulletins, the 2014 recall and owner forums (not measured "
                        + "frequencies). Confirm before replacing parts. 12 V parts (fuses, relays, the coolant pump) are normal garage work; orange cables are not.");
                any = true;
            }
            out.line("");
            DtcExplain.mechanicLines(ex, ce.info, ce.addr, out);
        }
        if (!any) out.line(entries.isEmpty()
                ? "No codes are stored, so there are no code details. Use What's wrong? for the live readings."
                : "No mechanic details yet for these codes: see the short hint under each code in the code list.");
    }

    /** Plain text for the mechanic: every code with its meaning, then the likely causes in order. Used by "Copy for mechanic". */
    public static String mechanicText(List<CodeEntry> entries, boolean hybrid, String carTitle) {
        return mechanicText(entries, hybrid, carTitle, null, null);
    }

    /** summary: the text of the last "What's wrong" page (or null); unread: units that did not answer (or null). */
    public static String mechanicText(List<CodeEntry> entries, boolean hybrid, String carTitle, String summary, List<String> unread) {
        return mechanicText(entries, hybrid, carTitle, summary, unread, null);
    }

    /**
     * Note naming the last time THIS app cleared codes on the car (from its audit log), or null.
     * It cannot know about clearing done with another tool.
     */
    public static String clearNote(Car car) {
        String[] last = car == null || car.folder == null ? null : AuditLog.lastClear(car.folder);
        if (last == null) return null;
        if (last.length > 2 && !last[2].isEmpty())
            return "A clear request was sent with this app on " + last[0] + " (" + last[1] + "), but its result is UNKNOWN: the codes of that moment may be gone. "
                    + "Clears made with another tool are not known here.";
        return "Codes were cleared with this app on " + last[0] + " (" + last[1] + "). Anything listed now is what is stored "
                + "since then, so a code that is listed has come back. Clears made with another tool are not known here.";
    }

    /** appClearNote: from clearNote(car), or null when this app never cleared codes on this car. */
    public static String mechanicText(List<CodeEntry> entries, boolean hybrid, String carTitle, String summary,
                                      List<String> unread, String appClearNote) {
        return mechanicText(entries, hybrid, carTitle, summary, unread, appClearNote, null);
    }

    /** notes: what the driver saw and what earlier tests and recordings found (or null). */
    public static String mechanicText(List<CodeEntry> entries, boolean hybrid, String carTitle, String summary,
                                      List<String> unread, String appClearNote, CarNotes notes) {
        StringBuilder sb = new StringBuilder();
        Out out = (style, text) -> sb.append(text).append('\n');
        out.line("Fault codes read with Ford Tool" + (carTitle == null || carTitle.isEmpty() ? "" : " from " + carTitle));
        if (appClearNote == null) out.line("This app has not cleared any codes on this car.");
        else out.line(appClearNote);
        if (unread != null && !unread.isEmpty())
            out.line("NOT READ (codes unknown): " + String.join(", ", unread));
        if (notes != null) notes.lines(out);
        out.line("");
        List<String> done = new ArrayList<>();
        for (CodeEntry ce : entries) {
            if (done.contains(ce.code)) continue;
            done.add(ce.code);
            List<String> how = new ArrayList<>();
            for (CodeEntry o : entries)
                if (o.code.equals(ce.code)) for (String l : labelsFor(o)) {
                    String t = "pending".equals(l) ? "pending: seen, not confirmed yet" : l;
                    if (!how.contains(t)) how.add(t);
                }
            out.line(ce.code + "  " + ce.info.text + (how.isEmpty() ? "" : "  [" + String.join("; ", how) + "]"));
        }
        if (done.isEmpty()) out.line(unread == null || unread.isEmpty() ? "No fault codes were stored."
                : "No fault codes in the units that answered (the units listed as NOT READ are unknown).");
        int drive = 0;
        for (String c : done) {
            DtcExplain.Info ex = hybrid ? DtcExplain.get(c) : null;
            if (ex != null) drive = Math.max(drive, ex.driveLevel);
        }
        if (notes != null) drive = Math.max(drive, notes.level());
        if (drive >= 2) out.line("The app's drive advice: " + DtcExplain.driveLabel(drive) + (drive >= 4 ? " (flatbed)." : "."));
        out.line("");
        if (summary != null && !summary.isEmpty()) {
            out.line("What the app concluded from the codes and the live readings:");
            out.line(summary.trim());
            out.line("");
        }
        mechanicDetails(entries, hybrid, out);
        out.line("");
        out.line("Parts prices in these notes are rough figures from price pages and owner forums, not a quote.");
        return sb.toString();
    }

    /** The "What's wrong" page: reads the codes and the hybrid data, then names the most likely cause. */
    public static final class Wrong {
        public List<CodeEntry> entries = new ArrayList<>();
        public List<String> unread = new ArrayList<>();
        public String page = "";
        /** For the home screen: drive level (0 = no finding), strictest finding, number of findings, incomplete read. */
        public int level;
        public String headline = "";
        public String doFirst = "";
        public int findings;
        public boolean incomplete;
        public int codeCount;
        /** The memory was emptied recently; the brake computer did not answer; the codes this verdict is about. */
        public boolean cleared, brakesUnread;
        public final java.util.Set<String> codes = new java.util.LinkedHashSet<>();
    }

    public static Wrong whatsWrong(Car car, Out out) throws IOException {
        Wrong res = new Wrong();
        StringBuilder pageText = new StringBuilder();
        Out both = (style, line) -> {
            pageText.append(line).append((char) 10);
            out.line(style, line);
        };
        Out quiet = (style, text) -> { };
        List<String> unread = res.unread;
        List<CodeEntry> entries = dtc(car, quiet, null, unread);
        res.entries = entries;
        java.util.Set<String> codes = new java.util.LinkedHashSet<>();
        for (CodeEntry ce : entries) codes.add(ce.code);
        Findings.Context ctx = new Findings.Context();
        ctx.notes = CarNotes.load(car.folder);
        java.util.Set<String> real = new java.util.LinkedHashSet<>(codes);
        real.remove("P1000");
        java.util.Set<String> unsure = new java.util.HashSet<>();
        for (CodeEntry ce : entries) {
            if (ce.status == null) unsure.add(ce.code);
            else if (Obd.presentNow(ce.status)) ctx.present.add(ce.code);
        }
        for (String c : codes) if (!unsure.contains(c) && !ctx.present.contains(c)) ctx.past.add(c);
        try {
            Obd.Readiness rd = Obd.readReadiness(car.elm);
            if (rd != null) {
                int notDone = 0;
                for (Boolean d : rd.done) if (!d) notDone++;
                ctx.cleared = notDone >= 4 && rd.count == 0 && real.isEmpty() || codes.contains("P1000") && real.isEmpty();
                boolean emission = false;
                for (CodeEntry ce : entries) if (ce.addr.equals("7E0") && !ce.code.equals("P1000")) emission = true;
                ctx.lightWithoutCode = (rd.mil || rd.count > 0) && real.isEmpty() && !emission;
                ctx.lightCount = rd.count;
            }
        } catch (IOException e) {
            if ("stopped".equals(e.getMessage())) throw e;
        }
        if (codes.contains("P1000") && real.isEmpty()) ctx.cleared = true;          // also when the readiness reply was lost
        Map<String, Double> live = car.isEscapeHybrid() ? hybrid(car, quiet) : null;
        if (live != null) {                       // engine turning = surely started; tells a weak 12V from a car that is only switched ON
            car.elm.setEcu("7E0");
            live.put("rpm", Obd.readPid(car.elm, 0x0C));
            ctx.engineC = Obd.readPid(car.elm, 0x05);
        }
        String clearNote = clearNote(car);
        if (clearNote != null) both.line(Out.WARN, clearNote);
        if (car.isEscapeHybrid()) {
            String since = sinceClear(car);
            if (since != null) both.line(Out.DIM, since);
            if (codes.contains("P1000")) both.line(Out.DIM, "P1000 is not a fault: it says the car's self-tests are not finished since the codes were cleared or the "
                    + "12V battery was disconnected. An old fault can still be hiding until they are.");
            List<String> pend = pendingOnly(entries);
            if (!pend.isEmpty()) both.line("Pending only: " + String.join(", ", pend) + ". Seen, but not confirmed yet, so the check-engine light "
                    + "normally stays off. It is stored if the car finds it again on a later drive.");
            Findings.print(codes, live, unread, ctx, both);
            Findings.Summary sm = Findings.summarize(codes, live, unread, ctx);
            res.level = sm.level;
            res.headline = sm.headline;
            res.doFirst = sm.doFirst;
            res.findings = sm.findings;
            res.incomplete = sm.keyUnread;
            res.cleared = ctx.cleared;
            res.brakesUnread = unread.contains(BRAKE_UNIT);
            res.codeCount = real.size();
            res.codes.addAll(real);
        }
        else {
            both.line(Out.WARN, "The combined summary is only set up for the 2005-2008 Escape Hybrid. This is NOT a verdict on this car: "
                    + "only its stored codes were read.");
            for (CodeEntry ce : entries) {
                if (ce.code.equals("P1000")) continue;
                DtcExplain.Info ex = DtcExplain.get(ce.code);
                both.line(ce.code + "  " + ce.info.text + (ce.info.hint.isEmpty() ? "" : ". " + ce.info.hint) + (ex == null ? "" : " " + ex.driveText));
                res.level = Math.max(res.level, ex != null ? ex.driveLevel : DtcDb.URGENT.equals(ce.info.level) || ce.code.startsWith("C") ? 3 : 2);
            }
            if (codes.contains("P0171") && codes.contains("P0174"))
                both.line("P0171 and P0174 together: both sides of the engine run lean, so look for ONE shared cause: an air leak after the air flow sensor, a dirty air flow "
                        + "sensor or low fuel pressure.");
            if (ctx.lightWithoutCode) {
                res.level = Math.max(res.level, 2);
                both.line(Out.WARN, "The check-engine light is on, but its code could not be read.");
            }
            Double lt = null;
            try {
                car.elm.setEcu(car.elm.can11 ? "7E0" : "default");
                lt = Obd.readPid(car.elm, 0x07);
            } catch (IOException e) {
                if ("stopped".equals(e.getMessage())) throw e;
            }
            if (lt != null && Math.abs(lt) >= 12)
                both.line(Out.WARN, f("The engine corrects its fuel mixture by %+.0f %% (normal: within about 10 %%): %s.", lt, lt > 0 ? "too lean" : "too rich"));
            ctx.notes.lines(both);
            res.level = Math.max(res.level, Math.max(ctx.notes.level(), ctx.notes.has(CarNotes.BRAKE) ? 4 : 0));
            res.headline = !real.isEmpty() ? "Stored code(s): " + String.join(", ", real) : ctx.lightWithoutCode ? "The check-engine light is on, but its code could not be read"
                    : res.level > 0 ? "See what was found earlier or reported" : "";
            res.findings = real.isEmpty() ? 0 : 1;
            res.incomplete = true;                 // never a green all-clear for a car the app cannot judge
            res.codeCount = real.size();
            res.codes.addAll(real);
            res.doFirst = "Read the code list and show it to a mechanic.";
        }
        res.page = pageText.toString();
        return res;
    }

    static List<String> pendingOnly(List<CodeEntry> entries) {
        List<String> pend = new ArrayList<>(), firm = new ArrayList<>();
        for (CodeEntry ce : entries) {
            boolean p = ce.labels.contains("pending") && ce.labels.size() == 1;
            if (!p) firm.add(ce.code);
            else if (!pend.contains(ce.code)) pend.add(ce.code);
        }
        pend.removeAll(firm);
        return pend;
    }

    /** What the engine computer itself counted since the last clear, by any tool; null if it does not say. */
    static String sinceClear(Car car) {
        try {
            car.elm.setEcu("7E0");
            Double km = Obd.readPid(car.elm, Obd.KM_SINCE_CLEAR), warm = Obd.readPid(car.elm, Obd.WARMUPS);
            if (km == null) return null;
            return "The engine computer counts " + (km >= 65535 ? "65535 km or more" : Math.round(km) + " km")
                    + (warm == null ? "" : " and " + (warm >= 255 ? "255 or more" : Math.round(warm) + "") + " warm-up(s)")
                    + " since its codes were last cleared, by any tool or by a 12V battery disconnect.";
        } catch (IOException e) {
            return null;          // only extra information: never let it spoil the page
        }
    }

    // ---- hybrid ----

    /** Notes may start with "[!]" (urgent) or "[?]" (worth attention). */
    public static int noteStyle(String n) {
        return n.startsWith("[!]") ? Out.URGENT : n.startsWith("[?]") ? Out.WARN : Out.NORMAL;
    }

    public static String noteText(String n) {
        return n.startsWith("[!]") || n.startsWith("[?]") ? n.substring(3) : n;
    }

    public static Map<String, Double> hybrid(Car car, Out out) throws IOException {
        if (!car.isEscapeHybrid()) {
            out.line(Out.WARN, "Decoded hybrid data is only set up for the 2005-2008 Escape Hybrid.");
            out.line(car.vin == null ? "If this is an Escape (or Mariner) Hybrid, choose the Escape Hybrid profile in Settings." : "The VIN says this is not one.");
            return null;
        }
        Map<String, Double> v = EscHybrid.read(car.elm);
        boolean any = false;
        for (Double d : v.values()) if (d != null) any = true;
        if (!any) {
            out.line(Out.WARN, "The car did not return hybrid data. Make sure the car is READY (green car symbol on the dash).");
            return v;
        }
        if (EscHybrid.batteryUnreadable(v))
            out.line(Out.WARN, "The hybrid battery computer (745) gave no data: charge, voltage, temperatures and limits are UNKNOWN, "
                    + "so nothing here says the big battery is fine. (The data numbers come from owner forums and may not fit every car.)");
        out.line(Out.DIM, "Hybrid battery data (owner-community formulas, not confirmed by Ford):");
        for (EscHybrid.Item it : EscHybrid.ITEMS) {
            Double d = v.get(it.key);
            out.line("  " + pad(it.name, 40) + (d == null ? "no data" : f("%9.3f %s", Files.r(d, 3), it.unit)));
        }
        out.line("");
        out.line(Out.HEADING, "Summary (rules of thumb, not a verdict)");
        for (String n : EscHybrid.notes(v)) out.line(noteStyle(n), "  - " + noteText(n));
        return v;
    }

    // ---- self-tests ----

    public static void test(Car car, Out out) throws IOException {
        out.line(Out.DIM, "Self-test results stored by the car (read-only).");
        out.line("");
        Obd.Readiness rd = Obd.readReadiness(car.elm);
        if (rd == null) out.line("Readiness monitors: not reported.");
        else {
            out.line(rd.mil ? Out.URGENT : Out.GOOD, "Check-engine light: " + (rd.mil ? "ON" : "off")
                    + "   emission-related codes counted: " + rd.count + " (all control units; see the code list for which)");
            boolean notReady = false;
            for (int i = 0; i < rd.names.size(); i++) {
                boolean done = rd.done.get(i);
                notReady |= !done;
                out.line(done ? Out.GOOD : Out.WARN, "  " + (done ? "complete   " : "NOT READY  ") + rd.names.get(i));
            }
            if (notReady)
                out.line(Out.DIM, "  NOT READY is normal after codes were cleared or the 12V battery was disconnected; "
                        + "most monitors finish after several days of mixed driving (the EVAP one can take longer).");
            int notDone = 0;
            for (boolean b : rd.done) if (!b) notDone++;
            if (notDone >= 4 && rd.count == 0)
                out.line(Out.WARN, "  Most monitors are NOT READY and no codes are stored: the codes may have been cleared "
                        + "recently, so an old fault could be hiding. Ask the owner.");
        }
        if (!car.elm.can11) return;
        List<Obd.TestResult> res = Obd.readMode06(car.elm);
        out.line("");
        if (res.isEmpty()) {
            out.line("Part tests: none reported.");
            return;
        }
        out.line(Out.HEADING, "Part tests (values in the car's own units)");
        out.line(Out.DIM, "  The numbers are raw values; PASS or FAIL against the allowed range is what counts.");
        int failed = 0;
        for (Obd.TestResult t : res) {
            if (!t.passed) failed++;
            out.line(t.passed ? Out.GOOD : Out.URGENT, "  " + (t.passed ? "PASS" : "FAIL") + "  "
                    + pad(Obd.midName(t.mid), 40) + f("test %02X  value %d  allowed %d to %d", t.tid, t.value, t.min, t.max));
        }
        out.line(res.size() + " tests, " + failed + " failed.");
    }

    // ---- full read ----

    /** Full read of everything that answers; saves a report and every raw reply in the car's folder. */
    public static File readAll(Car car, Out screen) throws IOException {
        Elm327 elm = car.elm;
        String ts = Files.stamp();
        File rpt = new File(car.folder, "readall_" + ts + ".txt");
        File rawFile = new File(car.folder, "readall_" + ts + "_raw.csv");
        PrintWriter pw = Files.writer(rpt, false);
        Out out = Out.both(screen, (style, text) -> {
            pw.println(text);
            pw.flush();
        });
        Files.RawRecorder rec = new Files.RawRecorder(rawFile);
        elm.recorders.add(rec);
        try {
            out.line(Out.HEADING, "FULL READ  " + Files.now());
            out.line(car.title());
            out.line("==============================================================");
            check(car, out);
            Map<String, Car.Ecu> ecus = car.loadEcus();
            if (ecus == null) {
                out.line("");
                out.line("No complete control unit list yet; searching now.");
                ecus = elm.can11 ? discover(car, out) : car.quickEcus();
            }
            out.line("");
            out.line(Out.HEADING, "CONTROL UNITS");
            for (Car.Ecu e : ecus.values()) {
                out.line("");
                out.line(Out.HEADING, "[" + e.addr + "] " + e.name);
                if (elm.can11)
                    for (Map.Entry<String, byte[]> id : Obd.readIdent(elm, e.addr).entrySet()) {
                        String a = Obd.ascii(Obd.tail(id.getValue(), 0));
                        out.line("  ID " + id.getKey() + ": " + (a != null ? a : Elm327.hex(id.getValue(), false)));
                    }
                if (!e.mode21.isEmpty()) {
                    StringBuilder sb = new StringBuilder();
                    for (String r : e.mode21) sb.append(r.substring(2)).append(' ');
                    out.line("  Data numbers that answer: " + sb.toString().trim());
                    elm.setEcu(e.addr);
                    for (String req : e.mode21) {
                        byte[] r = elm.query(req);
                        out.line(Out.DIM, "    " + req + ": " + (r.length > 0 ? Elm327.hex(r, true) : "no data"));
                    }
                }
            }
            out.line("");
            out.line(Out.HEADING, "FAULT CODES");
            dtc(car, out, ecus);
            out.line("");
            out.line(Out.HEADING, "ENGINE");
            for (Map.Entry<String, String> m : Obd.readInfo09(elm).entrySet())
                out.line("  " + m.getKey() + ": " + m.getValue());
            List<Integer> sup = Obd.supported01(elm, "7E0");
            StringBuilder sb = new StringBuilder();
            for (int p : sup) sb.append(f("%02X ", p));
            out.line("  Standard data points reported: " + sb.toString().trim());
            out.line("  Current values:");
            for (int p : sup) {
                Obd.Pid pid = Obd.PIDS.get(p);
                if (pid == null) continue;
                Double v = Obd.readPid(elm, p);
                if (v != null) out.line("    " + pad(pid.name, 28) + f("%10.2f %s", v, pid.unit));
            }
            elm.setEcu("7E0");
            byte[] r = elm.query("020200");
            if (Elm327.startsWith(r, 0x42, 0x02, 0x00) && r.length >= 5 && (r[3] != 0 || r[4] != 0)) {
                out.line("  Freeze frame (snapshot when " + Obd.decodeDtc(r[3] & 0xFF, r[4] & 0xFF) + " was stored):");
                for (int p : sup) {
                    Obd.Pid pid = Obd.PIDS.get(p);
                    if (pid == null) continue;
                    Double v = Obd.readPid(elm, p, 2, 0);
                    if (v != null) out.line("    " + pad(pid.name, 28) + f("%10.2f %s", v, pid.unit));
                }
            } else out.line("  Freeze frame (engine unit only): none stored.");
            if (car.isEscapeHybrid() && elm.can11 && ecus.containsKey("7E1")) {
                out.line("  Freeze frame of the transaxle computer, as received:");
                for (String l : freezeFrameRaw(elm, "7E1")) out.line(Out.DIM, "    " + l);
            }
            out.line("");
            test(car, out);
            if (car.isEscapeHybrid()) {
                out.line("");
                out.line(Out.HEADING, "HYBRID BATTERY (Escape Hybrid)");
                hybrid(car, out);
                if (elm.can11) {
                    out.line("");
                    out.line(Out.HEADING, "FORD DATA SEARCH (read-only, 1-3 minutes; for working out unknown values)");
                    dataSearch(elm, out);
                }
            }
        } finally {
            elm.recorders.remove(rec);
            rec.close();
            pw.close();
        }
        screen.line("");
        screen.line(Out.GOOD, "Saved the report and every raw reply (" + rpt.getName() + ").");
        return rpt;
    }
}
