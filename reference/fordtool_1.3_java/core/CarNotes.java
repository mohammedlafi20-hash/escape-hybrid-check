package com.fordtool.escape.core;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.PrintWriter;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;

/**
 * What must not be forgotten between two checks of the same car: what the driver saw (warning lights, a crash, a new 12V battery) and
 * serious results of guided tests and recordings. Without it a failed test or a code caught on a drive was gone at the next check and
 * the home card turned green again. Kept in the car's folder until the user dismisses it after a repair.
 */
public final class CarNotes {
    static final String FILE = "car_notes.txt";
    /** What the driver answered: hybrid warning or sudden stop, brake light or strange pedal, 12V battery changed, crash or body repair. */
    public static final int STOP = 1, BRAKE = 2, BATT12 = 4, CRASH = 8;
    public static final int[] FLAGS = {STOP, BRAKE, BATT12, CRASH};
    public static final String[] QUESTIONS = {
            "'Stop safely now', the red triangle, or a sudden loss of power",
            "The red BRAKE light, or a brake pedal that feels soft, hard or different",
            "The small 12V battery was replaced or disconnected in the last weeks",
            "The trouble started after a crash, a hard bump or a body repair"};

    public static final class Note {
        public final String key, when, title, advice;
        public final int level;
        final long ms;

        Note(String key, long ms, int level, String title, String advice) {
            this.key = key;
            this.ms = ms;
            this.when = new SimpleDateFormat("d MMM HH:mm", Locale.ENGLISH).format(new Date(ms));
            this.level = level;
            this.title = title;
            this.advice = advice;
        }
    }

    public boolean asked;
    public int seen;
    public long askedAt;
    public final Map<String, Note> notes = new LinkedHashMap<>();

    public boolean has(int flag) {
        return (seen & flag) != 0;
    }

    /** Highest drive level among the remembered results (0 = none). */
    public int level() {
        int m = 0;
        for (Note n : notes.values()) m = Math.max(m, n.level);
        return m;
    }

    private static String clean(String s) {
        return s == null ? "" : s.replace('|', '/').replace('\n', ' ').replace('\r', ' ').trim();
    }

    /** Never fails: an unreadable file or line counts as nothing remembered. */
    public static synchronized CarNotes load(File folder) {
        CarNotes c = new CarNotes();
        File f = folder == null ? null : new File(folder, FILE);
        if (f == null || !f.exists()) return c;
        boolean unknown = "unknown_vehicle".equals(folder.getName());     // shared by every car without a VIN: do not carry it over for long
        try (BufferedReader r = new BufferedReader(new InputStreamReader(new FileInputStream(f), StandardCharsets.UTF_8))) {
            String l;
            while ((l = r.readLine()) != null) {
                String[] p = l.split("\\|", -1);
                try {
                    long ms = Long.parseLong(p[1]);
                    if (unknown && System.currentTimeMillis() - ms > 12 * 3600_000L) continue;
                    if (p[0].equals("SEEN")) {
                        c.asked = true;
                        c.askedAt = ms;
                        c.seen = Integer.parseInt(p[2]);
                    } else if (p[0].equals("NOTE")) c.notes.put(p[2], new Note(p[2], ms, Integer.parseInt(p[3]), p[4], p[5]));
                } catch (RuntimeException e) {
                    // a damaged line is skipped
                }
            }
        } catch (IOException e) {
            // unreadable: nothing remembered
        }
        return c;
    }

    private void save(File folder) throws IOException {
        try (PrintWriter w = Files.writer(new File(folder, FILE), false)) {
            if (asked) w.println("SEEN|" + askedAt + "|" + seen);
            for (Note n : notes.values()) w.println("NOTE|" + n.ms + "|" + n.key + "|" + n.level + "|" + n.title + "|" + n.advice);
            if (w.checkError()) throw new IOException("the notes could not be saved (storage full?)");
        }
    }

    public static synchronized void setSeen(File folder, int flags) throws IOException {
        CarNotes c = load(folder);
        c.asked = true;
        c.askedAt = System.currentTimeMillis();
        c.seen = flags;
        c.save(folder);
    }

    public static synchronized void put(File folder, String key, int level, String title, String advice) throws IOException {
        CarNotes c = load(folder);
        c.notes.put(clean(key), new Note(clean(key), System.currentTimeMillis(), level, clean(title), clean(advice)));
        c.save(folder);
    }

    public static synchronized void remove(File folder, String key) throws IOException {
        CarNotes c = load(folder);
        if (c.notes.remove(clean(key)) != null) c.save(folder);
    }

    /** After a repair: forgets the remembered results and what the driver saw. */
    public static synchronized void dismiss(File folder) throws IOException {
        new CarNotes().save(folder);
    }

    /** Remembers a code caught during a recording, with the drive level of its own explanation. Mild codes are not kept. */
    static void putCode(File folder, String unit, String code) throws IOException {
        DtcExplain.Info ex = DtcExplain.get(code);
        int level = ex != null ? ex.driveLevel : DtcDb.URGENT.equals(DtcDb.info(code, true).level) ? 3 : 0;
        if (level < 2 || code.equals("P1000")) return;
        put(folder, "code:" + code, level, code + " was caught on a recording: " + (ex != null ? ex.title : DtcDb.info(code, true).text),
                (ex != null ? ex.driveText + (ex.safety.isEmpty() ? "" : " " + ex.safety) + " Tell the mechanic: " + ex.tell : "Show the recording to a mechanic.")
                        + " (Unit " + unit + "; it may come and go.)");
    }

    /** Lines for the mechanic: what the driver saw and what earlier tests and recordings found. */
    public void lines(Out out) {
        for (int i = 0; i < FLAGS.length; i++) if (has(FLAGS[i])) out.line("The driver reports: " + QUESTIONS[i] + ".");
        for (Note n : notes.values()) out.line("Found by this app on " + n.when + ": " + n.title);
    }
}
