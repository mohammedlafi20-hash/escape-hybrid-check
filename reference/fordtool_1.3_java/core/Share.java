package com.fordtool.escape.core;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/** Packs a trip, its summary, recent session output and the last full read into one zip. */
public final class Share {
    private Share() {
    }

    public static final int SESSIONS_TO_SHARE = 20;

    private static String rel(File root, File f) {
        return root.toURI().relativize(f.toURI()).getPath();
    }

    /**
     * @param trip a trip's data file, or null for the newest trip
     * @param everything include every saved file
     * @return the zip file, or null if there is nothing to share
     */
    public static File build(File root, File trip, boolean everything, String deviceInfo) throws IOException {
        List<File> files = new ArrayList<>();
        File trip0 = trip;
        if (trip0 == null) {
            List<File> trips = Report.trips(root);
            trip0 = trips.isEmpty() ? null : trips.get(0);
        }
        if (everything) {
            for (File f : Files.listRecursive(root))
                if (!f.getName().endsWith(".zip") && !files.contains(f)) files.add(f);
        } else {
            File carFolder = root;
            if (trip0 != null) {
                String base = trip0.getPath().replace("_data.csv", "");
                for (String suf : new String[]{"_data.csv", "_raw.csv", "_info.txt", "_events.csv"}) {
                    File f = new File(base + suf);
                    if (f.exists()) files.add(f);
                }
                carFolder = trip0.getParentFile();
            }
            File units = new File(carFolder, "control_units.txt");
            if (units.exists()) files.add(units);
            File lastRead = null;
            for (File f : Files.listRecursive(carFolder))
                if (f.getName().matches("readall_\\d{8}_\\d{6}\\.txt")
                        && (lastRead == null || f.getName().compareTo(lastRead.getName()) > 0)) lastRead = f;
            if (lastRead != null) {
                files.add(lastRead);
                File rr = new File(lastRead.getPath().replace(".txt", "_raw.csv"));
                if (rr.exists()) files.add(rr);
            }
            File[] sessions = new File(root, "sessions").listFiles(File::isDirectory);
            if (sessions != null) {
                Arrays.sort(sessions, (a, b) -> a.getName().compareTo(b.getName()));
                for (int i = Math.max(0, sessions.length - SESSIONS_TO_SHARE); i < sessions.length; i++)
                    for (String n : new String[]{"output.txt", "raw.csv"}) {
                        File f = new File(sessions[i], n);
                        if (f.exists()) files.add(f);
                    }
            }
        }
        if (files.isEmpty()) return null;

        String summary = null;
        if (trip0 != null && trip0.exists()) {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            PrintStream ps = new PrintStream(bos, true, "UTF-8");
            try {
                Report.write(trip0, (style, text) -> ps.println(text));
            } catch (IOException e) {
                ps.println("(could not summarize the trip: " + e.getMessage() + ")");
            }
            summary = bos.toString("UTF-8");
        }
        StringBuilder manifest = new StringBuilder();
        manifest.append("Ford Tool app version ").append(Files.APP_VERSION).append('\n');
        manifest.append("Created: ").append(Files.now()).append('\n');
        manifest.append("Device: ").append(deviceInfo).append('\n');
        manifest.append("Trip: ").append(trip0 != null ? rel(root, trip0) : "none").append("\n\nFiles:\n");
        for (File f : files) manifest.append("  ").append(rel(root, f)).append('\n');

        File dir = new File(root, "shares");
        dir.mkdirs();
        File zip = new File(dir, "share_" + Files.stamp() + ".zip");
        for (int n = 2; zip.exists(); n++) zip = new File(dir, "share_" + Files.stamp() + "_" + n + ".zip");
        try (ZipOutputStream z = new ZipOutputStream(new FileOutputStream(zip))) {
            byte[] buf = new byte[16384];
            for (File f : files) {
                if (f.getParentFile().getName().equals("shares")) continue;
                z.putNextEntry(new ZipEntry(rel(root, f)));
                try (InputStream in = new FileInputStream(f)) {
                    int n;
                    while ((n = in.read(buf)) > 0) z.write(buf, 0, n);
                }
                z.closeEntry();
            }
            if (summary != null) {
                z.putNextEntry(new ZipEntry("trip_summary.txt"));
                z.write(summary.getBytes(StandardCharsets.UTF_8));
                z.closeEntry();
            }
            z.putNextEntry(new ZipEntry("manifest.txt"));
            z.write(manifest.toString().getBytes(StandardCharsets.UTF_8));
            z.closeEntry();
        }
        return zip;
    }
}
