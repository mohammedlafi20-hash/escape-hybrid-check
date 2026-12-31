package com.fordtool.escape.core;

import java.io.File;
import java.io.IOException;
import java.io.PrintWriter;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Guided tests: the mechanic does something to the car, the app only WATCHES (read requests only) and
 * judges the readings. Nothing here writes to the car, so these work in normal mode too.
 * Pass/check/fail limits are owner-community rules of thumb for the 2005-2008 Escape Hybrid, not Ford limits.
 */
public final class Guided {
    private Guided() {
    }

    public static final String PASS = "PASS", CHECK = "CHECK", FAIL = "FAIL", UNSURE = "INCONCLUSIVE";

    /** One reading of the car: key -> value (null if not readable). */
    public interface Source {
        Map<String, Double> sample() throws IOException;
    }

    public static final class Step {
        public final String text;
        public final int prepSeconds, seconds;

        Step(String text, int prepSeconds, int seconds) {
            this.text = text;
            this.prepSeconds = prepSeconds;
            this.seconds = seconds;
        }
    }

    public static final class Test {
        public final String id, title, summary, safety;
        public final boolean needsHybrid;
        /** The test means driving: refused while a do-not-drive code is stored or the battery is hot. */
        public boolean drives;
        public final List<Step> steps = new ArrayList<>();

        Test(String id, String title, String summary, String safety, boolean needsHybrid) {
            this.id = id;
            this.title = title;
            this.summary = summary;
            this.safety = safety;
            this.needsHybrid = needsHybrid;
        }

        Test step(String text, int prep, int seconds) {
            steps.add(new Step(text, prep, seconds));
            return this;
        }

        public int totalSeconds() {
            int n = 0;
            for (Step s : steps) n += s.prepSeconds + s.seconds;
            return n;
        }
    }

    public static final class Row {
        public final double t;
        public final int step;
        public final Map<String, Double> v;

        public Row(double t, int step, Map<String, Double> v) {
            this.t = t;
            this.step = step;
            this.v = v;
        }
    }

    public static final class Verdict {
        public String level = UNSURE;
        public final List<String> reasons = new ArrayList<>(), figures = new ArrayList<>();
        /** A question only the user can answer; until then the level is not PASS or FAIL. Null when nothing is asked. */
        public String question;
        String yesLevel, yes, noLevel, no, unsure;

        void ask(String q, String yesLevel, String yes, String noLevel, String no, String unsure) {
            question = q;
            this.yesLevel = yesLevel;
            this.yes = yes;
            this.noLevel = noLevel;
            this.no = no;
            this.unsure = unsure;
            level = UNSURE;
        }

        void raise(String lvl, String reason) {
            if (rank(lvl) > rank(level)) level = lvl;
            reasons.add(reason);
        }
    }

    static int rank(String l) {
        switch (l) {
            case FAIL: return 3;
            case CHECK: return 2;
            case PASS: return 1;
            default: return 0;
        }
    }

    public static final String SOURCE_NOTE = "Limits are owner-community rules of thumb for this car, not Ford specifications.";

    public static final List<Test> TESTS = new ArrayList<>();

    static final String READY = "Start the car: key to START, then let go. Wait for the green car symbol (READY) on the dash; the engine may stop by itself, that is normal.";

    static {
        TESTS.add(new Test("charge12v", "12 V charging under load",
                "Is the 12 V battery being charged, and does it hold up with the lights, A/C and demister on?",
                "Do this with the car parked, in P, handbrake on.", false)
                .step(READY + " Everything electrical OFF: lights, A/C, demister, radio.", 15, 40)
                .step("Now switch ON: headlights (main beam), A/C at maximum fan, rear demister, heated seats if fitted.", 10, 60)
                .step("Switch everything OFF again. The voltage should recover.", 5, 40));
        TESTS.add(new Test("rest12v", "12 V battery at rest and at start-up",
                "How charged is the 12 V battery when the car is only switched ON, and does it sag when the hybrid system starts?",
                "Do this with the car parked, in P, handbrake on.", false)
                .step("Car OFF for at least 10 minutes. Then turn the key to RUN (position 3) WITHOUT going to START: the dashboard lights up, "
                        + "no green car symbol. Everything electrical OFF.", 10, 30)
                .step("Now turn the key to START and let go. Wait for the green car symbol (READY).", 10, 40));
        TESTS.add(new Test("fan", "Hybrid battery cooling (temperature trend)",
                "Does the battery temperature level off once it warms up? This app cannot see the two battery fans, so it watches the "
                        + "temperature: if it keeps climbing, the fans, the air filter or the A/C are suspect.",
                "Do this with the car parked, in the shade or a ventilated place. Keep the air grille at the left rear side window and the vents in the cargo area free.", true)
                .step(READY + " A/C ON, doors closed. Leave it. If the battery is cool (below about 35 C) the fans have nothing to do: "
                        + "do a drive first, or repeat on a hot day.", 10, 300));
        TESTS.add(new Test("load", "Hybrid battery under load (recording)",
                "How do the battery voltage, the module voltage difference and the current limits behave when the car accelerates? "
                        + "Ford publishes no limits for these, so the result is mostly figures for a hybrid technician.",
                "RECORD ONLY: a passenger starts it, the driver does not use the phone. Choose a safe, quiet road.", true)
                .step(READY + " A passenger starts the test, then you drive: 2 or 3 firm accelerations to about 50 km/h, "
                        + "with a gentle stop between them. Press Stop (or wait) when parked.", 15, 420));
        TESTS.add(new Test("pump", "Electronics coolant pump (the recalled part)",
                "Does the coolant of the hybrid electronics stay cool? Its pump was recalled on 2005-2008 cars (14S19); when it stops, the car can "
                        + "shut down with 'Stop safely now'. The app reads the coolant temperature; you listen for the pump.",
                "Parked, in P, handbrake on, in the open air. Do not open a hot coolant cap and do not touch orange cables.", true)
                .step("Key at RUN (or READY). The pump should run all the time when the key is ON. It is quiet: listen low at the front of the engine bay, and look for "
                        + "coolant moving in the electronics reservoir (cold engine only). The app asks you afterwards. If a warning light has been on, do NOT drive just to warm "
                        + "the car up for this test; otherwise it says more after a 15 minute drive.", 20, 30)
                .step(READY + " A/C ON. Leave the car standing.", 15, 300));
        find("load").drives = true;
    }

