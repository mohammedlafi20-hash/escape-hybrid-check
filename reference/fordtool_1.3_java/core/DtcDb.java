package com.fordtool.escape.core;

import java.util.Locale;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Fault code descriptions for the Ford Escape Hybrid (2005-2008). The hybrid codes are the ones the 2007 Escape Hybrid
 * workshop manual lists, named as Ford and Ford bulletins name them; the engine codes use the standard (SAE) names.
 * The hints are a guide, not a verdict.
 */
public final class DtcDb {
    private DtcDb() {
    }

    public static final String URGENT = "urgent", CHECK = "check", SECONDARY = "secondary";

    public static final class Info {
        public final String code, system, text, hint, level;

        Info(String[] r) {
            code = r[0];
            system = r[1];
            text = r[2];
            hint = r[3];
            level = r[4];
        }

        public String levelTag() {
            switch (level) {
                case URGENT: return "URGENT";
                case SECONDARY: return "usually follows another code; look at the others";
                default: return "check";
            }
        }
    }

    private static final Map<String, Info> HYBRID = new HashMap<>(), GENERIC = new HashMap<>(),
            FORD = new HashMap<>();

    static {
        for (String[] r : DtcData.HYBRID) HYBRID.put(r[0], new Info(r));
        for (String[] r : DtcData.GENERIC) GENERIC.put(r[0], new Info(r));
        for (String[] r : DtcData.FORD) FORD.put(r[0], new Info(r));
    }

    public static int hybridCount() {
        return HYBRID.size();
    }

    private static final Map<String, Info> RAISED = new HashMap<>();

    /** A code whose explanation says "straight to a garage" or worse is URGENT everywhere, whatever the short table says. */
    private static Info raised(Info i) {
        DtcExplain.Info ex = DtcExplain.get(i.code);
        if (ex == null || ex.driveLevel < 3 || URGENT.equals(i.level) || SECONDARY.equals(i.level)) return i;
        Info r = RAISED.get(i.code);
        if (r == null) {
            r = new Info(new String[]{i.code, i.system, i.text, i.hint, URGENT});
            RAISED.put(i.code, r);
        }
        return r;
    }

    public static Info info(String code, boolean hybrid) {
        if ((hybrid || code.matches("P0A.*|P1A.*")) && HYBRID.containsKey(code)) return raised(HYBRID.get(code));
        if (GENERIC.containsKey(code)) return raised(GENERIC.get(code));
        if (FORD.containsKey(code)) return raised(FORD.get(code));
        return new Info(new String[]{code, "", hybrid ? "Not in this app's Escape Hybrid list" : "Not in this app's list",
                hybrid ? "Look it up in the 2005-2008 Escape Hybrid workshop manual." : "Look it up for your model.", CHECK});
    }

    public static String describe(String code, boolean hybrid) {
        return info(code, hybrid).text;
    }

    private static boolean anyStarts(Set<String> s, String... prefixes) {
        for (String c : s) for (String p : prefixes) if (c.startsWith(p)) return true;
        return false;
    }

    private static boolean anyOf(Set<String> s, String... codes) {
        for (String c : codes) if (s.contains(c)) return true;
        return false;
    }

    /** Notes about how codes relate to each other. */
    public static List<String> advice(Collection<String> codes, boolean hybrid) {
        Set<String> s = new HashSet<>(codes);
        List<String> notes = new ArrayList<>();
        if (s.isEmpty()) return notes;
        if (s.contains("P0A1F") && s.contains("P0A7D"))
            notes.add("Ford's manual says to work on P0A7D (battery charge low) before P0A1F.");
        if (anyOf(s, "P0A81", "P0A96"))
            notes.add("Battery fan codes: Ford bulletin 16-0118 (2005-2012 Escape Hybrid) replaces BOTH battery cooling fans with kit "
                    + "5M6Z-10C659-B. Test the fan power, fuse and wiring first, and check the battery air filter in the driver's side cargo trim.");
        if (anyOf(s, "P0A80", "P0A7F") && !anyOf(s, "P0A81", "P0A96"))
            notes.add("Before replacing the battery pack, check the two cooling fans, the battery air filter (driver's side cargo trim) and the A/C: a blocked "
                    + "intake overheats the pack, and a new pack would overheat too.");
        if (anyOf(s, "P1A10", "P1A14", "P1A0A", "P1A04") && anyStarts(s, "P0A", "U0", "U1", "U2"))
            notes.add("P1A10, P1A14, P1A0A and P1A04 say the hybrid system was shut down or disabled; the reason is in the other codes "
                    + "(battery, interlock, inverter or communication).");
        if (anyOf(s, Findings.INVERTER))
            notes.add("Inverter / motor codes: check the motor electronics coolant pump first. Ford recall 14S19 (NHTSA 14V-526) replaced the "
                    + "original pump on 2005-2008 Escape Hybrids because it can fail, overheat the hybrid electronics and shut the car "
                    + "down. Ask a Ford dealer whether it was done on this VIN.");
        if (anyStarts(s, "U0", "U1", "U2") || anyOf(s, "P0562", "B1318", "P0A8D"))
            notes.add("Communication and low-voltage codes often all come from a weak 12V battery: test it first.");
        if (anyOf(s, "P0AA6", "P0AA7", "P0A0A", "P0A95", "P0A27"))
            notes.add("High-voltage fault: do not touch orange cables or the battery pack. Hybrid technician only. Before any work the orange "
                    + "service disconnect at the right rear of the cargo area is removed and at least 15 minutes are waited, then the "
                    + "voltage is checked with a CAT III meter and insulated gloves.");
        if (hybrid && anyStarts(s, "P0A", "P1A", "U0", "B1"))
            notes.add("Some hybrid codes live only in the transaxle and battery computers, and body codes (B) on another network this "
                    + "adapter may not reach. FORScan (with a Ford-capable adapter) or a Ford IDS scan tool reads them all.");
        return notes;
    }
}
