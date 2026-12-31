package com.fordtool.escape.core;

import java.io.IOException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Ford Escape Hybrid (2005-2008) high-voltage battery data, read with service 22 from the traction battery
 * control module (request 0x745, reply 0x74D). The identifiers and scaling come from what Escape Hybrid owners
 * and the Escape PHEV conversion community published (ScanGauge XGauge lists, the EAA-PHEV wiki); Ford does not
 * publish them. They are UNVERIFIED on a 2007 car: treat every value as unconfirmed until it looks sensible,
 * and read "no data" as "this app could not read it", never as "fine". The raw replies are always saved too.
 * The 12 V reading is the standard control-module voltage (service 01, PID 42) of the engine computer.
 */
public final class EscHybrid {
    private EscHybrid() {
    }

    interface F {
        double f(int[] d);
    }

    /** Address of the traction battery control module (TBCM) the data identifiers go to. */
    public static final String BATTERY_ECU = "745";
    /** Transaxle computer: sits at a standard address, so an adapter that cannot reach 745 can still reach it. */
    public static final String TRANSAXLE_ECU = "7E1";

    public static final class Item {
        public final String ecu, req, key, name, unit;
        final F f;

        Item(String ecu, String req, String key, String name, String unit, F f) {
            this.ecu = ecu;
            this.req = req;
            this.key = key;
            this.name = name;
            this.unit = unit;
            this.f = f;
        }

        /** Column name used in trip files. */
        public String column() {
            String n = name.replace("  ", " ");
            return unit.isEmpty() ? n : n + " (" + unit + ")";
        }

        /** Bytes that start a positive reply: the service plus 0x40, then the identifier. */
        int[] head() {
            int[] h = new int[1 + (req.length() - 2) / 2];
            h[0] = Integer.parseInt(req.substring(0, 2), 16) + 0x40;
            for (int i = 1; i < h.length; i++) h[i] = Integer.parseInt(req.substring(2 * i, 2 * i + 2), 16);
            return h;
        }
    }

    static int u16(int[] d, int i) {
        return d[i] * 256 + d[i + 1];
    }

    static int s16(int[] d, int i) {
        return (short) u16(d, i);
    }

    /**
     * Battery voltage. Owners found two scales, 4 times apart: raw x 1000 / 2^17 from the battery computer and raw x 1000 / 2^15 from
     * the transaxle computer. Only one of the two can fall inside 150-450 V, so a unit that uses the other scale is still read right.
     */
    /** Marks a 12 V value that came from the adapter, not from the car. */
    static final String FROM_ADAPTER = "aux_from_adapter";

    static double packVolts(int raw, boolean fromBatteryUnit) {
        double a = raw * 1000.0 / 131072, b = raw * 1000.0 / 32768;
        double first = fromBatteryUnit ? a : b, other = fromBatteryUnit ? b : a;
        return !plausible("pack_v", first) && plausible("pack_v", other) ? other : first;
    }

    public static final List<Item> ITEMS = new ArrayList<>();

    private static void add(String ecu, String req, String key, String name, String unit, F f) {
        ITEMS.add(new Item(ecu, req, key, name, unit, f));
    }

    static {
        add(BATTERY_ECU, "224923", "soc", "Battery charge (state of charge)", "%", d -> u16(d, 0) * 100.0 / 65536);
        add(BATTERY_ECU, "22490B", "pack_v", "Hybrid battery voltage", "V", d -> packVolts(u16(d, 0), true));
        add(BATTERY_ECU, "22A911", "mod_delta", "Battery module voltage difference", "V", d -> d[0] * 0.05);
        add(BATTERY_ECU, "22A914", "batt_t", "Battery temperature", "C", d -> d[0] - 40);
        add(BATTERY_ECU, "224911", "mod_tmax", "Battery module temp, highest", "C", d -> d[0] - 40);
        add(BATTERY_ECU, "224911", "mod_tmin", "Battery module temp, lowest", "C", d -> d[1] - 40);
        add(BATTERY_ECU, "224911", "mod_tavg", "Battery module temp, average", "C", d -> d[2] - 40);
        add(BATTERY_ECU, "22A912", "chg_lim", "Charge current limit", "A", d -> d[0] * 0.5);
        add(BATTERY_ECU, "22A90F", "dis_lim", "Discharge current limit", "A", d -> d[0] * 0.5);
        add(TRANSAXLE_ECU, "22490B", "pack_v_tcm", "Hybrid battery voltage (seen by transaxle)", "V", d -> packVolts(u16(d, 0), false));
        add(TRANSAXLE_ECU, "224983", "mect", "Motor electronics coolant temp", "C", d -> d[0] - 40);
        add(TRANSAXLE_ECU, "224970", "mot_t", "Drive motor coil temp", "C", d -> s16(d, 0));
        add(TRANSAXLE_ECU, "224972", "gen_t", "Generator coil temp", "C", d -> s16(d, 0));
        add(TRANSAXLE_ECU, "221674", "tft", "Transaxle fluid temp", "C", d -> (s16(d, 0) / 8.0 - 32) / 1.8);
        add("7E0", "0142", "aux_v", "12V battery voltage", "V", d -> u16(d, 0) / 1000.0);
    }