    public static Test find(String id) {
        for (Test t : TESTS) if (t.id.equals(id)) return t;
        return null;
    }

    // ---- running ----

    /** Tests set this: no waiting, nominal 2 s between samples. */
    public static volatile boolean fast = false;
    public static final double PERIOD = 2.0;

    /** The real source: the Escape Hybrid values and the voltage the adapter sees at the port. */
    public static Source live(Car car) {
        return () -> {
            Map<String, Double> m = new LinkedHashMap<>();
            if (car.isEscapeHybrid()) m.putAll(EscHybrid.read(car.elm));
            if (car.elm.can11) {
                car.elm.setEcu("7E0");
                m.put("rpm", Obd.readPid(car.elm, 0x0C));
                m.put("amb", Obd.readPid(car.elm, 0x46));
            }
            m.put("port_v", WriteGate.portVolts(car.elm));
            return m;
        };
    }

    /** Why this test must not start now, or null. */
    static String notNow(Car car, Test test) throws IOException {
        if (!car.isEscapeHybrid() || !car.elm.can11) return null;
        CarNotes notes = CarNotes.load(car.folder);
        java.util.Set<String> codes = new java.util.LinkedHashSet<>(), present = new java.util.LinkedHashSet<>();
        boolean transaxleRead = false;
        for (String unit : new String[]{"7E0", "7E1", "745", Diag.BRAKE_UNIT}) {
            Map<String, List<String>> lists = Obd.readCodes(car.elm, unit);
            if (unit.equals("7E1")) transaxleRead = !lists.isEmpty();
            for (List<String> l : lists.values())
                for (String c : l) {
                    codes.add(c);
                    Integer st = car.elm.codeStatus.get(unit + " " + c);
                    if (st == null || Obd.presentNow(st)) present.add(c);
                }
        }
        for (String k : notes.notes.keySet()) if (k.startsWith("code:")) codes.add(k.substring(5));
        for (String c : Findings.HV_DANGER)
            if (codes.contains(c)) return c + " (a high-voltage fault) was found on this car. This test switches the high-voltage system on. Switch the car off, do not drive it, "
                    + "and have it taken to a hybrid technician.";
        if (test.id.equals("charge12v"))
            for (String c : Findings.HV_OFF)
                if (present.contains(c)) return c + " is stored: the hybrid system is off or disabled, so the 12V battery cannot be charged now and this test would prove nothing.";
        if (!test.drives) return null;
        if (notes.has(CarNotes.BRAKE)) return "You reported the BRAKE light or a strange pedal: do not drive this car.";
        for (String c : codes) {
            if (c.equals("P1000")) continue;
            DtcExplain.Info ex = DtcExplain.get(c);
            int lvl = ex != null ? ex.driveLevel : DtcDb.URGENT.equals(DtcDb.info(c, true).level) || c.startsWith("C") ? 3 : 2;
            if (lvl >= 3) return c + " is stored" + (ex == null ? "" : " (" + ex.title + ")") + ": this car should go straight to a garage" + (lvl >= 4 ? " on a flatbed" : "")
                    + ", not on a test drive. A garage can do this test.";
        }
        for (CarNotes.Note n : notes.notes.values()) if (n.level >= 3) return n.title + ". No test drive before that is repaired.";
        if (notes.has(CarNotes.STOP)) return "You reported 'Stop safely now' or a sudden loss of power: no test drive with firm acceleration.";
        if (!transaxleRead) return "The transaxle computer did not give its codes, so the app cannot tell whether a test drive is safe.";
        Map<String, Double> v = EscHybrid.read(car.elm);
        double t = EscHybrid.battTempMax(v);
        if (t >= EscHybrid.BATT_HOT) return f("The hybrid battery is at %.0f C: let it cool first.", t);
        Double m = v.get("mect");
        if (m != null && m > EscHybrid.MECT_HOT) return f("The electronics coolant is at %.0f C: too hot. Run the coolant pump test instead.", m);
        return null;
    }

