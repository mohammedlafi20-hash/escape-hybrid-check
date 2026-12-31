package com.fordtool.escape.core;

import java.io.File;
import java.io.IOException;
import java.io.PrintWriter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.ConcurrentLinkedQueue;

/**
 * Records a trip: standard engine data and Escape Hybrid battery data into trip_<time>_data.csv, every raw
 * reply into _raw.csv, markers / notes / new or cleared codes / errors into _events.csv, and a
 * summary into _info.txt.
 */
public class TripLog {

    /** A trip problem that is not a lost connection (nothing to record, storage full): no reconnecting. */
    public static class TripError extends IOException {
        private static final long serialVersionUID = 1L;

        public TripError(String msg) {
            super(msg);
        }
    }

    public interface Listener {
        void onSample(Sample s);

        void onEvent(double t, String kind, String detail);
    }

    public static final class Sample {
        public double t;
        public int n;
        public final Map<String, Double> values = new LinkedHashMap<>();   // column name -> value
        public Map<String, Double> hybrid = new LinkedHashMap<>();         // Escape Hybrid key -> value
        public Double blockGap;
    }

    /**
     * Fault codes from one read: code key ("7E2 P0A80 (stored)") -> description, which units answered,
     * and which code lists answered ("7E2 stored", "7E2 pending", "7E2 permanent").
     */
    public static final class Codes {
        public final Map<String, String> codes = new LinkedHashMap<>();
        public final Set<String> answered = new LinkedHashSet<>();
        public final Set<String> lists = new LinkedHashSet<>();
        /** What could not be read: "7B0" (no answer) or "7E3 stored codes" (only other lists answered). */
        public final Set<String> notRead = new LinkedHashSet<>();

        Map<String, String> ofList(String list) {
            Map<String, String> m = new LinkedHashMap<>();
            for (Map.Entry<String, String> e : codes.entrySet()) if (listOf(e.getKey()).equals(list)) m.put(e.getKey(), e.getValue());
            return m;
        }

        boolean hasUnit(String unit) {
            for (String l : lists) if (l.startsWith(unit + " ")) return true;
            return false;
        }

        Map<String, String> ofUnit(String unit) {
            Map<String, String> m = new LinkedHashMap<>();
            for (Map.Entry<String, String> e : codes.entrySet())
                if (e.getKey().startsWith(unit + " ")) m.put(e.getKey(), e.getValue());
            return m;
        }
    }

    /** Codes and code lists seen so far; a continuation after a lost link starts from these. */
    public final Map<String, String> knownCodes = new LinkedHashMap<>();
    public final Set<String> knownCodeLists = new LinkedHashSet<>();
    private final Map<String, String> carriedCodes = new LinkedHashMap<>();
    private final Set<String> carriedLists = new LinkedHashSet<>();

    /** A code that appeared while the adapter was disconnected is then reported as new, not taken as normal. */
    public void continueFrom(TripLog previous) {
        // a part that died before its first code read has nothing of its own: hand on what it was given
        boolean own = !previous.knownCodeLists.isEmpty();
        carriedCodes.putAll(own ? previous.knownCodes : previous.carriedCodes);
        carriedLists.addAll(own ? previous.knownCodeLists : previous.carriedLists);
    }

    /** False when the adapter now sits in another car: a recording must not go on there. */
    public static boolean sameCar(TripLog previous, Car now) {
        return previous == null || now != null && java.util.Objects.equals(previous.car.vin, now.vin) && previous.car.profile.equals(now.profile);
    }

    private final Car car;
    private final String note;
    private int codeEvery;
    private final boolean everything;
    private final Listener listener;
    private volatile boolean stop = false;
    private final ConcurrentLinkedQueue<Double> markerTimes = new ConcurrentLinkedQueue<>();
    private int markers = 0;
    private volatile long t0Nanos = 0;
    /** True when the trip ended because the adapter connection was lost. */
    public volatile boolean lostConnection = false;
    public File base;