    /** (ecu, request) pairs needed for all items, in a stable order. */
    public static List<String[]> requests() {
        Set<String> seen = new LinkedHashSet<>();
        List<String[]> out = new ArrayList<>();
        for (Item it : ITEMS) if (seen.add(it.ecu + it.req)) out.add(new String[]{it.ecu, it.req});
        out.sort((a, b) -> (a[0] + a[1]).compareTo(b[0] + b[1]));
        return out;
    }

    public static boolean isEscapeHybridRequest(String ecu, String req) {
        for (String[] r : requests()) if (r[0].equals(ecu) && r[1].equals(req)) return true;
        return false;
    }

    /** Reads all hybrid values. Missing values are null. */
    public static Map<String, Double> read(Elm327 elm) throws IOException {
        Map<String, byte[]> raw = new LinkedHashMap<>();
        for (String[] r : requests()) {
            elm.setEcu(r[0]);
            raw.put(r[0] + r[1], elm.query(r[1]));
        }
        Map<String, Double> vals = new LinkedHashMap<>();
        for (Item it : ITEMS) {
            byte[] r = raw.get(it.ecu + it.req);
            int[] h = it.head();
            int i = Elm327.find(r, h);
            if (i < 0) {
                vals.put(it.key, null);
                continue;
            }
            try {
                int[] t = Obd.tail(r, i + h.length);
                if (t.length > 1 && allSame(t, 0x00) || allSame(t, 0xFF)) {   // a unit that answers all zeros or all 0xFF has no data
                    vals.put(it.key, null);
                    continue;
                }
                vals.put(it.key, it.f.f(t));
            } catch (ArrayIndexOutOfBoundsException e) {
                vals.put(it.key, null);
            }
        }
        for (Map.Entry<String, Double> e : vals.entrySet())
            if (e.getValue() != null && !plausible(e.getKey(), e.getValue())) e.setValue(null);   // garbage is "no data", never a value
        if (vals.get("aux_v") == null) {              // this engine computer does not report it: the adapter measures the same supply
            Double port = WriteGate.portVolts(elm);
            if (port != null && plausible("aux_v", port)) {
                vals.put("aux_v", port);
                vals.put(FROM_ADAPTER, 1.0);      // not an answer from the car
            }
        }
        return vals;
    }

    private static boolean allSame(int[] t, int b) {
        if (t == null || t.length == 0) return false;
        for (int x : t) if ((x & 0xFF) != b) return false;
        return true;
    }

    /** Values a real Escape Hybrid cannot report (a unit answering zeros or 0xFF) are treated as not read. */
    public static boolean plausible(String key, double v) {
        if (Double.isNaN(v) || Double.isInfinite(v)) return false;
        if (key.equals("soc")) return v >= 0 && v <= 100;
        if (key.startsWith("pack_v")) return v >= 150 && v <= 450;        // a 250-cell NiMH pack: about 330 V
        if (key.equals("mod_delta")) return v >= 0 && v <= 12.75;
        if (key.equals("aux_v")) return v >= 6 && v <= 17;
        if (key.equals("chg_lim") || key.equals("dis_lim")) return v >= 0 && v <= 127.5;
        if (key.equals("mect")) return v > -40 && v <= 150;
        if (key.equals("mot_t") || key.equals("gen_t") || key.equals("tft")) return v >= -40 && v <= 250;
        if (key.equals("batt_t") || key.startsWith("mod_t")) return v > -40 && v <= 100;
        return true;
    }