    /** Runs a guided test, writes guided_<id>_<time>.txt/.csv in the car folder and returns the verdict. */
    public static Verdict run(Car car, Test test, Out screen, Source src) throws IOException {
        if (test.needsHybrid && !car.isEscapeHybrid()) {
            Verdict v = new Verdict();
            v.reasons.add("This test uses the Escape Hybrid battery data; choose the Escape Hybrid profile in Settings.");
            screen.line(Out.WARN, v.reasons.get(0));
            return v;
        }
        {
            String no = notNow(car, test);
            if (no != null) {
                Verdict v = new Verdict();
                v.reasons.add("Not started. " + no);
                screen.line(Out.URGENT, v.reasons.get(0));
                return v;
            }
        }
        String ts = Files.stamp();
        File rpt = new File(car.folder, "guided_" + test.id + "_" + ts + ".txt");
        File csv = new File(car.folder, "guided_" + test.id + "_" + ts + ".csv");
        PrintWriter pw = Files.writer(rpt, false);
        Out out = Out.both(screen, (style, text) -> {
            pw.println(text);
            pw.flush();
        });
        List<Row> rows = new ArrayList<>();
        boolean stopped = false;
        IOException lost = null;
        try {
            out.line(Out.HEADING, test.title.toUpperCase(Locale.ROOT) + "  " + Files.now());
            out.line(car.title());
            out.line(test.summary);
            out.line(Out.WARN, "Safety: " + test.safety);
            out.line(Out.DIM, "About " + (test.totalSeconds() + 59) / 60 + " minutes. Stop ends it early and still gives a result "
                    + "from what was recorded. This test only reads; it changes nothing in the car.");
            out.line("");
            double t = 0;
            long t0 = System.nanoTime();
            try {
                for (int si = 0; si < test.steps.size(); si++) {
                    Step st = test.steps.get(si);
                    out.line(Out.HEADING, "Step " + (si + 1) + " of " + test.steps.size() + ": " + st.text);
                    if (!fast && st.prepSeconds > 0) {
                        out.line(Out.DIM, "  get ready: starts in " + st.prepSeconds + " s");
                        waiting(car.elm, st.prepSeconds * 1000L);
                    }
                    int n = Math.max(1, (int) Math.round(st.seconds / PERIOD));
                    long stepStart = System.nanoTime();
                    for (int i = 0; i < n; i++) {
                        long s0 = System.nanoTime();
                        if (car.elm.cancelled) throw new IOException("stopped");
                        Map<String, Double> m = src.sample();
                        double now = fast ? t : (System.nanoTime() - t0) / 1e9;
                        rows.add(new Row(now, si, m));
                        t += PERIOD;
                        if (!fast && (rows.size() % 10) == 0)
                            out.line(Out.DIM, "  " + (int) ((System.nanoTime() - stepStart) / 1e9) + " of " + st.seconds + " s   "
                                    + brief(m));
                        if (!fast) {
                            long left = (long) (PERIOD * 1000) - (System.nanoTime() - s0) / 1_000_000L;
                            if (left > 0) waiting(car.elm, left);
                        }
                    }
                }
            } catch (IOException e) {
                if ("stopped".equals(e.getMessage())) stopped = true;
                else lost = e;
            }
            writeCsv(csv, rows);
            out.line("");
            Verdict v = judge(test.id, rows);
            if ((stopped || lost != null) && (v.level.equals(PASS) || v.question != null)) {
                v.level = UNSURE;
                v.question = null;
                v.reasons.clear();
                v.reasons.add((stopped ? "Stopped early" : "The connection was lost") + ", so this is not a PASS: let the test run to the end.");
            }
            if (stopped) v.reasons.add("Stopped early: this result uses only the " + rows.size() + " readings recorded so far.");
            if (lost != null)
                v.reasons.add("The adapter connection was lost after " + rows.size() + " readings: " + lost.getMessage());
            show(out, test, v);
            remember(car, test, v);
            out.line(Out.DIM, "Saved " + rpt.getName() + " and the readings (" + csv.getName() + ").");
            return v;
        } finally {
            pw.close();
        }
    }

    private static void waiting(Elm327 elm, long ms) throws IOException {
        long end = System.nanoTime() + ms * 1_000_000L;
        while (System.nanoTime() < end) {
            if (elm.cancelled) throw new IOException("stopped");
            try {
                Thread.sleep(50);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IOException("stopped");
            }
        }
    }

    private static String brief(Map<String, Double> m) {
        StringBuilder sb = new StringBuilder();
        String[][] keys = {{"port_v", "port V"}, {"aux_v", "12V"}, {"batt_t", "batt C"}, {"soc", "charge %"},
                {"mect", "electronics C"}, {"pack_v", "pack V"}, {"mod_delta", "module diff V"}};
        for (String[] k : keys) {
            Double d = m.get(k[0]);
            if (d != null && !d.isNaN()) sb.append(k[1]).append(' ').append(Files.num(d, 1)).append("  ");
        }
        return sb.toString().trim();
    }

    private static void writeCsv(File f, List<Row> rows) throws IOException {
        List<String> keys = new ArrayList<>();
        for (Row r : rows) for (String k : r.v.keySet()) if (!keys.contains(k)) keys.add(k);
        try (PrintWriter w = Files.writer(f, false)) {
            StringBuilder h = new StringBuilder("time_s,step");
            for (String k : keys) h.append(',').append(k);
            w.println(h);
            for (Row r : rows) {
                StringBuilder sb = new StringBuilder(Files.num(r.t, 1)).append(',').append(r.step + 1);
                for (String k : keys) sb.append(',').append(Files.num(r.v.get(k), 3));
                w.println(sb);
            }
        }
    }

    /** The user's answer to v.question: 1 yes, 0 no, -1 not sure. Completes the verdict, prints it and remembers a bad result. */
    public static void answer(Car car, Test test, Verdict v, int ans, Out out) throws IOException {
        if (v.question == null) return;
        v.level = ans > 0 ? v.yesLevel : ans == 0 ? v.noLevel : UNSURE;
        v.reasons.clear();
        v.reasons.add(ans > 0 ? v.yes : ans == 0 ? v.no : v.unsure);
        v.reasons.add("You answered " + (ans > 0 ? "YES" : ans == 0 ? "NO" : "NOT SURE") + " to: " + v.question);
        v.question = null;
        show(out, test, v);
        remember(car, test, v);
        try (PrintWriter w = Files.writer(new File(car.folder, "guided_answers.txt"), true)) {
            w.println(Files.now() + " " + test.id + ": " + v.level + ". " + String.join(" ", v.reasons));
        }
    }