    public TripLog(Car car, String note, int codeEverySeconds, boolean everything, Listener listener) {
        this.car = car;
        // one line only: a line break would split the note across CSV rows
        this.note = note == null ? "" : note.replaceAll("\\s*[\\r\\n]+\\s*", " / ").trim();
        this.codeEvery = codeEverySeconds;
        this.everything = everything;
        this.listener = listener;
    }

    /** True once stop() was called (the user ended the trip). */
    public boolean stoppedByUser() {
        return stop;
    }

    public void stop() {
        stop = true;
        car.elm.cancelled = true;      // also ends a request that is waiting for a hung adapter
    }

    private double elapsed() {
        return (System.nanoTime() - t0Nanos) / 1e9;
    }

    /** Marks this moment (for example when a warning light comes on). Safe from any thread. */
    public void marker() {
        if (t0Nanos != 0) markerTimes.add(elapsed());
    }

    public int markers() {
        return markers;
    }

    /** Control units whose codes are checked at the start, end and during the trip. */
    public static List<String> codeUnits(Car car) throws IOException {
        List<String> units = new ArrayList<>();
        if (!car.elm.can11) {
            units.add("default");
            return units;
        }
        units.add("7E0");
        units.add("7E1");
        Map<String, Car.Ecu> saved = car.loadEcus();
        if (saved != null)
            for (String a : saved.keySet()) if (!units.contains(a)) units.add(a);
        if (!units.contains(Diag.BRAKE_UNIT) && car.isEscapeHybrid() && Car.ping(car.elm, Diag.BRAKE_UNIT)) units.add(Diag.BRAKE_UNIT);
        if (!units.contains(EscHybrid.BATTERY_ECU) && car.isEscapeHybrid() && Car.ping(car.elm, EscHybrid.BATTERY_ECU)) units.add(EscHybrid.BATTERY_ECU);
        return units;
    }

    /** One read of the code lists. A unit counts as answered only if its stored codes were read. */
    public static Codes readCodes(Car car, List<String> units) throws IOException {
        Codes out = new Codes();
        for (String addr : units) {
            Map<String, List<String>> res = Obd.readCodes(car.elm, addr);
            if (res.isEmpty()) {                      // the unit did not answer: we know nothing new
                out.notRead.add(addr);
                continue;
            }
            if (res.containsKey("stored")) out.answered.add(addr);
            else out.notRead.add(addr + " stored codes");
            for (Map.Entry<String, List<String>> m : res.entrySet()) {
                out.lists.add(addr + " " + m.getKey());
                for (String c : m.getValue())
                    out.codes.put(addr + " " + c + " (" + m.getKey() + ")", DtcDb.describe(c, car.isEscapeHybrid()));
            }
        }
        return out;
    }

    /** Like readCodes, but units whose stored codes did not answer are read once more. */
    public static Codes readCodesTwice(Car car, List<String> units) throws IOException {
        Codes c = readCodes(car, units);
        List<String> again = new ArrayList<>();
        for (String u : units) if (!c.answered.contains(u)) again.add(u);
        if (again.isEmpty()) return c;
        Codes d = readCodes(car, again);
        Codes out = new Codes();
        for (String u : units) {
            boolean useSecond = d.answered.contains(u) || (!c.answered.contains(u) && !c.hasUnit(u) && d.hasUnit(u));
            Codes from = useSecond ? d : c;
            if (from.answered.contains(u)) out.answered.add(u);
            for (String l : from.lists) if (l.startsWith(u + " ")) out.lists.add(l);
            for (Map.Entry<String, String> e : from.ofUnit(u).entrySet()) out.codes.put(e.getKey(), e.getValue());
            for (String n : from.notRead) if (n.equals(u) || n.startsWith(u + " ")) out.notRead.add(n);
        }
        return out;
    }

    /** "7E2 P0A80 (stored)" -> "7E2 stored" */
    static String listOf(String key) {
        int a = key.indexOf(" ("), b = key.lastIndexOf(')');
        return a < 0 || b < a ? key : key.substring(0, key.indexOf(' ')) + " " + key.substring(a + 2, b);
    }