    /** True when none of the battery computer's values could be read: the battery data is missing. */
    public static boolean batteryUnreadable(Map<String, Double> v) {
        int n = 0;
        for (String k : BATTERY_KEYS) {
            Double d = v.get(k);
            if (d != null && !d.isNaN()) n++;
        }
        Double soc = v.get("soc");
        // one stray value is not "the battery was read": the charge and at least two more must be there
        return n < 3 || soc == null || soc.isNaN();
    }

    public static final String[] BATTERY_KEYS = {"soc", "pack_v", "mod_delta", "batt_t", "mod_tmax", "mod_tmin", "mod_tavg",
            "chg_lim", "dis_lim"};

    /** Ford's 2009 pinpoint test: this coolant should stay at or below 65 C and about 11 C above the outside air in a steady cruise. */
    public static final double MECT_HOT = 65;

    /** A cold (below 25 C) or nearly full battery limits its current by itself: normal, not a fault (learned on the Prius). */
    static boolean coldOrFull(Map<String, Double> v) {
        double t = battTempMax(v);
        Double soc = v == null ? null : v.get("soc");
        return !Double.isNaN(t) && t < 25 || soc != null && !soc.isNaN() && soc >= 65;
    }

    /** The hottest battery temperature among the readings, or NaN. */
    public static double battTempMax(Map<String, Double> v) {
        double m = Double.NaN;
        if (v == null) return m;
        for (String k : new String[]{"batt_t", "mod_tmax", "mod_tavg"}) {
            Double d = v.get(k);
            if (d != null && !d.isNaN() && (Double.isNaN(m) || d > m)) m = d;
        }
        return m;
    }

    private static String f(String fmt, Object... a) {
        return String.format(Locale.ROOT, fmt, a);
    }

    /** Whole number, rounding halves to even (18.5 -> 18). */
    static String r0(double v) {
        if (Double.isNaN(v) || Double.isInfinite(v)) return "?";
        return new java.math.BigDecimal(v).setScale(0, java.math.RoundingMode.HALF_EVEN).toPlainString();
    }

    /** Middle value of a list (the average of the two middle values when the count is even). */
    public static double median(List<Double> xs) {
        List<Double> s = new ArrayList<>(xs);
        java.util.Collections.sort(s);
        int n = s.size();
        if (n == 0) return Double.NaN;
        return n % 2 == 1 ? s.get(n / 2) : (s.get(n / 2 - 1) + s.get(n / 2)) / 2;
    }

    /**
     * Rules of thumb (owner-community figures; Ford publishes no limits this app could find). Unverified.
     * The car holds the battery charge near 53 % in normal driving and lets it swing roughly 40-60 %.
     */
    public static final double BATT_HOT = 50, BATT_VERY_HOT = 60;
    public static final double SOC_LOW = 30, SOC_HIGH = 75, SOC_VERY_LOW = 25, SOC_VERY_HIGH = 85;
    /** One owner log showed about 69 A for both limits on a healthy pack; far below that means the car is protecting the pack. */
    public static final double LIMIT_LOW = 30;
    /** The two module-temperature readings differing by this much suggests an uneven pack or a failed sensor. */
    public static final double TEMP_SPREAD = 10;