    /** What the user should do after a bad result, the same words as on the What's wrong page. */
    static String advice(String id, String level) {
        boolean bad = level.equals(FAIL);
        switch (id) {
            case "pump": return bad ? "Do not drive: have it towed. The car can shut down. Have the pump, its relay and fuse and the coolant level checked. " + Findings.RECALL_SHORT
                    : "Have the electronics coolant pump checked this week, and do not go on long trips before that. " + Findings.RECALL_SHORT;
            case "charge12v": return bad ? "The car can stop when the 12V runs out. Only drive if a garage is very near and it is daylight (lights, A/C and heater fan off); otherwise have it towed. A new 12V battery will "
                    + "not fix this: have the DC/DC converter, its fuse and cables checked." : "Have the 12V battery and the charging tested this week.";
            case "rest12v": return "Charge the 12V battery slowly and have it load-tested, and have the terminals and grounds cleaned. If it is flat again after a few days, have "
                    + "the parked current measured. A weak 12V battery can cause false hybrid warnings.";
            case "fan": return bad ? "Let the car cool in the shade before driving on. Then only to a garage, not in the hottest hours. " + Findings.AIR
                    : "Avoid the hottest hours and long climbs. " + Findings.AIR;
            default: return "Have the hybrid battery tested by a hybrid specialist, and do not go on long trips before that.";
        }
    }

    /** Remembers FAIL and CHECK for the home card and the mechanic; a later PASS of the same test removes them. */
    static void remember(Car car, Test test, Verdict v) throws IOException {
        String key = "test:" + test.id;
        if (v.level.equals(PASS)) CarNotes.remove(car.folder, key);
        else if (v.level.equals(FAIL) || v.level.equals(CHECK)) {
            int level = v.level.equals(CHECK) ? 2 : test.id.equals("pump") ? 4 : test.id.equals("rest12v") ? 2 : 3;
            CarNotes.put(car.folder, key, level, "Test '" + test.title + "': " + v.level + ". " + (v.reasons.isEmpty() ? "" : v.reasons.get(0)), advice(test.id, v.level));
        }
    }

    static void show(Out out, Test test, Verdict v) {
        int style = v.level.equals(PASS) ? Out.GOOD : v.level.equals(FAIL) ? Out.URGENT
                : v.level.equals(CHECK) ? Out.WARN : Out.DIM;
        out.line(style, "RESULT: " + v.level + "  (" + test.title + ")");
        for (String r : v.reasons) out.line(style == Out.GOOD ? Out.NORMAL : style, "  - " + r);
        if (v.level.equals(FAIL) || v.level.equals(CHECK)) out.line(style, "What now: " + advice(test.id, v.level));
        if (v.question != null) out.line(Out.WARN, "QUESTION FOR YOU: " + v.question);
        if (!v.figures.isEmpty()) {
            out.line(Out.DIM, "Figures behind it:");
            for (String f : v.figures) out.line(Out.DIM, "  " + f);
        }
        out.line(Out.DIM, SOURCE_NOTE);
    }

    // ---- judging (pure functions on the recorded rows; used by the app, the tool and the tests) ----

    public static Verdict judge(String id, List<Row> rows) {
        switch (id) {
            case "charge12v": return judgeCharge(rows);
            case "rest12v": return judgeRest(rows);
            case "fan": return judgeFan(rows);
            case "load": return judgeLoad(rows);
            case "pump": return judgePump(rows);
            default: {
                Verdict v = new Verdict();
                v.reasons.add("unknown test");
                return v;
            }
        }
    }

    private static String f(String fmt, Object... a) {
        return String.format(Locale.ROOT, fmt, a);
    }

    /** Values of a key (not null, not NaN) in the rows of one step (step < 0: all rows). */
    static List<Double> vals(List<Row> rows, int step, String... keys) {
        List<Double> out = new ArrayList<>();
        for (Row r : rows) {
            if (step >= 0 && r.step != step) continue;
            for (String k : keys) {
                Double d = r.v.get(k);
                if (d != null && !d.isNaN() && !d.isInfinite()) {
                    out.add(d);
                    break;
                }
            }
        }
        return out;
    }

    static double med(List<Double> xs) {
        return EscHybrid.median(xs);
    }

    static double min(List<Double> xs) {
        return Collections.min(xs);
    }

    static double max(List<Double> xs) {
        return Collections.max(xs);
    }

    /** Slope in units per minute by least squares over (t, y). */
    static double slopePerMin(List<double[]> pts) {
        int n = pts.size();
        if (n < 3) return 0;
        double mx = 0, my = 0;
        for (double[] p : pts) {
            mx += p[0];
            my += p[1];
        }
        mx /= n;
        my /= n;
        double sxy = 0, sxx = 0;
        for (double[] p : pts) {
            sxy += (p[0] - mx) * (p[1] - my);
            sxx += (p[0] - mx) * (p[0] - mx);
        }
        return sxx == 0 ? 0 : sxy / sxx * 60.0;
    }

