package com.fordtool.escape.core;

import java.io.BufferedReader;
import java.io.Closeable;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Summary of a recorded trip: min / average / max, events with readings, and warnings.
 * The trip file is read in one streaming pass, so long trips need little memory.
 */
public final class Report {
    private Report() {
    }

    /** Reads CSV records one at a time; quoted cells may contain commas, quotes and line breaks. */
    public static final class CsvReader implements Closeable {
        private final BufferedReader r;

        public CsvReader(File f) throws IOException {
            r = new BufferedReader(new InputStreamReader(new FileInputStream(f), StandardCharsets.UTF_8));
        }

        /** The next record, or null at the end of the file. */
        public List<String> next() throws IOException {
            String line = r.readLine();
            while (line != null && line.isEmpty()) line = r.readLine();
            if (line == null) return null;
            List<String> out = new ArrayList<>();
            StringBuilder cur = new StringBuilder();
            boolean q = false;
            while (true) {
                for (int i = 0; i < line.length(); i++) {
                    char c = line.charAt(i);
                    if (q) {
                        if (c == '"' && i + 1 < line.length() && line.charAt(i + 1) == '"') {
                            cur.append('"');
                            i++;
                        } else if (c == '"') q = false;
                        else cur.append(c);
                    } else if (c == '"') q = true;
                    else if (c == ',') {
                        out.add(cur.toString());
                        cur.setLength(0);
                    } else cur.append(c);
                }
                if (!q) break;
                String more = r.readLine();          // a quoted cell continues on the next line
                if (more == null) break;
                cur.append('\n');
                line = more;
            }
            out.add(cur.toString());
            return out;
        }

        @Override
        public void close() throws IOException {
            r.close();
        }
    }

    /** Reads a whole (small) CSV file into rows of column -> text. */
    public static List<Map<String, String>> readCsv(File f) throws IOException {
        List<Map<String, String>> rows = new ArrayList<>();
        try (CsvReader cr = new CsvReader(f)) {
            List<String> head = cr.next();
            if (head == null) return rows;
            if (!head.isEmpty() && head.get(0) != null && head.get(0).startsWith("\uFEFF"))
                head.set(0, head.get(0).substring(1));          // a spreadsheet program added a byte-order mark
            List<String> cells;
            while ((cells = cr.next()) != null) rows.add(toRow(head, cells));
        }
        return rows;
    }

    static Map<String, String> toRow(List<String> head, List<String> cells) {
        Map<String, String> row = new LinkedHashMap<>();
        for (int i = 0; i < head.size(); i++) row.put(head.get(i), i < cells.size() ? cells.get(i) : "");
        return row;
    }

    static List<String> split(String line) {
        List<String> out = new ArrayList<>();
        StringBuilder cur = new StringBuilder();
        boolean q = false;
        for (int i = 0; i < line.length(); i++) {
            char c = line.charAt(i);
            if (q) {
                if (c == '"' && i + 1 < line.length() && line.charAt(i + 1) == '"') {
                    cur.append('"');
                    i++;
                } else if (c == '"') q = false;
                else cur.append(c);
            } else if (c == '"') q = true;
            else if (c == ',') {
                out.add(cur.toString());
                cur.setLength(0);
            } else cur.append(c);
        }
        out.add(cur.toString());
        return out;
    }