    /** Kept for callers that only need the codes. */
    public static Map<String, String> codesSnapshot(Car car, List<String> units) throws IOException {
        return readCodes(car, units).codes;
    }

    private PrintWriter events;

    private synchronized void event(double t, String kind, String detail) {
        events.println(Files.csv(String.format(Locale.ROOT, "%.1f", t), Files.clock(), kind, detail));
        events.flush();
        if (events.checkError()) writeFailed = true;
        if (listener != null) listener.onEvent(t, kind, detail);
    }

    private static String codeList(Codes c) {
        if (c.answered.isEmpty() && c.codes.isEmpty()) return "unknown (no control unit answered)";
        TreeSet<String> s = new TreeSet<>();
        for (String k : c.codes.keySet()) s.add(k.split(" \\(")[0]);
        return (s.isEmpty() ? "none" : String.join(", ", s))
                + (c.notRead.isEmpty() ? "" : " (not read: " + String.join(", ", c.notRead) + ")");
    }

    private static void writeCodes(PrintWriter info, Codes c) {
        if (c.answered.isEmpty() && c.codes.isEmpty()) info.println("  no control unit answered (codes unknown)");
        else if (c.codes.isEmpty()) info.println("  none");
        for (Map.Entry<String, String> m : c.codes.entrySet()) info.println("  " + m.getKey() + " " + m.getValue());
        if (!c.notRead.isEmpty() && !(c.answered.isEmpty() && c.codes.isEmpty()))
            info.println("  not read (unknown): " + String.join(", ", c.notRead));
    }

    /**
     * Re-reads the codes and records real changes only. Each code list (stored, pending, permanent of
     * each unit) is compared only when that list answered; a list that was silent so far becomes the
     * baseline quietly the first time it answers. A list that looks different is read a second time
     * straight away, and only changes seen in both reads are recorded. So a dropped or garbled reply
     * cannot raise a false "new code" alarm.
     */
    private void checkCodes(List<String> units, Map<String, String> known, Set<String> knownLists) throws IOException {
        compareCodes(readCodes(car, units), known, knownLists, "");
    }

    /** when: "" during the trip, " (end of trip)" for the final read. */
    private void compareCodes(Codes first, Map<String, String> known, Set<String> knownLists, String when) throws IOException {
        Set<String> snap = new LinkedHashSet<>();          // saved after every alert is out, so no alert waits for it
        Set<String> changedUnits = new LinkedHashSet<>();
        Set<String> changedLists = new LinkedHashSet<>();
        for (String list : first.lists) {
            Map<String, String> now1 = first.ofList(list);
            if (!knownLists.contains(list)) {          // first answer from this list: it becomes the baseline
                knownLists.add(list);
                known.putAll(now1);
                // It could not be read before, so these codes may be old: say so, at a lower level than code_new.
                for (String k : new TreeSet<>(now1.keySet()))
                {
                    event(elapsed(), "code_first_read", (k + " " + now1.get(k)).trim() + when);
                    remember(k);
                }
                for (String k : now1.keySet()) if (k.startsWith("7E1 ")) snap.add("7E1");
                continue;
            }
            Map<String, String> before = new LinkedHashMap<>();
            for (Map.Entry<String, String> e : known.entrySet()) if (listOf(e.getKey()).equals(list)) before.put(e.getKey(), e.getValue());
            if (!now1.keySet().equals(before.keySet())) {
                changedLists.add(list);
                changedUnits.add(list.split(" ")[0]);
            }
        }
        for (String unit : changedUnits) {
            Codes second = readCodes(car, java.util.Collections.singletonList(unit));
            for (String list : changedLists) {
                if (!list.startsWith(unit + " ") || !second.lists.contains(list)) continue;   // confirm later
                Map<String, String> now1 = first.ofList(list), now2 = second.ofList(list);
                Map<String, String> before = new LinkedHashMap<>();
                for (Map.Entry<String, String> e : known.entrySet()) if (listOf(e.getKey()).equals(list)) before.put(e.getKey(), e.getValue());
                for (String k : new TreeSet<>(now1.keySet()))
                    if (!before.containsKey(k) && now2.containsKey(k)) {
                        known.put(k, now2.get(k));
                        event(elapsed(), "code_new", (k + " " + now2.get(k)).trim() + when);
                        remember(k);
                        if (k.matches("7E[01] .*")) snap.add(k.substring(0, 3));
                    }
                for (String k : new TreeSet<>(before.keySet()))
                    if (!now1.containsKey(k) && !now2.containsKey(k)) {
                        known.remove(k);
                        event(elapsed(), "code_gone", (k + " " + before.get(k)).trim() + when);
                    }
            }
        }
        for (String unit : snap) snapshot(unit);
    }