    static Verdict judgeCharge(List<Row> rows) {
        Verdict v = new Verdict();
        List<Double> base = vals(rows, 0, "aux_v", "port_v"), load = vals(rows, 1, "aux_v", "port_v"),
                rec = vals(rows, 2, "aux_v", "port_v");
        if (base.isEmpty() || load.isEmpty()) {
            v.reasons.add(base.isEmpty() && load.isEmpty() ? "No 12 V readings were recorded, so nothing can be said."
                    : base.isEmpty() ? "No 12 V readings were recorded with the loads off (step 1), so nothing can be said."
                    : "No 12 V readings were recorded with the loads on (step 2), so nothing can be said. Repeat and let step 2 run.");
            return v;
        }
        double b = med(base), lm = med(load), lmin = min(load);
        boolean turned = false;
        for (Double x : vals(rows, -1, "rpm")) if (x > 0) turned = true;
        v.figures.add(f("12 V in READY, loads off: %.2f V (middle of %d readings)", b, base.size()));
        v.figures.add(f("12 V with loads on: %.2f V (lowest %.2f V)", lm, lmin));
        if (!rec.isEmpty()) v.figures.add(f("12 V after switching loads off: %.2f V", med(rec)));
        v.figures.add("Normal in READY: about 13.5-14.5 V (the DC/DC converter charges the 12 V battery).");
        v.level = PASS;
        if (b < 13.0) {
            String bad = f("The 12 V stays at %.1f V with the car READY: it is NOT being charged. Suspect the DC/DC converter, its fuse and wiring, then the 12 V battery.", b);
            if (!turned) {                 // the engine never turned: the car may only have been switched ON, and then this proves nothing
                v.ask("Was the green car symbol (READY) on during the whole test?", FAIL, bad, UNSURE,
                        f("The car was not READY, so nothing charges the 12 V: %.1f V proves nothing. Start the car and repeat.", b),
                        "Start the car, make sure the green car symbol is on, and repeat.");
                v.reasons.add(f("The 12 V stays at %.1f V. That is only a fault if the car was READY.", b));
                return v;
            }
            v.raise(FAIL, bad);
        } else if (b < 13.5) {
            v.raise(CHECK, f("The 12 V charges, but only to %.1f V (usual 13.5-14.5 V). A weak battery or an ageing converter can do this.", b));
        } else if (b > 15.0) {
            v.raise(CHECK, f("The 12 V reads %.1f V in READY: more than normal. Check the 12 V charging control.", b));
        }
        if (lmin < 12.8) {
            v.raise(FAIL, f("With the loads on the lowest 12 V reading was %.1f V: the converter cannot keep up, or the battery is failing.", lmin));
        } else if (b - lm > 0.7) {
            v.raise(CHECK, f("The 12 V drops %.1f V when the loads are switched on (more than 0.7 V).", b - lm));
        } else if (lm < 13.0 && b >= 13.0) {
            v.raise(CHECK, f("With the loads on the 12 V is only %.1f V.", lm));
        }
        if (!rec.isEmpty() && med(rec) < b - 0.4)
            v.raise(CHECK, f("The 12 V does not recover after the loads are switched off (%.1f V against %.1f V before).", med(rec), b));
        if (v.level.equals(PASS) && (base.size() < 5 || load.size() < 10)) {
            v.level = UNSURE;
            v.reasons.add("Too few readings were recorded to call this a PASS: let the test run to the end.");
        }
        if (v.level.equals(PASS))
            v.reasons.add("The charging system holds 13.5 V or more and copes with the loads. If the 12 V still goes flat overnight, "
                    + "the battery itself may not hold charge (test it separately) or something draws current when parked.");
        return v;
    }

    static Verdict judgeRest(List<Row> rows) {
        Verdict v = new Verdict();
        List<Double> rest = vals(rows, 0, "port_v", "aux_v"), start = vals(rows, 1, "port_v", "aux_v");
        if (rest.isEmpty()) {
            v.reasons.add("No 12 V readings were recorded, so nothing can be said.");
            return v;
        }
        double r = med(rest);
        v.figures.add(f("12 V at rest (key at RUN, not READY): %.2f V", r));
        v.figures.add("A healthy battery at rest reads about 12.4-12.8 V; 12.0-12.4 V is a discharged or tired battery.");
        if (r >= 13.2) {
            v.level = UNSURE;
            v.reasons.add(f("The 12 V reads %.1f V, which is the charging voltage of a RUNNING car (READY), not a resting battery. "
                    + "The test was done in the wrong state, so it says nothing about the battery. Switch the car completely OFF for "
                    + "30 minutes, then turn the key only to RUN (do not press START) and repeat.", r));
            return v;
        }
        v.level = PASS;
        if (r < 12.0) v.raise(FAIL, f("The 12 V is only %.1f V at rest: flat or failing. Charge it and test it, and do not trust any warning "
                + "light until it is fixed (a low 12 V causes many false hybrid warnings and 'Stop safely now' shutdowns).", r));
        else if (r < 12.4) v.raise(CHECK, f("The 12 V is %.1f V at rest: low. Charge it slowly and test it, or check for something draining it.", r));
        if (!start.isEmpty()) {
            double mn = min(start);
            v.figures.add(f("Lowest 12 V while going to READY: %.2f V", mn));
            if (mn < 10.5) v.raise(CHECK, f("The 12 V sags to %.1f V when the system starts: a weak battery or a poor terminal connection.", mn));
        }
        if (v.level.equals(PASS) && (rest.size() < 5 || start.size() < 5 || max(start) < 13.0)) {
            v.level = UNSURE;
            v.reasons.add(start.isEmpty() ? "The resting voltage is good, but nothing was recorded while the car started, so the start-up is not judged."
                    : max(start) < 13.0 ? "The resting voltage is good, but the voltage never rose to 13 V, so the car probably did not reach READY: the start-up is not judged."
                    : "Too few readings to call this a PASS.");
            return v;
        }
        if (v.level.equals(PASS)) v.reasons.add("The resting voltage is good and it does not sag at start-up.");
        return v;
    }

