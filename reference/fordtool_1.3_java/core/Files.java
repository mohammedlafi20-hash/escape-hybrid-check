package com.fordtool.escape.core;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStreamWriter;
import java.io.PrintWriter;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/** Folder layout, time stamps, CSV writing, raw reply recording and saved session output. */
public final class Files {
    private Files() {
    }

    public static final String APP_VERSION = "1.3 (2026-12-23)";

    /**
     * Build switch for Mechanic mode (clearing codes). Set to false and rebuild to get an app that can
     * never leave read-only mode: WriteGate then refuses to unlock and the screens are not shown.
     */
    public static final boolean MECHANIC_ENABLED = true;

    public static String stamp() {
        return new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.ROOT).format(new Date());
    }

    public static String clock() {
        return new SimpleDateFormat("HH:mm:ss", Locale.ROOT).format(new Date());
    }

    public static String now() {
        return new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.ROOT).format(new Date());
    }

    public static PrintWriter writer(File f, boolean append) throws IOException {
        f.getParentFile().mkdirs();
        return new PrintWriter(new OutputStreamWriter(new FileOutputStream(f, append), StandardCharsets.UTF_8));
    }

    public static String csv(Object... cells) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < cells.length; i++) {
            if (i > 0) sb.append(',');
            String s = cells[i] == null ? "" : cells[i].toString();
            if (s.contains(",") || s.contains("\"") || s.contains("\n"))
                s = "\"" + s.replace("\"", "\"\"") + "\"";
            sb.append(s);
        }
        return sb.toString();
    }

    /**
     * The exact value of a double rounded half-to-even, for printing with %.Nf. This prints the same
     * digits as the Python tool (15.995 -> 15.99, 18.5 -> 18), whatever Java's own rounding does.
     */
    public static java.math.BigDecimal r(double v, int decimals) {
        if (Double.isNaN(v) || Double.isInfinite(v)) return java.math.BigDecimal.ZERO;
        return new java.math.BigDecimal(v).setScale(decimals, java.math.RoundingMode.HALF_EVEN);
    }

    /** A CSV cell: rounded half-to-even like the Python tool (0.0625 -> 0.062), trailing zeros dropped. */
    public static String num(Double v, int decimals) {
        if (v == null) return "";
        if (Double.isNaN(v) || Double.isInfinite(v)) return "";
        String t = r(v, decimals).toPlainString();
        if (t.contains(".")) t = t.replaceAll("\\.?0+$", "");
        return t.equals("-0") ? "0" : t;
    }

    /** Saves every request and reply to a CSV file. */
    public static final class RawRecorder implements Elm327.Recorder, AutoCloseable {
        private final PrintWriter w;
        private final long t0 = System.currentTimeMillis();

        public RawRecorder(File f) throws IOException {
            w = writer(f, false);
            w.println("time,control_unit,request,reply_hex");
            w.flush();
        }

        @Override
        public synchronized void record(String ecu, String req, byte[] r) {
            w.println(csv(String.format(Locale.ROOT, "%.2f", (System.currentTimeMillis() - t0) / 1000.0),
                    ecu, req, Elm327.hex(r, false)));
            w.flush();
        }

        /** True if a write failed (storage full or not writable). */
        public synchronized boolean failed() {
            return w.checkError();
        }

        @Override
        public synchronized void close() {
            w.close();
        }
    }

    /** One saved run of a command: sessions/<time>_<command>/output.txt and raw.csv. */
    public static final class Session implements AutoCloseable {
        public final File folder;
        private final PrintWriter out;
        private RawRecorder raw;
        private Elm327 elm;

        public Session(File root, String command) throws IOException {
            File dir = new File(root, "sessions");
            dir.mkdirs();
            String name = stamp() + "_" + command;
            File f = new File(dir, name);
            for (int n = 2; !f.mkdir(); n++) {      // two runs in the same second get their own folders
                if (n > 999) throw new IOException("Cannot create a session folder in " + dir);
                f = new File(dir, name + "_" + n);
            }
            folder = f;
            out = writer(new File(folder, "output.txt"), false);
            out.println("# Ford Tool app version " + APP_VERSION + " | " + now() + " | command: " + command);
            out.println();
            out.flush();
        }

        public void recordRaw(Elm327 elm) throws IOException {
            this.elm = elm;
            raw = new RawRecorder(new File(folder, "raw.csv"));
            elm.recorders.add(raw);
        }

        public Out out() {
            return (style, text) -> {
                synchronized (out) {
                    out.println(text);
                    out.flush();
                }
            };
        }

        public void error(Throwable t) {
            synchronized (out) {
                out.println();
                out.println("ERROR: " + t);
                t.printStackTrace(out);
                out.flush();
            }
        }

        @Override
        public void close() {
            if (raw != null) {
                if (elm != null) elm.recorders.remove(raw);
                raw.close();
            }
            out.close();
        }
    }

    public static List<File> listRecursive(File dir) {
        List<File> out = new ArrayList<>();
        File[] kids = dir.listFiles();
        if (kids == null) return out;
        for (File k : kids) {
            if (k.isDirectory()) out.addAll(listRecursive(k));
            else out.add(k);
        }
        return out;
    }
}