    /** Keeps a serious code for the home card and the next check, so it cannot be forgotten when it is gone again. k: "7E1 P0AA6 (own)". */
    private void remember(String k) {
        String[] p = k.split(" ");
        try {
            CarNotes.putCode(car.folder, p[0], p[1]);
        } catch (IOException e) {
            writeFailed = true;
        }
    }

    private double mectMax = -999, battMax = -999;

    private void rememberHeat() throws IOException {
        if (mectMax > EscHybrid.MECT_HOT)
            CarNotes.put(car.folder, "trip:mect", 3, String.format(Locale.ROOT, "The electronics coolant reached %.0f C on a recording: check the electronics coolant pump", mectMax),
                    Findings.HOT_DRIVE + " " + Findings.PUMP_CHECK + " " + Findings.RECALL_SHORT);
        if (battMax >= EscHybrid.BATT_VERY_HOT)
            CarNotes.put(car.folder, "trip:batt", 3, String.format(Locale.ROOT, "The hybrid battery reached %.0f C on a recording: fans or blocked air", battMax),
                    "Let it cool in the shade; then only to a garage, not in the hottest hours. " + Findings.AIR);
    }

    /** Saves the unit's freeze frame as events, right after a new code was seen. Read-only; a failure is only noted. */
    private void snapshot(String unit) {
        try {
            for (String l : Diag.freezeFrameRaw(car.elm, unit)) event(elapsed(), "freeze_frame", unit + ": " + l);
        } catch (IOException e) {
            event(elapsed(), "freeze_frame", unit + ": could not be read (" + e.getMessage() + ")");
        }
    }

    /** True if the sample has no value at all: the car did not answer. */
    private static boolean empty(Sample s) {
        boolean adapterOnly = s.hybrid.containsKey(EscHybrid.FROM_ADAPTER);      // the adapter still has power when the car is off
        for (Map.Entry<String, Double> e : s.values.entrySet())
            if (e.getValue() != null && !(adapterOnly && e.getKey().startsWith("12V battery"))) return false;
        return true;
    }

    /** Seconds without any answer before the trip slows down, and before it stops; slow check interval. */
    public int silentSlow = 60, silentStop = 300, silentCheckMs = 10000;
    /** Pause between samples in watch mode, milliseconds. */
    public int sampleSleepMs = 0;
    /** True in parked watch mode. */
    public boolean watch = false;

    /**
     * Parked watch: the car stands still and the app waits for a fault code to appear. Codes are re-read every 10 s, a sample is taken
     * about every 1.5 s more, and the recording survives a switched-off car for 30 minutes. Call before run().
     */
    public void setWatch() {
        watch = true;
        codeEvery = 10;
        silentStop = 1800;
        sampleSleepMs = 1500;
    }

    /** True when the trip stopped by itself because the car stopped answering (switched off). */
    public volatile boolean stoppedSilent = false;

    static String dur(int seconds) {
        return seconds >= 60 && seconds % 60 == 0 ? (seconds / 60) + (seconds == 60 ? " minute" : " minutes") : seconds + " s";
    }