    static Verdict judgeFan(List<Row> rows) {
        Verdict v = new Verdict();
        List<double[]> tpts = new ArrayList<>();
        List<Double> temps = new ArrayList<>();
        double spreadMax = 0;
        for (Row r : rows) {
            double hi = EscHybrid.battTempMax(r.v);
            if (!Double.isNaN(hi)) {
                temps.add(hi);
                tpts.add(new double[]{r.t, hi});
                Double lo = r.v.get("mod_tmin"), mx = r.v.get("mod_tmax");
                if (lo != null && mx != null && !lo.isNaN() && !mx.isNaN()) spreadMax = Math.max(spreadMax, mx - lo);
            }
        }
        if (temps.size() < 5) {
            v.reasons.add("The battery temperatures could not be read (the battery computer 745 gave no data), so nothing can be said.");
            return v;
        }
        double tmax = max(temps), t0 = temps.get(0), tEnd = temps.get(temps.size() - 1);
        int half = tpts.size() / 2;
        double slopeLate = slopePerMin(tpts.subList(half, tpts.size()));
        v.figures.add(f("Battery temperature: start %.0f C, end %.0f C, highest %.0f C; modules differ by up to %.0f C", t0, tEnd, tmax, spreadMax));
        v.figures.add(f("Temperature trend over the second half: %+.1f C per minute", slopeLate));
        v.level = PASS;
        if (tmax >= EscHybrid.BATT_VERY_HOT) v.raise(FAIL, f("The battery reached %.0f C. At about 60 C Ford's sensors can disconnect the battery and the car can "
                + "stop.", tmax));
        double rise = max(temps.subList(half, temps.size())) - temps.get(half);
        if (spreadMax >= EscHybrid.TEMP_SPREAD) v.raise(CHECK, f("The hottest and coolest module differ by %.0f C. Uneven cooling or a faulty sensor.", spreadMax));
        if (tmax >= EscHybrid.BATT_HOT && tmax < EscHybrid.BATT_VERY_HOT)
            v.raise(CHECK, f("The battery is at %.0f C: too warm for a parked car. The fans, the battery air filter or the A/C cooling need a look.", tmax));
        if (slopeLate > 0.5 && rise >= 2 && tmax >= 35)
            v.raise(CHECK, f("The battery is still heating by %.1f C per minute at the end: the fans may not be running or the air is blocked.", slopeLate));
        if (v.level.equals(PASS) && tmax < 40) {
            v.level = UNSURE;
            v.reasons.add(f("The battery stayed cool (highest %.0f C), so the fans had little or nothing to do: this proves nothing about "
                    + "them. Repeat after a normal drive or on a hot day, or let a mechanic listen for both fans.", tmax));
            return v;
        }
        if (v.level.equals(PASS) && tpts.get(tpts.size() - 1)[0] - tpts.get(0)[0] < 180) {
            v.level = UNSURE;
            v.reasons.add("Less than 3 minutes were recorded: too short to judge the cooling.");
        } else if (v.level.equals(PASS))
            v.reasons.add("The battery temperature did not keep climbing: nothing points to a cooling problem now. This does not prove that both fans run.");
        return v;
    }

    /** Limits: 65 C is Ford's (2009 pinpoint test); the trend and the 90 s minimum are this app's own. */
    static Verdict judgePump(List<Row> rows) {
        Verdict v = new Verdict();
        List<double[]> pts = new ArrayList<>();
        for (Row r : rows) {
            Double m = r.v.get("mect");
            if (r.step == 1 && m != null && !m.isNaN()) pts.add(new double[]{r.t, m});
        }
        List<Double> all = vals(rows, -1, "mect");
        if (all.isEmpty()) {
            v.reasons.add("The electronics coolant temperature could not be read (transaxle computer 7E1), so the app cannot judge the pump. Go by what you heard "
                    + "and saw: no sound and no moving coolant with the key at RUN means the pump, its relay or its fuse must be checked before driving.");
            return v;
        }
        double mx = max(all), span = pts.size() < 2 ? 0 : pts.get(pts.size() - 1)[0] - pts.get(0)[0];
        double slope = slopePerMin(pts.subList(pts.size() / 2, pts.size()));
        v.figures.add(f("Electronics coolant: start %.0f C, end %.0f C, highest %.0f C", all.get(0), all.get(all.size() - 1), mx));
        v.figures.add(f("Trend over the second half: %+.1f C per minute. Ford's 2009 manual: normally not above 65 C.", slope));
        Double amb = vals(rows, -1, "amb").isEmpty() ? null : med(vals(rows, -1, "amb"));
        if (amb != null) v.figures.add(f("Outside air: %.0f C", amb));
        if (mx > EscHybrid.MECT_HOT) {
            v.raise(FAIL, f("The electronics coolant reached %.0f C while parked (normally not above 65 C). Suspect the electronics coolant pump (recall 14S19), its relay or "
                    + "fuse, or low coolant.", mx));
            return v;
        }
        if (span < 90) {
            v.reasons.add("Less than 90 seconds could be judged in step 2: let the test run to the end.");
            return v;
        }
        double rise = pts.get(pts.size() - 1)[1] - pts.get(0)[1];
        if (slope > 1.0 && rise >= 3) {
            v.raise(CHECK, f("The coolant is still warming by %.1f C per minute at the end, although the car is parked.", slope));
            return v;
        }
        boolean warm = mx >= 40 && (amb == null || mx - amb >= 15);
        v.ask("Did you hear the pump run, or see the coolant move, with the key at RUN?", warm ? PASS : UNSURE,
                warm ? f("You noticed the pump, and the warm coolant (%.0f C) did not keep climbing: the pump works at the moment.", mx)
                        : f("You noticed the pump, but the coolant is not warm now (%.0f C), so the app cannot confirm that it cools. Repeat after a normal drive.", mx),
                CHECK, "You did not notice the pump. It is quiet, so this is no proof, but it is the part that was recalled: let a mechanic listen with a stethoscope and check its power.",
                "Without your answer this test proves nothing about the pump: ask a mechanic to listen with the key at RUN.");
        v.reasons.add(f("The coolant stayed at or below %.0f C. That alone does not show that the pump works: answer the question.", mx));
        return v;
    }

