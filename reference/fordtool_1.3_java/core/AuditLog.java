package com.fordtool.escape.core;

import java.io.File;
import java.io.IOException;
import java.io.PrintWriter;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * Append-only record of everything Mechanic mode did to the car: what it meant to send, what the unit
 * answered and which codes were erased. One file per car folder (audit_log.txt), included when data is
 * shared. The app never rewrites or deletes it.
 *
 * Line format: time | app version | VIN | event | unit | request | reply | codes before | codes after | note
 * Events: INTENT (written BEFORE the request is sent), RESULT, BLOCKED, SNAPSHOT.
 * Note: this log only shows what THIS app did. It cannot show clearing done with another tool.
 */
public final class AuditLog {
    private AuditLog() {
    }

    public static final String FILE = "audit_log.txt";

    public static File file(File carFolder) {
        return new File(carFolder, FILE);
    }

    /** Adds one line. Throws if the line could not be written (callers must then not send the request). */
    public static synchronized void append(File carFolder, String vin, String event, String unit, String request,
                                           String reply, String before, String after, String note) throws IOException {
        File f = file(carFolder);
        boolean fresh = !f.exists() || f.length() == 0;
        PrintWriter w = Files.writer(f, true);
        try {
            if (fresh) w.println("# Ford Tool audit log: time | app | VIN | event | unit | request | reply | codes before | "
                    + "codes after | note   (this file only lists what THIS app did)");
            w.println(clean(Files.now()) + " | " + clean(Files.APP_VERSION) + " | " + clean(vin == null ? "no VIN" : vin)
                    + " | " + event + " | " + clean(unit) + " | " + clean(request) + " | " + clean(reply) + " | "
                    + clean(before) + " | " + clean(after) + " | " + clean(note));
            w.flush();
            if (w.checkError()) throw new IOException("the audit log could not be written (storage full or not writable)");
        } finally {
            w.close();
        }
    }

    private static String clean(String s) {
        if (s == null) return "";
        return s.replace('|', '/').replace('\n', ' ').replace('\r', ' ');
    }

    public static List<String> lines(File carFolder) {
        List<String> out = new ArrayList<>();
        File f = file(carFolder);
        if (!f.exists()) return out;
        try (java.io.BufferedReader r = new java.io.BufferedReader(new java.io.InputStreamReader(
                new java.io.FileInputStream(f), StandardCharsets.UTF_8))) {
            String l;
            while ((l = r.readLine()) != null) if (!l.isEmpty()) out.add(l);
        } catch (IOException e) {
            // unreadable: treated as empty
        }
        return out;
    }

    /** The request went out but nobody knows what the unit did with it: it counts as "possibly cleared". */
    private static boolean unknown(String note) {
        return note.startsWith("UNKNOWN") || note.startsWith("NO ANSWER") || note.startsWith("UNCLEAR");
    }

    /**
     * Time of the newest clear this app made and the units cleared in the same session (accepted
     * within two minutes of it), or null if it never cleared anything.
     */
    public static String[] lastClear(File carFolder) {
        java.text.SimpleDateFormat fmt = new java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", java.util.Locale.ROOT);
        List<long[]> times = new ArrayList<>();
        List<String[]> rows = new ArrayList<>();
        for (String l : lines(carFolder)) {
            if (l.startsWith("#")) continue;
            String[] p = l.split(" \\| ", -1);
            if (p.length < 10 || !p[3].equals("RESULT") || !(p[9].startsWith("ACCEPTED") || unknown(p[9]))) continue;
            try {
                times.add(new long[]{fmt.parse(p[0]).getTime()});
                rows.add(p);
            } catch (java.text.ParseException e) {
                // a damaged line is skipped
            }
        }
        if (rows.isEmpty()) return null;
        long newest = 0;
        String newestText = rows.get(0)[0];
        for (int i = 0; i < rows.size(); i++)
            if (times.get(i)[0] >= newest) {
                newest = times.get(i)[0];
                newestText = rows.get(i)[0];
            }
        List<String> units = new ArrayList<>();
        for (int i = 0; i < rows.size(); i++)
            if (newest - times.get(i)[0] <= 120_000L && !units.contains(rows.get(i)[4])) units.add(rows.get(i)[4]);
        boolean sure = false;
        for (int i = 0; i < rows.size(); i++) if (newest - times.get(i)[0] <= 120_000L && rows.get(i)[9].startsWith("ACCEPTED")) sure = true;
        return new String[]{newestText, String.join(", ", units), sure ? "" : "unknown"};
    }

    /**
     * Units whose clear request was ACCEPTED after an INTENT line that names this snapshot file
     * (so the after-repair check compares only the units that were really cleared).
     */
    public static java.util.Set<String> clearedUnits(File carFolder, String snapshotName) {
        if (snapshotName == null) return new java.util.LinkedHashSet<>();
        java.util.Set<String> pending = new java.util.LinkedHashSet<>(), done = new java.util.LinkedHashSet<>();
        for (String l : lines(carFolder)) {
            if (l.startsWith("#")) continue;
            String[] p = l.split(" \\| ", -1);
            if (p.length < 10) continue;
            if (p[3].equals("INTENT") && p[9].contains(snapshotName)) pending.add(p[4]);
            else if (p[3].equals("RESULT") && (p[9].startsWith("ACCEPTED") || unknown(p[9])) && pending.contains(p[4])) done.add(p[4]);
        }
        return done;
    }
}