    /**
     * Health summary (rules of thumb, not a verdict). Each line may start with a tag: "[!]" urgent, "[?]" worth attention.
     */
    public static List<String> notes(Map<String, Double> v) {
        List<String> notes = new ArrayList<>();
        Double soc = v.get("soc");
        if (soc != null && !soc.isNaN()) {
            notes.add(f("Battery charge: %s %%. In normal driving the car keeps it near 53 %%; this app warns below 25 %% or above 85 %%.", r0(soc)));
            if (soc < SOC_VERY_LOW)
                notes.add(f("[?]Battery charge %s %% is low. The car tries to recharge it when the engine runs; if it stays low on a long "
                        + "drive, the battery is not holding charge.", r0(soc)));
            else if (soc > SOC_VERY_HIGH)
                notes.add(f("[?]Battery charge %s %% is higher than the car normally keeps. It can happen after a long downhill; "
                        + "if it stays high, the battery may not accept charge.", r0(soc)));
        }
        Double pv = v.get("pack_v");
        if (pv != null && !pv.isNaN())
            notes.add(f("Battery voltage: %s V (the pack is rated at about 330 V; it rises and falls with the charge).", r0(pv)));
        Double md = v.get("mod_delta");
        if (md != null && !md.isNaN())
            notes.add(f("Module voltage difference: %.2f V. No Ford limit is known; record it over a trip and let a hybrid "
                    + "technician judge it (a growing difference points to an uneven pack).", Files.r(md, 2)));
        double tmax = battTempMax(v);
        if (!Double.isNaN(tmax)) {
            if (tmax >= BATT_VERY_HOT)
                notes.add(f("[!]Battery is very hot (%s C). At about 60 C Ford's sensors can disconnect the "
                        + "battery and the car can stop. Let it cool; have both fans, the battery air filter and the A/C checked now.", r0(tmax)));
            else if (tmax >= BATT_HOT)
                notes.add(f("[?]Battery is hot (%s C). Have both battery fans, the battery air filter "
                        + "(driver's side cargo trim) and the A/C checked.", r0(tmax)));
            else notes.add(f("Battery temperature: %s C.", r0(tmax)));
        }
        Double tmin = v.get("mod_tmin"), tx = v.get("mod_tmax");
        if (tmin != null && tx != null && !tmin.isNaN() && !tx.isNaN() && tx - tmin >= TEMP_SPREAD)
            notes.add(f("[?]The hottest and coolest battery module differ by %s C. Uneven cooling (a blocked duct or a weak fan) "
                    + "or a faulty temperature sensor can do this.", r0(tx - tmin)));
        Double chg = v.get("chg_lim"), dis = v.get("dis_lim");
        boolean low = (chg != null && chg < LIMIT_LOW) || (dis != null && dis < LIMIT_LOW);
        if (low && coldOrFull(v))
            notes.add(f("Battery current limit: charge %s A, discharge %s A. Low, but normal for a cold or nearly full battery.",
                    chg == null ? "?" : r0(chg), dis == null ? "?" : r0(dis)));
        else if (low)
            notes.add(f("[?]Battery current limit reduced: charge %s A, discharge %s A (one owner log of a healthy car showed about "
                    + "69 A). The car is protecting the battery, so it will feel weak.", chg == null ? "?" : r0(chg),
                    dis == null ? "?" : r0(dis)));
        Double pv1 = v.get("pack_v"), pv2 = v.get("pack_v_tcm");
        if (pv1 == null && pv2 != null)
            notes.add(f("Battery voltage: %s V, from the transaxle computer (the battery computer did not give it).", r0(pv2)));
        else if (pv1 != null && pv2 != null && Math.abs(pv1 - pv2) > 25)
            notes.add(f("[?]Two computers disagree about the battery voltage: %s V and %s V. They were read a moment apart; if it stays, one formula "
                    + "or sensor is wrong.", r0(pv1), r0(pv2)));
        Double me = v.get("mect");
        if (me != null && me > MECT_HOT)
            notes.add(f("[!]Motor electronics coolant is at %s C (Ford's 2009 manual: normally not above 65 C). Suspect the electronics coolant pump (recall 14S19) "
                    + "or low coolant.", r0(me)));
        else if (me != null) notes.add(f("Motor electronics coolant: %s C (Ford's 2009 manual: normally not above 65 C). This is the loop of the recalled pump.", r0(me)));
        Double aux = v.get("aux_v");
        if (aux != null && !aux.isNaN()) {
            if (aux < 11.8)
                notes.add(f("[?]12V reads %.1f V. If the car was only switched ON, start it (green car symbol) and read again: that alone can "
                        + "explain it. If it was in READY, the 12V battery is not being charged, which causes the 'Stop safely now' shutdown.", Files.r(aux, 1)));
            else if (aux < 13.0)
                notes.add(f("[?]12V battery shows %.1f V. With the car in READY it should be about 13.5-14.5 V (the DC/DC "
                        + "converter charges it); lower means a weak 12V battery or the DC/DC converter. If the car is only "
                        + "switched ON (not READY), 12.0-12.6 V is normal.", Files.r(aux, 1)));
        }
        return notes;
    }
}