    private void sleepUnlessStopped(long ms) {
        long end = System.nanoTime() + ms * 1_000_000L;
        while (!stop && System.nanoTime() < end) {
            try {
                Thread.sleep(100);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
            flushMarkers();
        }
    }

    private void flushMarkers() {
        Double mt;
        while ((mt = markerTimes.poll()) != null) {
            markers++;
            event(mt, "marker", "marker " + markers);
        }
    }

    /** Runs until stop() is called or the adapter is lost. Returns the trip's data file. */
    public File run(Out out) throws IOException {
        try {
            return record(out);
        } catch (IOException | RuntimeException e) {
            synchronized (this) {           // failed before or while starting: close the events file
                if (events != null) events.close();
            }
            if (!"stopped".equals(e.getMessage()) && e instanceof IOException
                    && !(e instanceof TripError) && !(e instanceof Elm327.BlockedRequest)) lostConnection = true;
            throw e;
        }
    }

    /** trip_<time>, or trip_<time>_2, _3 ... when that name is taken. Creates the events file. */
    public static File uniqueBase(File folder) throws IOException {
        folder.mkdirs();
        String name = "trip_" + Files.stamp();
        for (int n = 1; n < 1000; n++) {
            File b = new File(folder, n == 1 ? name : name + "_" + n);
            if (taken(b)) continue;
            if (new File(b.getPath() + "_events.csv").createNewFile()) return b;   // atomic: two trips never share
        }
        throw new TripError("Cannot choose a new trip file name in " + folder);
    }

    private static boolean taken(File base) {
        for (String suf : new String[]{"_data.csv", "_events.csv", "_raw.csv", "_info.txt"}) {
            File f = new File(base.getPath() + suf);
            if (f.exists() || java.nio.file.Files.isSymbolicLink(f.toPath())) return true;
        }
        return false;
    }

    /** Set when writing the events file failed (storage full). */
    private volatile boolean writeFailed = false;

    private void stopIfNotSaved(PrintWriter data, Files.RawRecorder raw) throws TripError {
        if (data.checkError() || raw.failed() || writeFailed) {
            String msg = "Phone storage is full or not writable: the trip cannot be saved. Free some space and start again.";
            event(elapsed(), "trip_error", msg);
            throw new TripError(msg);
        }
    }

    private File record(Out out) throws IOException {
        t0Nanos = System.nanoTime();          // MARK works from the first second, before the first sample
        Elm327 elm = car.elm;
        out.line(car.title());
        base = uniqueBase(car.folder);
        events = Files.writer(new File(base.getPath() + "_events.csv"), false);
        events.println("time_s,clock,type,detail");
        events.flush();
        if (!note.isEmpty()) event(0, "note", note);
        PrintWriter data = null;
        Files.RawRecorder raw = null;
        try {
            List<Integer> pids = new ArrayList<>();
            for (int p : Obd.supported01(elm, "7E0")) if (Obd.PIDS.containsKey(p) && p != Obd.WARMUPS && p != Obd.KM_SINCE_CLEAR) pids.add(p);
            List<EscHybrid.Item> hyb = car.isEscapeHybrid() ? EscHybrid.ITEMS : new ArrayList<>();
            List<String[]> extra = new ArrayList<>();
            if (everything) {
                Map<String, Car.Ecu> saved = car.loadEcus();
                if (saved == null) out.line(Out.WARN, "No saved control unit list; run Discover first to log everything.");
                else for (Car.Ecu e : saved.values())
                    for (String r : e.mode21) if (!EscHybrid.isEscapeHybridRequest(e.addr, r)) extra.add(new String[]{e.addr, r});
            }
            if (pids.isEmpty() && hyb.isEmpty() && extra.isEmpty()) {
                String msg = "The car did not list any live values, so there is nothing to record. "
                        + "Start the car (green car symbol, READY) or turn the key to RUN, and start the trip again.";
                event(elapsed(), "trip_error", msg);
                throw new TripError(msg);
            }
            out.line("Logging " + pids.size() + " standard values, " + hyb.size() + " hybrid values"
                    + (extra.isEmpty() ? "" : ", " + extra.size() + " extra raw data numbers"));

            File dataFile = new File(base.getPath() + "_data.csv");
            data = Files.writer(dataFile, false);
            List<Object> header = new ArrayList<>();
            header.add("time_s");
            header.add("clock");
            for (int p : pids) header.add(Obd.PIDS.get(p).name);
            for (EscHybrid.Item it : hyb) header.add(it.column());
            data.println(Files.csv(header.toArray()));
            data.flush();
            raw = new Files.RawRecorder(new File(base.getPath() + "_raw.csv"));
            elm.recorders.add(raw);
            stopIfNotSaved(data, raw);
            List<String> units = codeUnits(car);
            Codes start = readCodesTwice(car, units);
            Map<String, String> known = knownCodes;
            Set<String> knownLists = knownCodeLists;
            if (carriedLists.isEmpty()) {
                known.putAll(start.codes);
                knownLists.addAll(start.lists);
            } else {
                known.putAll(carriedCodes);
                knownLists.addAll(carriedLists);
            }
            try (PrintWriter info = Files.writer(new File(base.getPath() + "_info.txt"), false)) {
                info.println(car.title());
                info.println("Tool: Ford Tool app version " + Files.APP_VERSION);
                info.println("Started: " + Files.now());
                if (!note.isEmpty()) info.println("Note: " + note);
                info.println("Control units checked for codes: " + String.join(" ", units));
                info.println("Control units that answered: " + String.join(" ", start.answered));
                info.println("Codes at start:");
                writeCodes(info, start);
                if (info.checkError()) writeFailed = true;
            }
            out.line("Codes at start: " + codeList(start));
            if (!carriedLists.isEmpty()) compareCodes(start, known, knownLists, " (found after reconnecting)");
            if (car.isEscapeHybrid()) {
                List<String> noOwn = new ArrayList<>();
                for (String u : new String[]{"7E0", "7E1", "745"}) if (!elm.ownListRead.contains(u)) noOwn.add(u);
                if (!noOwn.isEmpty()) event(0.0, "own_list_missing", String.join(", ", noOwn) + " did not give Ford's own code list: hybrid codes may not be seen by this recording");
            }
            for (String k : start.codes.keySet()) remember(k);
            TreeSet<String> urgentAtStart = new TreeSet<>();
            for (String k : start.codes.keySet()) {
                String code = k.split(" ")[1];
                if (DtcDb.URGENT.equals(DtcDb.info(code, car.isEscapeHybrid()).level)) urgentAtStart.add(code);
            }
            if (!urgentAtStart.isEmpty())
                event(0.0, "urgent_at_start", String.join(", ", urgentAtStart)
                        + " found before the trip: these codes say the car should be checked before it is driven further. "
                        + (watch ? "Keep the car standing still." : "Recording a trip means driving it: only record with the car standing still, or have it towed."));
            if (codeEvery > 0) out.line("Fault codes are re-checked every " + codeEvery + " s; new ones are recorded.");

            double nextCodes = elapsed() + codeEvery;
            int n = 0;
            double silentSince = -1;        // when the car stopped answering, or -1
            boolean slow = false;
            try {
                while (!stop) {
                    double now = elapsed();
                    if (slow) {                    // car silent: one light check every 10 s until it answers again
                        elm.setEcu("7E0");
                        if (Elm327.startsWith(elm.query("0100", 3000), 0x41, 0x00)) {
                            slow = false;
                            silentSince = -1;
                            event(elapsed(), "car_back", "the car answers again; recording at the normal rate");
                            continue;
                        }
                        if (elapsed() - silentSince >= silentStop) {
                            stoppedSilent = true;
                            event(elapsed(), "car_off_stop", "the car did not answer for " + dur(silentStop)
                                    + " (switched off?); recording stopped");
                            break;
                        }
                        flushMarkers();
                        sleepUnlessStopped(silentCheckMs);
                        continue;
                    }
                    elm.setEcu("7E0");
                    Sample s = new Sample();
                    s.t = now;
                    List<Object> row = new ArrayList<>();
                    row.add(String.format(Locale.ROOT, "%.2f", now));
                    row.add(Files.clock());
                    for (int p : pids) {
                        Double v = Obd.readPid(elm, p);
                        s.values.put(Obd.PIDS.get(p).name, v);
                        row.add(Files.num(v, 3));
                    }
                    if (!hyb.isEmpty()) {
                        s.hybrid = EscHybrid.read(elm);
                        for (EscHybrid.Item it : hyb) {
                            Double v = s.hybrid.get(it.key);
                            s.values.put(it.column(), v);
                            row.add(Files.num(v, 3));
                        }
                        if (s.hybrid.get("mect") != null) mectMax = Math.max(mectMax, s.hybrid.get("mect"));
                        double bt = EscHybrid.battTempMax(s.hybrid);
                        if (!Double.isNaN(bt)) battMax = Math.max(battMax, bt);
                        s.blockGap = s.hybrid.get("mod_delta");     // module voltage difference, as the battery computer reports it
                    }
                    for (String[] e : extra) {
                        elm.setEcu(e[0]);
                        elm.query(e[1]);
                    }
                    data.println(Files.csv(row.toArray()));
                    data.flush();
                    stopIfNotSaved(data, raw);
                    s.n = ++n;
                    if (listener != null) listener.onSample(s);
                    flushMarkers();
                    if (empty(s)) {
                        if (silentSince < 0) silentSince = now;
                        else if (elapsed() - silentSince >= silentSlow) {
                            slow = true;
                            event(elapsed(), "car_silent", "the car stopped answering (switched off?); checking every "
                                    + dur(Math.max(1, silentCheckMs / 1000)) + ", recording stops after " + dur(silentStop)
                                    + " without an answer");
                            continue;
                        }
                    } else silentSince = -1;
                    if (codeEvery > 0 && silentSince < 0 && elapsed() >= nextCodes) {
                        checkCodes(units, known, knownLists);
                        nextCodes = elapsed() + codeEvery;
                    }
                    if (sampleSleepMs > 0 && !stop) sleepUnlessStopped(sampleSleepMs);
                }
            } catch (TripError e) {
                throw e;
            } catch (IOException e) {
                if (!"stopped".equals(e.getMessage())) {
                    lostConnection = true;
                    event(elapsed(), "error", "lost connection to the adapter: " + e.getMessage());
                }
            } finally {
                flushMarkers();
                data.close();
            }
            rememberHeat();
            Codes end = null;
            String endNote = null;
            if (lostConnection) endNote = "(could not read codes at end: connection lost)";
            else if (stop && !elm.lastAnswered())
                endNote = "(not read: the adapter was not answering when the trip was stopped)";
            else {
                elm.cancelled = false;          // the trip is over: the final read may run after Stop
                int limit = elm.noPromptLimit;
                if (stop) elm.noPromptLimit = 1;   // after Stop, give up on the first unanswered request
                try {
                    end = readCodesTwice(car, units);
                    compareCodes(end, known, knownLists, " (end of trip)");
                } catch (IOException e) {
                    endNote = "(could not read codes at end)";
                } finally {
                    elm.noPromptLimit = limit;
                }
            }
            try (PrintWriter info = Files.writer(new File(base.getPath() + "_info.txt"), true)) {
                info.println("Ended: " + Files.now());
                info.println("Samples: " + n);
                info.println("Markers: " + markers);
                info.println("Codes at end:");
                if (end != null) writeCodes(info, end);
                if (end != null) {                // a list read at the start but not now is unknown, never "gone" or "none"
                    List<String> missing = new ArrayList<>(knownLists);
                    missing.removeAll(end.lists);
                    if (!missing.isEmpty()) info.println("  NOT READ at the end (unknown): " + String.join(", ", missing));
                }
                if (end == null) info.println("  " + endNote);
                if (info.checkError()) writeFailed = true;
            }
            out.line("Codes at end: " + (end != null ? codeList(end) : endNote));
            if (writeFailed || raw.failed())
                out.line(Out.URGENT, "Some trip files could not be written (phone storage full?).");
            else out.line(Out.GOOD, "Saved " + n + " samples and " + markers + " marker(s).");
            return dataFile;
        } finally {
            if (raw != null) {                  // always detach and close, also when the start fails
                elm.recorders.remove(raw);
                raw.close();
            }
            if (data != null) data.close();
            synchronized (this) {
                events.close();
            }
        }
    }
}