    static Verdict judgeLoad(List<Row> rows) {
        Verdict v = new Verdict();
        List<Double> pv = vals(rows, -1, "pack_v"), md = vals(rows, -1, "mod_delta"), soc = vals(rows, -1, "soc"),
                chg = vals(rows, -1, "chg_lim"), dis = vals(rows, -1, "dis_lim");
        if (pv.size() < 5 && md.size() < 5) {
            v.reasons.add("The battery computer (745) gave no voltages, so nothing can be said.");
            return v;
        }
        if (!pv.isEmpty()) v.figures.add(f("Battery voltage: lowest %.0f V, middle %.0f V, highest %.0f V (%d readings)", min(pv), med(pv), max(pv), pv.size()));
        if (!soc.isEmpty()) v.figures.add(f("Battery charge: %.0f-%.0f %%", min(soc), max(soc)));
        if (!md.isEmpty()) v.figures.add(f("Module voltage difference: middle %.2f V, highest %.2f V", med(md), max(md)));
        if (!chg.isEmpty() || !dis.isEmpty())
            v.figures.add(f("Lowest current limits: charge %s A, discharge %s A", chg.isEmpty() ? "?" : Files.num(min(chg), 0),
                    dis.isEmpty() ? "?" : Files.num(min(dis), 0)));
        boolean loaded = !pv.isEmpty() && max(pv) - min(pv) >= 15;
        if (!loaded) {
            v.level = UNSURE;
            v.reasons.add("The battery voltage hardly moved, so the battery was probably never loaded. Repeat with 2 or 3 firm accelerations.");
            return v;
        }
        v.level = PASS;
        if (!md.isEmpty()) {
            double rest = min(md), peak = max(md);
            if (peak >= 0.5 && peak >= 3 * Math.max(rest, 0.05))
                v.raise(CHECK, f("The module voltage difference grows from %.2f V to %.2f V under load: some modules sag more than others "
                        + "(owners report under about 0.3 V on a healthy pack; no Ford limit known). Have the pack tested.", rest, peak));
        }
        double lim = Math.min(chg.isEmpty() ? 999 : min(chg), dis.isEmpty() ? 999 : min(dis));
        if (lim < EscHybrid.LIMIT_LOW && rows.stream().noneMatch(r -> EscHybrid.coldOrFull(r.v)))
            v.raise(CHECK, f("The car limited the battery current to %.0f A during the test (one healthy-car log showed about 69 A).", lim));
        if (v.level.equals(PASS) && !soc.isEmpty() && med(soc) < EscHybrid.SOC_LOW) {
            v.level = UNSURE;
            v.reasons.add(f("The battery charge was only about %.0f %%. A nearly empty pack says nothing about its health: charge it by "
                    + "driving gently, then repeat.", med(soc)));
            return v;
        }
        if (v.level.equals(PASS))
            v.reasons.add("Nothing stood out under load by the app's rules of thumb. Ford publishes no limits for these figures, so this is "
                    + "not a battery health test: show the figures to a hybrid technician if in doubt.");
        return v;
    }

    // ---- after-repair check ----