    static Double num(String s) {
        if (s == null || s.isEmpty()) return null;
        try {
            double d = Double.parseDouble(s.trim());
            return Double.isNaN(d) || Double.isInfinite(d) ? null : d;   // NaN / Infinity cells are not readings
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static String f(String fmt, Object... a) {
        return String.format(Locale.ROOT, fmt, a);
    }

    static final String[] KEY_COLUMNS = {"Vehicle speed", "Engine RPM", "Coolant temp", "Control module voltage",
            "Battery charge (state of charge) (%)", "Hybrid battery voltage (V)", "Battery module voltage difference (V)",
            "Battery temperature (C)", "Motor electronics coolant temp (C)", "12V battery voltage (V)"};

    /** The main readings of one sample. */
    public static String valuesOf(Map<String, String> row) {
        List<String> parts = new ArrayList<>();
        for (String c : KEY_COLUMNS) {
            Double v = num(row.get(c));
            if (v != null) parts.add(c.split(" \\(")[0] + " " + Files.num(v, 3));
        }
        double lo = 1e9, hi = -1e9;
        int cnt = 0;
        for (Map.Entry<String, String> e : row.entrySet())
            if (e.getKey().startsWith("Block") && e.getKey().contains("voltage")) {
                Double v = num(e.getValue());
                if (v != null) {
                    lo = Math.min(lo, v);
                    hi = Math.max(hi, v);
                    cnt++;
                }
            }
        if (cnt > 1) parts.add(f("block gap %.2f V", Files.r(hi - lo, 2)));
        return String.join(", ", parts);
    }

    /** The main readings from the sample closest to time t. */
    public static String valuesNear(List<Map<String, String>> rows, double t) {
        if (rows.isEmpty()) return "";
        Map<String, String> best = rows.get(0);
        double bestD = 1e18;
        for (Map<String, String> r : rows) {
            Double rt = num(r.get("time_s"));
            double d = Math.abs((rt == null ? 0 : rt) - t);
            if (d < bestD) {
                bestD = d;
                best = r;
            }
        }
        return valuesOf(best);
    }

    private static boolean wantsValues(String type) {
        return "marker".equals(type) || "code_new".equals(type) || "code_gone".equals(type) || "code_first_read".equals(type);
    }

    public static void write(File dataFile, Out out) throws IOException {
        String basePath = dataFile.getPath().replace("_data.csv", "");
        File info = new File(basePath + "_info.txt");
        if (info.exists()) {
            try (BufferedReader r = new BufferedReader(new InputStreamReader(new FileInputStream(info), StandardCharsets.UTF_8))) {
                String l;
                while ((l = r.readLine()) != null) out.line(Out.DIM, l);
            }
            out.line("");
        }
        File ev = new File(basePath + "_events.csv");
        List<Map<String, String>> events = ev.exists() ? readCsv(ev) : null;
        int ne = events == null ? 0 : events.size();
        double[] evT = new double[ne], bestD = new double[ne];
        List<List<String>> evBest = new ArrayList<>();
        for (int i = 0; i < ne; i++) evBest.add(null);
        for (int i = 0; i < ne; i++) {
            Double t = num(events.get(i).get("time_s"));
            evT[i] = t == null ? 0 : t;
            bestD[i] = 1e18;
        }

        // ---- one streaming pass over the trip ----
        List<String> head;
        int rows = 0;
        Double last = null;
        double[] lo, hi, sum, comp;
        int[] cnt;
        List<Integer> blockIdx = new ArrayList<>();
        double worstGap = 0;
        Double worstT = null;
        Map<String, Integer> lowest = new LinkedHashMap<>();
        int blockRows = 0;
        // engine-running figures: rows with the engine turning (engine-off rows would dilute fuel trims)
        int rpmIdx = -1, speedIdx = -1, ltftIdx = -1, stftIdx = -1, auxIdx = -1, ctrlIdx = -1;
        int engRows = 0, moveRows = 0, auxRows = 0;
        double ltftSum = 0, stftSum = 0, auxSum = 0;
        int ltftN = 0, stftN = 0;
        try (CsvReader cr = new CsvReader(dataFile)) {
            head = cr.next();
            if (head == null) {
                out.line("The trip file has no data.");
                return;
            }
            if (!head.isEmpty() && head.get(0) != null && head.get(0).startsWith("\uFEFF"))
                head.set(0, head.get(0).substring(1));          // a spreadsheet program added a byte-order mark
            int nc = head.size();
            lo = new double[nc];
            hi = new double[nc];
            sum = new double[nc];
            comp = new double[nc];
            cnt = new int[nc];
            for (int i = 0; i < nc; i++) {
                lo[i] = 1e18;
                hi[i] = -1e18;
                if (head.get(i).startsWith("Block") && head.get(i).contains("voltage")) blockIdx.add(i);
            }
            int tIdx = head.indexOf("time_s");
            rpmIdx = head.indexOf("Engine RPM");
            speedIdx = head.indexOf("Vehicle speed");
            ltftIdx = head.indexOf("Long fuel trim B1");
            stftIdx = head.indexOf("Short fuel trim B1");
            auxIdx = head.indexOf("12V battery voltage (V)");
            ctrlIdx = head.indexOf("Control module voltage");
            List<String> cells;
            while ((cells = cr.next()) != null) {
                rows++;
                Double t = tIdx >= 0 && tIdx < cells.size() ? num(cells.get(tIdx)) : null;
                if (t != null) last = t;
                for (int i = 0; i < nc && i < cells.size(); i++) {
                    if (head.get(i).equals("time_s") || head.get(i).equals("clock")) continue;
                    Double v = num(cells.get(i));
                    if (v == null) continue;
                    lo[i] = Math.min(lo[i], v);
                    hi[i] = Math.max(hi[i], v);
                    // compensated (Neumaier) sum, the same as the Python tool: averages print the same digits
                    double tt = sum[i] + v;
                    if (Math.abs(sum[i]) >= Math.abs(v)) comp[i] += (sum[i] - tt) + v;
                    else comp[i] += (v - tt) + sum[i];
                    sum[i] = tt;
                    cnt[i]++;
                }
                Double rpm = rpmIdx >= 0 && rpmIdx < cells.size() ? num(cells.get(rpmIdx)) : null;
                Double spd = speedIdx >= 0 && speedIdx < cells.size() ? num(cells.get(speedIdx)) : null;
                boolean engineOn = rpm != null && rpm > 0;
                if (engineOn) {
                    engRows++;
                    Double x = ltftIdx >= 0 && ltftIdx < cells.size() ? num(cells.get(ltftIdx)) : null;
                    if (x != null) { ltftSum += x; ltftN++; }
                    x = stftIdx >= 0 && stftIdx < cells.size() ? num(cells.get(stftIdx)) : null;
                    if (x != null) { stftSum += x; stftN++; }
                }
                if (engineOn || (spd != null && spd > 0)) {     // the car is clearly running: the 12V should be charging
                    int ai = auxIdx >= 0 ? auxIdx : ctrlIdx;
                    Double x = ai >= 0 && ai < cells.size() ? num(cells.get(ai)) : null;
                    if (x != null) { moveRows++; auxSum += x; }
                }
                String loCol = null;
                double bl = 1e9, bh = -1e9;
                int bc = 0;
                for (int i : blockIdx) {
                    Double v = i < cells.size() ? num(cells.get(i)) : null;
                    if (v == null) continue;
                    bc++;
                    if (v < bl) {
                        bl = v;
                        loCol = head.get(i);
                    }
                    bh = Math.max(bh, v);
                }
                if (bc >= 2) {
                    blockRows++;
                    if (bh - bl > 0.005) lowest.merge(loCol, 1, Integer::sum);   // equal blocks: nobody is lowest
                    if (bh - bl > worstGap) {
                        worstGap = bh - bl;
                        worstT = t;
                    }
                }
                for (int i = 0; i < ne; i++) {
                    if (!wantsValues(events.get(i).get("type"))) continue;
                    double d = Math.abs((t == null ? 0 : t) - evT[i]);
                    if (d < bestD[i]) {
                        bestD[i] = d;
                        evBest.set(i, cells);      // keep the nearest sample; format it once at the end
                    }
                }
            }
        }
        if (rows == 0) {
            out.line("The trip file has no data.");
            return;
        }
        out.line(Out.HEADING, f("%d %s over %.0f seconds", rows, rows == 1 ? "sample" : "samples", Files.r(last == null ? 0.0 : last, 0)));
        Map<String, double[]> stats = new LinkedHashMap<>();
        for (int i = 0; i < head.size(); i++)
            if (cnt[i] > 0) stats.put(head.get(i), new double[]{lo[i], (sum[i] + comp[i]) / cnt[i], hi[i]});
        for (Map.Entry<String, double[]> e : stats.entrySet()) {
            StringBuilder name = new StringBuilder(e.getKey());
            while (name.length() < 40) name.append(' ');
            int dec = e.getKey().contains("(ohm)") ? 3 : 2;      // resistances are around 0.02 ohm
            String fmt = "min %9." + dec + "f  avg %9." + dec + "f  max %9." + dec + "f";
            out.line(name + f(fmt, Files.r(e.getValue()[0], dec), Files.r(e.getValue()[1], dec), Files.r(e.getValue()[2], dec)));
        }

        if (events != null) {
            out.line("");
            if (events.isEmpty()) out.line("Events: none (no markers, no code changes)");
            else {
                out.line(Out.HEADING, "Events during the trip");
                for (int i = 0; i < ne; i++) {
                    Map<String, String> e = events.get(i);
                    String type = e.get("type");
                    int style = "code_new".equals(type) || "error".equals(type) || "urgent_at_start".equals(type) ? Out.URGENT
                            : "marker".equals(type) ? Out.WARN : Out.NORMAL;
                    out.line(style, f("  %6.0fs  %s  %-10s %s", Files.r(evT[i], 0), e.get("clock"), type, e.get("detail")));
                    String near = wantsValues(type) && evBest.get(i) != null ? valuesOf(toRow(head, evBest.get(i))) : "";
                    if (!near.isEmpty()) out.line(Out.DIM, "            at that moment: " + near);
                }
            }
        }

        out.line("");
        out.line(Out.HEADING, "Things to look at (rules of thumb, not a verdict)");
        List<String> flags = new ArrayList<>();
        List<String> urgent = new ArrayList<>();
        List<String> facts = new ArrayList<>();      // plain facts, shown after the warnings
        // codes seen during the trip (start list, end list, new-code events) and the "distance with MIL" figure
        Set<String> codesSeen = new LinkedHashSet<>();
        if (info.exists()) {
            try (BufferedReader r = new BufferedReader(new InputStreamReader(new FileInputStream(info), StandardCharsets.UTF_8))) {
                String l;
                while ((l = r.readLine()) != null) {
                    java.util.regex.Matcher m = CODE_LINE.matcher(l);
                    if (m.find()) codesSeen.add(m.group(1) + " " + m.group(2));
                }
            }
        }
        if (events != null)
            for (Map<String, String> e : events)
                if ("code_new".equals(e.get("type")) || "code_first_read".equals(e.get("type"))) {
                    java.util.regex.Matcher m = EVENT_CODE.matcher(String.valueOf(e.get("detail")).trim());
                    if (m.find()) codesSeen.add(m.group(1) + " " + m.group(2));
                }
        codesSeen.removeIf(c -> c.endsWith(" P1000"));        // "self-tests not finished" is not a fault
        List<String> serious = new ArrayList<>();
        int worst = 0;
        for (String c : codesSeen) {
            String code = c.split(" ")[1];
            DtcExplain.Info ex = DtcExplain.get(code);
            worst = Math.max(worst, ex != null ? ex.driveLevel : 0);
            if (DtcDb.URGENT.equals(DtcDb.info(code, true).level) && !serious.contains(code)) serious.add(code);
        }
        for (String code : serious) {
            DtcExplain.Info ex = DtcExplain.get(code);
            if (ex != null) urgent.add(code + ": " + ex.title + ". " + ex.owner + " " + ex.driveText + (ex.safety.isEmpty() ? "" : " " + ex.safety));
        }
        double[] milDist = stats.get("Distance with MIL on");
        boolean milOn = milDist != null && milDist[2] > 0;
        if (!codesSeen.isEmpty())
            urgent.add("Fault codes were stored or pending during this trip (" + codesSeen.size() + "): see the list above. "
                    + "This check only looks at the live readings below, so a clean result here does NOT mean the car is fine.");
        if (!serious.isEmpty())
            urgent.add("Serious codes among them: " + String.join(", ", serious)
                    + ". " + DtcExplain.driveLabel(Math.max(3, worst)) + ". The app remembers them: they stay on the What's wrong page until you dismiss them after a repair.");
        if (milOn)
            urgent.add("The car reported distance driven with the check-engine light on (up to "
                    + r0s(milDist[2]) + " km).");
        double[] cool = stats.get("Coolant temp");
        if (cool != null && cool[2] > 105)
            flags.add("Engine coolant went above 105 C: check coolant level, pump and fan.");
        if (ltftN > 0 && Math.abs(ltftSum / ltftN) > 10)
            flags.add(f("Long fuel trim averages %+.0f%% while the engine ran: air leak, airflow sensor or fuel issue.",
                    Files.r(ltftSum / ltftN, 0)));
        if (engRows > 0 && engRows < rows)
            facts.add(f("The engine was running in %d of %d samples; engine figures use those samples only.", engRows, rows));
        if (blockRows > 0) {
            facts.add(f("Largest block voltage gap: %.2f V at %.0f s.", Files.r(worstGap, 2), Files.r(worstT == null ? 0.0 : worstT, 0)));
            if (!lowest.isEmpty() && worstGap > 0.3) {
                String often = null;
                int total = 0;
                for (Map.Entry<String, Integer> e : lowest.entrySet()) {
                    total += e.getValue();
                    if (often == null || e.getValue() > lowest.get(often)) often = e.getKey();
                }
                double share = 100.0 * lowest.get(often) / total;
                String blockName = often.split(" voltage")[0].trim().replaceAll("\\s+", " ");
                facts.add(f("%s was the lowest block in %.0f%% of samples.", blockName, Files.r(share, 0)));
                if (share > 50)
                    flags.add(f("%s is consistently the weakest and the gap reached %.2f V: likely a weak block.",
                            blockName, Files.r(worstGap, 2)));
            } else if (worstGap <= 0.005) facts.add("All blocks read the same voltage.");
            else facts.add("The blocks stayed close together (no single block was clearly lowest).");
        }
        double tmax = -1e9, auxMin = 1e9, limMin = 1e9, meMax = -1e9, btMin = 1e9, mdMax = -1e9, socMin = 1e9, socMax = -1e9;
        for (Map.Entry<String, double[]> e : stats.entrySet()) {
            String k = e.getKey();
            if (k.startsWith("Battery temperature") || k.startsWith("Battery module temp, highest")) tmax = Math.max(tmax, e.getValue()[2]);
            if (k.startsWith("Motor electronics coolant")) meMax = Math.max(meMax, e.getValue()[2]);
            if (k.equals("Battery temperature (C)")) btMin = Math.min(btMin, e.getValue()[0]);
            if (k.startsWith("12V battery") || k.equals("Control module voltage"))
                auxMin = Math.min(auxMin, e.getValue()[0]);
            if (k.equals("Charge current limit (A)") || k.equals("Discharge current limit (A)")) limMin = Math.min(limMin, e.getValue()[0]);
            if (k.startsWith("Battery module voltage difference")) mdMax = Math.max(mdMax, e.getValue()[2]);
            if (k.startsWith("Battery charge (state of charge)")) {
                socMin = Math.min(socMin, e.getValue()[0]);
                socMax = Math.max(socMax, e.getValue()[2]);
            }
        }
        if (tmax >= EscHybrid.BATT_VERY_HOT) urgent.add(f("Hybrid battery went above %s C (%s C): very hot, the car limits its power and the pack "
                + "ages fast. At about 60 C the car can disconnect it. Check both fans, the battery air filter and the A/C.", r0s(EscHybrid.BATT_VERY_HOT), r0s(tmax)));
        else if (tmax >= EscHybrid.BATT_HOT) flags.add(f("Hybrid battery went above %s C (%s C): check both battery cooling fans, the "
                + "battery air filter and the A/C.", r0s(EscHybrid.BATT_HOT), r0s(tmax)));
        if (meMax > EscHybrid.MECT_HOT) urgent.add(f("Motor electronics coolant reached %s C (Ford: normally not above 65 C): have the electronics coolant "
                + "pump (recall 14S19) and the coolant level checked before driving on.", r0s(meMax)));
        else if (meMax > -1e8) facts.add(f("Highest motor electronics coolant temperature: %s C (Ford: normally not above 65 C).", r0s(meMax)));
        if (limMin < EscHybrid.LIMIT_LOW && (btMin < 25 || socMax >= 65)) facts.add(f("The battery current limit dropped to %s A at some point: normal for a "
                + "cold or nearly full battery.", r0s(limMin)));
        else if (limMin < EscHybrid.LIMIT_LOW) flags.add(f("The battery current limit dropped to %s A (one healthy-car log showed about 69 A): the car "
                + "was protecting the battery.", r0s(limMin)));
        if (socMin > 1e8 && tmax < -1e8 && mdMax < -1e8)
            flags.add("No hybrid battery readings were recorded in this trip (the battery computer 745 gave no data), so nothing here says the "
                    + "hybrid battery is fine.");
        if (socMin < EscHybrid.SOC_VERY_LOW || socMax > EscHybrid.SOC_VERY_HIGH)
            flags.add(f("The battery charge swung between %s and %s %%; the car normally keeps it near 53 %%.", r0s(socMin), r0s(socMax)));
        if (mdMax >= 1.0) flags.add(f("The battery modules drift apart by up to %.2f V under load (owners report under about 0.3 V on a healthy pack; no Ford limit known): have the "
                + "hybrid battery tested.", Files.r(mdMax, 2)));
        if (mdMax > -1e9) facts.add(f("Largest battery module voltage difference: %.2f V (no Ford limit known; for the technician).", Files.r(mdMax, 2)));
        if (auxMin < 11.8) flags.add("12V voltage dropped under 11.8 V: weak 12V battery or DC/DC converter.");
        if (moveRows >= 5 && engRows > 0 && auxSum / moveRows < 13.0)
            flags.add(f("12V averaged %.1f V while the car was running (it should be about 13.5-14.5 V): "
                    + "weak 12V battery or DC/DC converter.", Files.r(auxSum / moveRows, 1)));
        for (String u : urgent) out.line(Out.URGENT, "- " + u);
        for (String fl : flags) out.line(Out.WARN, "- " + fl);
        if (urgent.isEmpty() && flags.isEmpty()) out.line(Out.GOOD, "- Nothing out of range in the live readings of this trip. This report does not read fault codes: see the code list for those.");
        for (String fa : facts) out.line("- " + fa);
    }

    private static final java.util.regex.Pattern CODE_LINE =
            java.util.regex.Pattern.compile("^\\s+([0-9A-F]{3}) ([PCBU][0-9A-F]{4}) \\(");

    private static final java.util.regex.Pattern EVENT_CODE =
            java.util.regex.Pattern.compile("^([0-9A-F]{3}) ([PCBU][0-9A-F]{4})");

    private static String r0s(double v) {
        return new java.math.BigDecimal(v).setScale(0, java.math.RoundingMode.HALF_EVEN).toPlainString();
    }

    /** All trips in the app's folder, newest first. */
    public static List<File> trips(File root) {
        List<File> out = new ArrayList<>();
        for (File f : Files.listRecursive(root))
            if (f.getName().matches("trip_\\d{8}_\\d{6}(_\\d+)?_data\\.csv")) out.add(f);
        out.sort((a, b) -> b.getName().compareTo(a.getName()));
        return out;
    }
}