    /** Re-reads the codes and compares them with the newest before-clear snapshot. Read-only. */
    public static Verdict afterRepair(Car car, Out out) throws IOException {
        Verdict v = new Verdict();
        out.line(Out.HEADING, "AFTER-REPAIR CHECK  " + Files.now());
        out.line(car.title());
        out.line("");
        String[] meta = new String[2];
        Map<String, List<String>> before = WriteGate.lastSnapshotCodes(car.folder, meta);
        List<String> unread = new ArrayList<>();
        List<Diag.CodeEntry> now = Diag.dtc(car, out, null, unread);
        Map<String, List<String>> nowMap = new LinkedHashMap<>();
        List<String> permanentOnly = new ArrayList<>();
        for (Diag.CodeEntry ce : now) {
            if (ce.labels.size() == 1 && ce.labels.contains("permanent")) {     // only the car itself erases these
                permanentOnly.add(ce.addr + " " + ce.code);
                continue;
            }
            if (ce.code.equals("P1000")) continue;                               // "self-tests not finished": always there after a clear
            nowMap.computeIfAbsent(ce.addr, k -> new ArrayList<>()).add(ce.code);
        }
        out.line("");
        v.level = PASS;
        List<String> unreadMain = new ArrayList<>();
        for (String u : unread) if (u.startsWith("7E") || u.startsWith("745")) unreadMain.add(u);
        if (!unreadMain.isEmpty())
            v.raise(CHECK, "These units could not be read, so their codes are unknown: " + String.join(", ", unreadMain) + ".");
        else if (!unread.isEmpty())
            v.figures.add("Units that did not answer a code request (not necessarily a fault): " + String.join(", ", unread));
        if (before == null) {
            v.level = UNSURE;
            v.reasons.add("No before-clear snapshot was found in this car's folder, so there is nothing to compare with. "
                    + "The codes above are what is stored now.");
        } else {
            java.util.Set<String> readNow = new java.util.LinkedHashSet<>();
            for (String u : before.keySet()) if (!unread.contains(u) && !unread.contains(u + " stored codes")) readNow.add(u);
            java.util.Set<String> clearedUnits = AuditLog.clearedUnits(car.folder, meta[1]);
            boolean onlyCleared = !clearedUnits.isEmpty();
            List<String> back = new ArrayList<>(), gone = new ArrayList<>(), added = new ArrayList<>();
            for (Map.Entry<String, List<String>> e : before.entrySet()) {
                if (onlyCleared && !clearedUnits.contains(e.getKey())) continue;
                if (!readNow.contains(e.getKey())) continue;          // not read now: neither gone nor back
                for (String c : e.getValue()) {
                    List<String> n = nowMap.get(e.getKey());
                    (n != null && n.contains(c) ? back : gone).add(e.getKey() + " " + c);
                }
            }
            for (Map.Entry<String, List<String>> e : nowMap.entrySet()) {
                for (String c : e.getValue()) {
                    List<String> b = before.get(e.getKey());
                    if (b == null || !b.contains(c)) added.add(e.getKey() + " " + c);
                }
            }
            if (!permanentOnly.isEmpty())
                v.figures.add("Permanent codes still listed (the car erases these itself after several clean drive cycles; "
                        + "they are not counted as 'came back'): " + String.join(", ", permanentOnly));
            v.figures.add(onlyCleared ? "Units this app cleared after that snapshot: " + String.join(", ", clearedUnits)
                    : "This app did not clear anything after that snapshot (the codes may have been cleared with another tool, "
                    + "or not at all): every unit is compared");
            v.figures.add("Compared with the snapshot of " + meta[0] + " (" + meta[1] + ")");
            v.figures.add("Gone: " + (gone.isEmpty() ? "none" : String.join(", ", gone)));
            v.figures.add("Came back: " + (back.isEmpty() ? "none" : String.join(", ", back)));
            v.figures.add("New since then: " + (added.isEmpty() ? "none" : String.join(", ", added)));
            if (!back.isEmpty()) v.raise(FAIL, "These codes were cleared and are stored again: " + String.join(", ", back)
                    + ". The fault is still there; the repair did not fix it (or it was not the cause).");
            if (!added.isEmpty()) v.raise(CHECK, "New codes that were not in the snapshot: " + String.join(", ", added) + ".");
        }
        for (Diag.CodeEntry ce : now) {            // whatever was cleared or compared: never a pass with a dangerous code stored
            DtcExplain.Info ex = car.isEscapeHybrid() ? DtcExplain.get(ce.code) : null;
            if (ce.code.equals("P1000") || permanentOnly.contains(ce.addr + " " + ce.code)) continue;
            int lvl = ex != null ? ex.driveLevel : DtcDb.URGENT.equals(ce.info.level) || ce.code.startsWith("C") ? 3 : 2;
            if (lvl >= 4) v.raise(FAIL, ce.code + " is stored now in " + ce.addr + ": do not drive this car.");
            else if (lvl == 3) v.raise(FAIL, ce.code + " is stored now in " + ce.addr + ": it still needs a garage.");
            else v.raise(CHECK, ce.code + " is stored now in " + ce.addr + ".");
        }
        try {
            Obd.Readiness rd = Obd.readReadiness(car.elm);
            if (rd != null) {
                int notDone = 0;
                for (Boolean d : rd.done) if (!d) notDone++;
                v.figures.add("Check-engine light " + (rd.mil ? "ON" : "off") + "; " + notDone + " of " + rd.done.size()
                        + " readiness monitors not complete");
                if (rd.mil) v.raise(CHECK, "The check-engine light is on.");
                CarNotes left = CarNotes.load(car.folder);
                if (left.level() > 0) v.figures.add("Still remembered from earlier tests or recordings (dismiss them on the What's wrong page once the car is repaired): "
                        + left.notes.size() + " result(s)");
                if (notDone >= 3 && v.level.equals(PASS))
                    v.reasons.add("No code is stored, but " + notDone + " readiness monitors are still NOT READY (normal after clearing). "
                            + "Several days of mixed driving are needed before the repair can be called good.");
            }
        } catch (IOException e) {
            if ("stopped".equals(e.getMessage())) throw e;
        }
        if (car.isEscapeHybrid()) {
            Map<String, Double> live = Diag.hybrid(car, (s, t) -> { });
            if (live != null)
                for (String n : EscHybrid.notes(live)) {
                    if (n.startsWith("[!]")) v.raise(CHECK, Diag.noteText(n));
                    else if (n.startsWith("[?]")) v.figures.add("Live data: " + Diag.noteText(n));
                }
        }
        if (v.level.equals(PASS) && v.reasons.isEmpty())
            v.reasons.add("None of the earlier codes is stored again and nothing new shows up.");
        show(out, new Test("after", "After-repair check", "", "", false), v);
        return v;
    }
}
