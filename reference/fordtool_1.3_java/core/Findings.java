package com.fordtool.escape.core;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * "What's wrong" summary: combines the stored fault codes with the live hybrid readings, what the driver saw and what earlier tests and
 * recordings found, and names the most likely cause in plain words. A guide for the mechanic, not a verdict.
 * Every stored code ends up in a finding, so the headline is never milder than the code list. The strictest finding comes first, and on a
 * "do not drive" page no other finding gives its own driving advice.
 */
public final class Findings {
    private Findings() {
    }

    public static final class Finding {
        /** doFirst = drive (the driving sentence) + action (what to do). */
        public final String title, confidence, why, notChecked, drive, action, doFirst;
        public final int level;   // drive level 1-4

        Finding(String title, String confidence, String why, String notChecked, String drive, String action, int level) {
            this.title = title;
            this.confidence = confidence;
            this.why = why;
            this.notChecked = notChecked;
            this.drive = drive.trim();
            this.action = action.trim();
            this.doFirst = (this.drive + " " + this.action).trim();
            this.level = level;
        }
    }

    /** What is known besides the codes and the live values. All fields may stay empty. */
    public static final class Context {
        public CarNotes notes = new CarNotes();
        /** Codes a unit says are present now, and codes every unit that holds them says are NOT present now. */
        public final Set<String> present = new LinkedHashSet<>(), past = new LinkedHashSet<>();
        /** The self-tests say the memory was cleared recently. */
        public boolean cleared;
        /** The engine computer says the check-engine light is on, or counts codes, while no code could be read. */
        public boolean lightWithoutCode;
        public int lightCount;
        /** Engine coolant temperature now, or null. */
        public Double engineC;
    }

    /** Engine coolant, C: above this no normal engine runs (our limit; the trip report already flags 105 C). */
    static final double ENGINE_HOT = 115;

    private static boolean any(Set<String> codes, String... wanted) {
        for (String w : wanted) if (codes.contains(w)) return true;
        return false;
    }

    private static String f(String fmt, Object... a) {
        return String.format(Locale.ROOT, fmt, a);
    }

    private static Double get(Map<String, Double> v, String k) {
        Double d = v == null ? null : v.get(k);
        return d == null || d.isNaN() ? null : d;
    }

    private static void cover(Set<String> covered, Set<String> codes, String... cs) {
        for (String c : cs) if (codes.contains(c)) covered.add(c);
    }

    static final String PUMP_CHECK = "Quick look: with the key at RUN the electronics pump should run all the time: look for coolant moving in its reservoir "
            + "(cold engine only, never open a hot cap). It is quiet, so not hearing it proves nothing.";
    static final String HV_SHORT = "Do not touch the orange cables; high-voltage work is for a hybrid technician only.";
    static final String RECALL_SHORT = "Ask a Ford dealer whether recall 14S19 was done on this VIN (free in the US and Canada; elsewhere ask, you may have to pay).";
    static final String HOT_DRIVE = "Stop where it is safe, switch off and let it cool. Then only one short, slow drive to the nearest garage. If it gets hot again or "
            + "'Stop safely now' shows, have it towed.";
    static final String CHARGE_ACTION = "Run Guided tests > 12 V charging under load. If it stays below 13 V with the green car symbol on, a new 12V battery will not fix "
            + "it: have the converter that charges it (DC/DC converter), its fuse and cables checked.";
    static final String SWITCHES = "It started after a crash, bump or body repair: ask the garage to check the two safety shut-off switches first (front passenger "
            + "footwell; cargo area, passenger side, behind the jack door). The owner's guide shows them. Do not reset them if you smell fuel.";
    static final String AIR = "Keep the air grille at the left rear side window and the vents in the cargo area free, and have the battery air filter (behind a "
            + "panel in the driver's side cargo trim), both fans and the A/C checked: the A/C also cools this battery.";

    static final String[] SUPPLY = {"P0A8D", "P0562", "P0A08", "P0A09", "B1318", "B1016", "B1342", "U0100", "U0101", "U1900", "U2023"};
    static final String[] FAN = {"P0A81", "P0A96", "P0A7E"};
    /** Recall 14S19: brakes and steering keep working when the hybrid system shuts the car down. */
    static final String STOPPED = "If the hybrid system shuts the car down while it moves, the brakes and the steering normally keep working (the steering may feel heavier): roll to the side of the road. "
            + "Only if it stands in a dangerous place: shift to P, switch off, try one restart, and use that only to move off the road.";
    static final String[] SHUTDOWN = {"P1A0A", "P1A04", "P1A10", "P1A14", "P1A0C", "P1A0F"};
    /** Codes with which the hybrid system is off, so the 12V battery is not being charged at that moment and 12 V says nothing. */
    static final String[] HV_OFF = {"P0A0A", "P0A27", "P0A95", "P0AA6", "P0AA7", "P1A0A", "P1A0F", "P1A10", "P1A14"};
    /** High-voltage faults: no test may switch the high-voltage system on. */
    static final String[] HV_DANGER = {"P0AA6", "P0AA7", "P0A0A", "P0A95", "P0A27"};
    static final String[] PUMP_CIRCUIT = {"P0A05", "P0A06", "P0A07"};
    /** Codes Ford's pump bulletin (TSB 08-24-5, 2005-2008 Escape Hybrid) lists. */
    static final String[] BULLETIN = {"P0A7A", "P0A7C", "P0A3C", "P0A3E", "P1A0D", "P1A0E", "P1A0F"};
    static final String[] INVERTER = {"P0A7A", "P0A78", "P1A07", "P0A90", "P0A92", "P0A7C", "P0A3C", "P0A3E", "P1A0D", "P1A0E", "P1A0F",
            "P0A05", "P0A06", "P0A07"};
    static final String[] PACK = {"P0A7F", "P0A80"};

    public static List<Finding> analyze(Set<String> codes, Map<String, Double> live) {
        return analyze(codes, live, null, null);
    }

    public static List<Finding> analyze(Set<String> codes, Map<String, Double> live, List<String> unread) {
        return analyze(codes, live, unread, null);
    }

    /**
     * codes: all distinct codes found; live: the Escape Hybrid readings (null when they could not be read); unread: control units (or code
     * lists) that did not answer. Sorted: strictest first, gaps last within a level.
     */
    public static List<Finding> analyze(Set<String> codes, Map<String, Double> live, List<String> unread, Context ctx) {
        if (ctx == null) ctx = new Context();
        List<Finding> out = new ArrayList<>();
        codes = new LinkedHashSet<>(codes);
        codes.remove("P1000");                 // "self-tests not finished": information, never a fault
        Double mect = get(live, "mect"), rpm = get(live, "rpm");
        boolean started = rpm != null && rpm > 0;
        boolean stop = ctx.notes.has(CarNotes.STOP), crash = ctx.notes.has(CarNotes.CRASH);
        Set<String> covered = new LinkedHashSet<>();
        boolean haveLive = false;
        if (live != null) for (Double d : live.values()) if (d != null && !d.isNaN()) haveLive = true;
        boolean haveBattery = haveLive && !EscHybrid.batteryUnreadable(live);
        String noBattery = haveBattery ? "" : "The hybrid battery readings could not be read. ";
        Double aux = get(live, "aux_v"), soc = get(live, "soc"), chg = get(live, "chg_lim"), dis = get(live, "dis_lim");
        Double md = get(live, "mod_delta"), tmin = get(live, "mod_tmin"), tmax = get(live, "mod_tmax");
        double bt = EscHybrid.battTempMax(live);
        Double lim = chg;
        if (lim == null || (dis != null && dis < lim)) lim = dis;
        String mectWhy = mect == null ? "" : f(" The electronics coolant was at %.0f C at this moment (Ford's 2009 manual: normally not above 65 C)"
                + (mect > EscHybrid.MECT_HOT ? ": too hot, which fits." : "; it can be cool again after a stop, so this does not clear the pump."), mect);
        String mectNot = "Whether the pump runs and the electronics coolant level were not checked" + (mect == null ? ", and the coolant temperature could not be read." : ".");

        // ---- the engine itself is overheating now
        if (ctx.engineC != null && ctx.engineC >= ENGINE_HOT) {
            boolean own = any(codes, "P1285", "P1299");
            out.add(new Finding("The engine is overheating now", own ? "high" : "medium",
                    f("The engine coolant is at %.0f C. A warm engine normally stays near or a little above 90 C.", ctx.engineC) + (own ? " Its overheating code is stored too." : ""),
                    "Whether coolant is missing, or the thermostat, the water pump or the cooling fans failed.",
                    "Stop where it is safe, switch off and let it cool completely. Do not open the coolant cap while the engine is hot: boiling coolant can burn you. Have it towed.",
                    "Tell the mechanic: the engine coolant reached " + f("%.0f C", ctx.engineC) + ". Please check the coolant level, leaks, thermostat, water pump and cooling fans.", 4));
            if (own) {
                covered.add("P1285");
                covered.add("P1299");
            }
        }

        // ---- electronics coolant pump: its own circuit code, then the overheat / inverter / motor codes (recall 14S19)
        boolean shutdown = any(codes, SHUTDOWN), inverter = any(codes, INVERTER), circuit = any(codes, PUMP_CIRCUIT);
        int pumpLevel = shutdown || stop ? 4 : 3;
        String pumpDrive = pumpLevel == 4 ? "Do not drive until it is checked: it can shut down in traffic. Have it towed." : HOT_DRIVE;
        String shut = stop ? "The driver saw 'Stop safely now', the red triangle or a sudden loss of power, which fits. " : "";
        if (circuit) {
            cover(covered, codes, PUMP_CIRCUIT);
            cover(covered, codes, INVERTER);
            if (shutdown) cover(covered, codes, SHUTDOWN);
            out.add(new Finding("The coolant pump circuit of the hybrid electronics has a fault", "high",
                    "The car itself reports the electric circuit of this pump. Without it the hybrid electronics overheat and the car can shut down. " + shut + mectWhy.trim(),
                    mectNot, pumpDrive, "Have the pump's relay, fuse and plug tested first, then the pump. " + PUMP_CHECK + " " + RECALL_SHORT, pumpLevel));
        } else if (inverter) {
            cover(covered, codes, INVERTER);
            if (shutdown) cover(covered, codes, SHUTDOWN);
            boolean bulletin = any(codes, BULLETIN);
            out.add(new Finding("Hybrid electronics fault: check the electronics coolant pump first",
                    mect != null && mect > EscHybrid.MECT_HOT ? "high" : bulletin || shutdown ? "medium" : "low",
                    (bulletin ? "A code from Ford's coolant pump bulletin is stored" : "An inverter or motor code is stored")
                            + (shutdown ? ", and the hybrid system was shut down or disabled. " : ". ") + shut
                            + "On the 2005-2008 Escape Hybrid the original motor electronics coolant pump can fail and let the electronics overheat (Ford recall 14S19)."
                            + mectWhy, mectNot, pumpDrive, "Have the pump, its relay and fuse and the coolant level checked. " + PUMP_CHECK + " " + RECALL_SHORT + " " + HV_SHORT, pumpLevel));
        } else if (mect != null && mect > EscHybrid.MECT_HOT)
            out.add(new Finding("Motor electronics coolant is too hot: check the electronics coolant pump now", "medium",
                    f("The coolant of the hybrid electronics was at %.0f C; Ford's 2009 manual says it should normally not go above 65 C. ", mect) + shut
                            + "The pump of this loop fails on 2005-2008 cars (recall 14S19), and the car then shuts down.",
                    "Whether the pump runs, and the coolant level.", pumpLevel == 4 ? pumpDrive : HOT_DRIVE, PUMP_CHECK + " " + RECALL_SHORT, pumpLevel));

        // ---- 12V supply (many Escape Hybrid warnings and shutdowns start here)
        boolean supply = any(codes, SUPPLY), hvOff = any(codes, HV_OFF);
        boolean notCharging = aux != null && aux < 12.8 && started;
        boolean charging = aux != null && aux >= 13.0;
        if (supply || (shutdown && !inverter && notCharging)) {
            cover(covered, codes, SUPPLY);
            boolean weakCode = any(codes, "P0A8D", "P0562", "P0A08", "P0A09", "B1318");
            if (weakCode && codes.contains("U0111") && !codes.contains("P0A1F")) covered.add("U0111");     // the same weak 12V, not a second fault
            boolean allPast = true;
            for (String c : codes) if (covered.contains(c) && !ctx.past.contains(c)) allPast = false;
            if (notCharging)
                out.add(new Finding("The 12V battery is not being charged", "medium",
                        f("The 12V reading was %.1f V with the engine running; it should be 13.5-14.5 V. The car now runs on what is left in the small battery.", aux),
                        "The charging under load.", "The car can stop when the 12V runs out. Only drive if a garage is very near and it is daylight (lights, A/C and heater fan off); otherwise have it towed.", CHARGE_ACTION, 3));
            else
                out.add(new Finding(charging && weakCode ? "The 12V battery is weak or poorly connected" : "12V supply or network fault", weakCode ? "medium" : "low",
                        (aux == null ? "The 12V reading could not be read. " : charging ? f("The 12V reading was %.1f V: it is being charged now. ", aux)
                                : f("The 12V reading was %.1f V with the engine not turning, which says little. ", aux))
                                + (allPast ? "The codes are from earlier, not present now. " : "")
                                + "Low-voltage and communication codes on this car usually come from a weak 12V battery or a loose terminal"
                                + (hvOff ? "; here they can also follow from the hybrid system being off." : "."),
                        "A load test of the 12V battery and the current it loses while parked.",
                        shutdown ? "The hybrid system was shut down: do not rely on the car." : weakCode ? "Drive only to a garage, gently, in daylight."
                                : "You can drive gently if the car behaves normally.",
                        "Run Guided tests > 12 V battery at rest and at start-up. Have the battery load-tested, the terminals and grounds cleaned, then see which codes return.",
                        shutdown || weakCode ? 3 : 2));
        }

        // ---- battery cooling: fans, filter, A/C, heat
        boolean fanCode = any(codes, FAN);
        if (fanCode || (!Double.isNaN(bt) && bt >= EscHybrid.BATT_HOT)) {
            cover(covered, codes, FAN);
            boolean veryHot = (!Double.isNaN(bt) && bt >= EscHybrid.BATT_VERY_HOT) || codes.contains("P0A7E");
            boolean fans = any(codes, "P0A81", "P0A96");
            out.add(new Finding(veryHot ? "Hybrid battery is far too hot: cooling fans or blocked air" : "Hybrid battery cooling: fans or blocked air",
                    fans ? "medium" : fanCode ? "medium" : "low",
                    (Double.isNaN(bt) ? noBattery : f("The battery temperature was %.0f C. ", bt))
                            + (veryHot ? "At about 60 C Ford's sensors can disconnect the battery and the car can stop. " : "")
                            + (fans ? "A battery fan code is stored. Test the fan power, fuse and wiring first; Ford bulletin 16-0118 then replaces both fans (kit 5M6Z-10C659-B). "
                            : "A blocked filter or a weak fan is far more common than a failed pack."),
                    "Whether both fans run, and the outside air temperature, were not checked.",
                    veryHot ? "Pull over, switch off and let it cool in the shade. Then drive only to a garage, not in the hottest hours."
                            : "Avoid the hottest hours, heavy traffic and long climbs until it is fixed. If it feels weak again, stop and let it cool.", AIR, veryHot ? 3 : 2));
        }

        // ---- worn pack
        if (any(codes, PACK)) {
            cover(covered, codes, PACK);
            boolean weak = lim != null && lim < EscHybrid.LIMIT_LOW;
            out.add(new Finding("Hybrid battery has worn out (battery code stored)", "high",
                    "The car says the pack is at the end of its life. " + noBattery
                            + (weak ? f("The car also limits the battery current to %.0f A, so it will feel weak. ", lim) : "")
                            + (md != null ? f("Module voltage difference %.2f V at the moment of reading. ", Files.r(md, 2)) : ""),
                    "A test of the pack with a Ford hybrid scan tool.",
                    "One gentle trip to a hybrid garage, no motorway and no long hills.",
                    "Have the pack tested by a hybrid specialist, and the fans, the battery air filter and the A/C checked so a repaired pack does not overheat. " + HV_SHORT, 3));
        }

        // ---- live readings without a matching code
        if (aux != null && !supply && !shutdown) {
            if (aux < 13.0 && !started && !hvOff)
                out.add(new Finding(f("The 12V reads %.1f V: start the car and check again", aux), "low",
                        "The engine was not turning, so the car may only have been switched ON. Then 12.0-12.6 V is normal"
                                + (aux < 12.0 ? "; below 12.0 V the small battery is low and should be charged and tested." : "."),
                        "Whether the car was in READY (green car symbol).", "",
                        "Start the car, wait for the green car symbol and check again. If it stays below 13 V then, the 12V battery is not being charged: "
                                + "do not rely on the car.", aux < 12.0 ? 2 : 1));
            else if (notCharging)
                out.add(new Finding("The 12V battery is not being charged (no code stored yet)", "medium",
                        f("The 12V reading was %.1f V with the engine running; it should be 13.5-14.5 V. The car now runs on what is left in the small battery.", aux),
                        "The charging under load.", "The car can stop when the 12V runs out. Only drive if a garage is very near and it is daylight (lights, A/C and heater fan off); otherwise have it towed.", CHARGE_ACTION, 3));
            else if (aux < 13.0 && started)
                out.add(new Finding("The 12V charging voltage is lower than it should be (no code stored yet)", "low",
                        f("The 12V reading was %.1f V with the engine running; it should be 13.5-14.5 V.", aux), "The charging under load.",
                        "Avoid long trips until it is tested.", CHARGE_ACTION, 2));
        }
        if (aux != null && aux > 15.2)
            out.add(new Finding("The 12V charging voltage is too high (no code stored yet)", "low",
                    f("The 12V reading was %.1f V; in READY it should be 13.5-14.5 V. ", aux) + "An over-charging DC/DC converter can ruin the 12V battery.",
                    "Whether the reading is steady, and the DC/DC converter itself.", "",
                    "Measure the 12V battery with a multimeter in READY; if it is above 15 V, have the DC/DC converter checked soon.", 2));
        if (haveBattery && !any(codes, PACK) && lim != null && lim < EscHybrid.LIMIT_LOW && !EscHybrid.coldOrFull(live))
            out.add(new Finding("The car is limiting the hybrid battery current (no code stored yet)", "low",
                    f("The current limit is %.0f A (one owner log of a healthy car showed about 69 A), so the car will feel weak. ", lim) + "A hot or tired battery causes this.",
                    "Battery temperature trend and the pack under load.", "",
                    "Record a trip and have the battery checked if it stays low once the battery is at a normal temperature.", 2));
        if (soc != null && (soc < EscHybrid.SOC_VERY_LOW || soc > EscHybrid.SOC_VERY_HIGH) && !codes.contains("P0A7D"))
            out.add(new Finding(soc < EscHybrid.SOC_VERY_LOW ? "The hybrid battery charge is very low" : "The hybrid battery charge is very high", "low",
                    f("The battery charge was %.0f %%; the car normally keeps it near 53 %%. ", soc)
                            + "That can be a one-off after standing a long time or a long hill, or a sign that the battery is not holding charge.",
                    "Whether it returns to the normal range after some driving.", "",
                    "Drive gently for ten minutes and read it again; if it stays far from 53 %, have the battery tested.", 2));
        if (tmin != null && tmax != null && tmax - tmin >= EscHybrid.TEMP_SPREAD && !fanCode)
            out.add(new Finding("Uneven battery temperatures", "low",
                    f("The hottest and coolest battery module differed by %.0f C. ", tmax - tmin) + "A blocked duct, a weak fan or a faulty temperature sensor can do this.",
                    "Whether it stays uneven over a trip.", "", "Record a trip; if the gap stays, have the fans, duct and sensors checked.", 1));

        // ---- what the driver saw
        if (ctx.notes.has(CarNotes.BRAKE) && !any(codes, "C1478", "C1479", "C1480", "C1481", "C1095"))
            out.add(new Finding("The BRAKE light came on or the pedal feels wrong: the brakes are not safe", "driver",
                    "You reported it. This app cannot test the brakes, and on this car they are controlled by electronics.", "The brakes.",
                    "Do not drive. Have it taken on a flatbed.", "Have the brake fluid, hoses and the ABS unit checked (Ford SSM 45870 for codes C1478 to C1481).", 4));
        if (stop)
            out.add(new Finding("'Stop safely now', the red triangle or a sudden loss of power was seen", "driver",
                    "You reported it. The car shows this for a hybrid fault that can stop it, and it can happen again even if it has been fine since. "
                            + (codes.isEmpty() ? "No code that explains it was read here, which does not mean there is none." : "The codes on this page may explain it."),
                    "What was stored at that moment, if it is gone or in a computer this app could not read.",
                    "Do not rely on the car, above all with passengers or on fast roads. Only a short drive to a garage; if it shows again, have it towed.",
                    "Have every Ford computer read before anything is cleared, with FORScan (a Ford diagnosis program many garages use) or a Ford scan tool. " + RECALL_SHORT
                            + (crash ? " " + SWITCHES : ""), 3));
        else if (crash)
            out.add(new Finding("The trouble started after a crash, a bump or a body repair", "driver", "You reported it.", "The shut-off switches, connectors and cables at the rear.",
                    "", SWITCHES, 2));
        if (ctx.lightWithoutCode)
            out.add(new Finding("The check-engine light is on, but its code could not be read", "gap",
                    "The engine computer says the light is on" + (ctx.lightCount > 0 ? " and counts " + ctx.lightCount + " code(s)" : "") + ", yet no code list showed one.",
                    "Which code it is.", "If the light flashes: ease off the accelerator, and stop if it keeps flashing.", "Check again; if it stays like this, have the codes read with another scanner.", 2));

        // ---- gaps
        if (haveLive && !haveBattery)
            out.add(new Finding("No hybrid battery readings: the battery's health is UNKNOWN", "gap",
                    "The battery computer (745) gave no usable readings. This may be the adapter or the app, not a fault. Either way nothing here says the battery is fine.",
                    "Everything about the big battery.", "", "Make sure the car is READY and read again. For a real battery check use FORScan or a Ford hybrid scan tool.", 1));
        if (live != null && !haveLive)
            out.add(new Finding("No live hybrid readings could be read", "gap", "The live data was empty, so a normal look here proves nothing.",
                    "All live readings.", "", "Start the car (key to START, then release; the green car symbol lights) and check again.", 1));

        // ---- a code a rule covered must never end up milder than its own explanation says
        int ruleMax = 0;
        for (Finding x : out) ruleMax = Math.max(ruleMax, x.level);
        for (String c : new ArrayList<>(covered)) {
            DtcExplain.Info ex = DtcExplain.get(c);
            if (ex != null && ex.driveLevel > ruleMax) covered.remove(c);
        }

        // ---- every other stored code gets a finding of its own: nothing is dropped
        Map<String, List<String>> byTitle = new LinkedHashMap<>();
        Map<String, DtcExplain.Info> infoOf = new LinkedHashMap<>();
        List<String> urgentPlain = new ArrayList<>(), otherPlain = new ArrayList<>(), brakePlain = new ArrayList<>();
        for (String c : new java.util.TreeSet<>(codes)) {     // sorted: the same headline whatever order the units answered in
            if (covered.contains(c)) continue;
            DtcExplain.Info ex = DtcExplain.get(c);
            if (ex != null) {
                byTitle.computeIfAbsent(ex.title, k -> new ArrayList<>()).add(c);
                infoOf.put(ex.title, ex);
            } else if (c.startsWith("C")) brakePlain.add(c);
            else if (DtcDb.URGENT.equals(DtcDb.info(c, true).level)) urgentPlain.add(c);
            else otherPlain.add(c);
        }
        for (Map.Entry<String, List<String>> e : byTitle.entrySet()) {
            DtcExplain.Info ex = infoOf.get(e.getKey());
            int lvl = ex.driveLevel;
            String drive = ex.driveText;
            if (any(new LinkedHashSet<>(e.getValue()), "P1A10", "P1A14") && any(ctx.present, "P1A10", "P1A14")) {
                lvl = 4;
                drive = "Do not drive: the hybrid system is disabled now. Have it towed.";
            }
            boolean past = ctx.past.containsAll(e.getValue());
            out.add(new Finding(String.join(", ", e.getValue()) + ": " + ex.title, "code",
                    (past ? "It was stored earlier and is not present at this moment: it can come and go, so this is not an all-clear. " : "") + ex.owner + " " + ex.reaction,
                    "Which part has failed: this needs a test by a mechanic.", drive,
                    (crash && any(new LinkedHashSet<>(e.getValue()), HV_OFF) ? SWITCHES + " " : "") + (any(new LinkedHashSet<>(e.getValue()), HV_DANGER) ? HV_SHORT + " " : "")
                            + "Tell the mechanic: " + ex.tell, lvl));
        }
        if (!brakePlain.isEmpty())
            out.add(new Finding("Brakes or steering: code(s) " + String.join(", ", brakePlain), "code",
                    "The brake or chassis computer stored them; the app has only a short description or none (see the code list).", "The cause.",
                    "If the BRAKE or ABS light is on or the pedal feels different, do not drive. Otherwise go straight to a garage, gently, with extra stopping distance.",
                    "Show the mechanic the code list.", 3));
        if (!urgentPlain.isEmpty()) {
            StringBuilder what = new StringBuilder();
            for (String c : urgentPlain) what.append(c).append(" ").append(DtcDb.info(c, true).text).append("; ");
            out.add(new Finding("Serious code(s) this app has no detailed explanation for: " + String.join(", ", urgentPlain), "code",
                    "The code table marks them as serious: " + what.toString().trim(), "The cause: see the short hint in the code list.",
                    "Go to a garage without delay, gently. If the car loses power, 'Stop safely now' shows or it smells of burning, stop and have it towed.",
                    "Show the mechanic the code list. " + HV_SHORT, 3));
        }
        if (!otherPlain.isEmpty())
            out.add(new Finding("Other code(s): " + String.join(", ", otherPlain), "code",
                    "These are stored; the app has only a short description for them (see the code list).",
                    "The cause: see the short hint in the code list.", "", "Have a mechanic read them and check them soon.", 2));

        // ---- what earlier tests and recordings found
        for (CarNotes.Note n : ctx.notes.notes.values()) {
            if (n.key.startsWith("code:") && codes.contains(n.key.substring(5))) continue;      // the code is on this page anyway
            out.add(new Finding(n.title, "earlier", "This app found it on " + n.when + ". It stays here until you dismiss it after a repair, even if the car looks fine now.",
                    "Whether it is still there now.", n.advice, "", Math.max(1, Math.min(4, n.level))));
        }

        if (unread != null) {
            List<String> silentKey = new ArrayList<>(), partial = new ArrayList<>(), hybridUnits = new ArrayList<>();
            for (String u : unread)
                if (u.endsWith(Diag.OWN_LIST) || u.endsWith(Diag.PENDING_LIST)) {
                    if (!partial.contains(u.substring(0, 3))) partial.add(u.substring(0, 3));
                } else if (u.startsWith("7E1")) hybridUnits.add("the transaxle computer (7E1: shutdown and inverter codes)");
                else if (u.startsWith("745")) hybridUnits.add("the battery computer (745: battery and fan codes)");
            if (!hybridUnits.isEmpty() || !partial.isEmpty())
                out.add(new Finding("Hybrid fault codes could not all be read: they are UNKNOWN, not zero", "gap",
                        (hybridUnits.isEmpty() ? "" : "No codes came from " + String.join(" and ", new LinkedHashSet<>(hybridUnits)) + ". ")
                                + (partial.isEmpty() ? "" : "Only part of the code lists came from " + String.join(" and ", partial) + ", and a hybrid code can sit in the missing part. ")
                                + "This can be the adapter, not a fault.",
                        "Hybrid codes stored in those computers.", "",
                        "If 'Stop safely now', the red triangle or the wrench light has been on, even once, do not rely on this result: have the car read with FORScan (a Ford "
                                + "diagnosis program many garages use) or a Ford scan tool before anything is cleared.", 1));
            for (String u : unread) if (keyUnit(u) && !silentKey.contains(u.substring(0, 3))) silentKey.add(u.substring(0, 3));
            if (!silentKey.isEmpty())
                out.add(new Finding("No answer from the engine / hybrid computer (" + String.join(", ", silentKey) + "): its codes are UNKNOWN", "gap",
                        "The main computer did not reply to a code request, so the faults it holds (engine and most hybrid codes) are not shown here.",
                        "Codes stored in that computer.", "", "Try again with the car READY and the adapter pushed in; if it stays silent, tell the mechanic.", 2));
        }
        out.sort((a, b) -> a.level != b.level ? Integer.compare(b.level, a.level) : Boolean.compare("gap".equals(a.confidence), "gap".equals(b.confidence)));   // stable
        return out;
    }

    /** The engine / powertrain computer: it reports the engine codes and, on this car, the emission-related hybrid codes. */
    private static boolean keyUnit(String u) {
        return u.startsWith("7E0") && !u.endsWith(Diag.OWN_LIST) && !u.endsWith(Diag.PENDING_LIST);
    }

    static final String LIGHT_LINE = "If 'Stop safely now', the red triangle, the wrench or the BRAKE light has come on recently, even once, and nothing on this page explains it, "
            + "do not rely on this result: the car can do it again. Have it read with a Ford scan tool first.";

    /** Prints the summary. unread: units (or lists) that could not be read; cleared: monitors suggest codes were cleared. */
    public static void print(Set<String> codes, Map<String, Double> live, List<String> unread, boolean cleared, Out out) {
        Context c = new Context();
        c.cleared = cleared;
        print(codes, live, unread, c, out);
    }

    public static void print(Set<String> codesIn, Map<String, Double> live, List<String> unread, Context ctx, Out out) {
        List<Finding> fs = analyze(codesIn, live, unread, ctx);
        Set<String> codes = new LinkedHashSet<>(codesIn);
        codes.remove("P1000");
        List<String> keyUnread = new ArrayList<>(), otherUnread = new ArrayList<>();
        if (unread != null) for (String u : unread) (keyUnit(u) ? keyUnread : otherUnread).add(u);
        out.line(Out.HEADING, "What's wrong (best guess)");
        if (codes.isEmpty()) {
            if (!keyUnread.isEmpty())
                out.line(Out.URGENT, "No codes could be read from: " + String.join(", ", keyUnread) + ". Those codes are UNKNOWN, not zero: "
                        + "do not take this as an all-clear.");
            else
                out.line("No fault codes were found in the units that answered. This is not an all-clear on its own: a mechanic can find things the app cannot see.");
        } else if (!keyUnread.isEmpty())
            out.line(Out.WARN, "Could not check: " + String.join(", ", keyUnread) + ". Codes stored there are unknown, so there may be more.");
        if (ctx.cleared)
            out.line(Out.WARN, "The car's fault memory was emptied recently (most self-tests are not finished). " + (ctx.notes.has(CarNotes.BATT12)
                    ? "That is normal after the 12V battery change you reported. You can drive; check again after several days of mixed driving."
                    : "That is normal after a 12V battery change, but someone can also have cleared codes to hide a fault. ")
                    + "Before you rely on the car or buy it: record a 15 minute drive and run Guided tests > Hybrid battery under load.");
        int worst = 1;
        for (Finding x : fs) worst = Math.max(worst, x.level);
        boolean gapSeen = !keyUnread.isEmpty();
        for (Finding x : fs) if ("gap".equals(x.confidence)) gapSeen = true;
        if (fs.isEmpty() && !gapSeen)
            out.line(ctx.cleared ? Out.WARN : Out.GOOD, "Nothing found that restricts driving. Have anything odd checked all the same.");
        else {
            out.line(gapSeen && worst <= 1 ? Out.WARN : DtcExplain.driveStyle(worst), ">> " + DtcExplain.driveLabel(worst, gapSeen));
            out.line(DtcExplain.driveHint(worst, gapSeen));
            boolean brakes = ctx.notes.has(CarNotes.BRAKE);
            for (String c : codes) if (c.startsWith("C")) brakes = true;
            // only for a hybrid shutdown: with a brake fault, a high-voltage leak or an overheated engine this advice would be wrong
            if (worst >= 4 && !brakes && !any(codes, HV_DANGER) && !any(codes, "P1285", "P1299") && (ctx.engineC == null || ctx.engineC < ENGINE_HOT)
                    && (ctx.notes.has(CarNotes.STOP) || any(codes, SHUTDOWN)))
                out.line(STOPPED);
        }
        if (!ctx.notes.has(CarNotes.STOP) && worst < 4) out.line(Out.DIM, LIGHT_LINE);
        int n = 0;
        for (Finding x : fs) {
            n++;
            out.line("");
            out.line(Out.HEADING, n + ". " + x.title + "   ["
                    + ("code".equals(x.confidence) ? "the code is certain; the cause needs a test"
                    : "gap".equals(x.confidence) ? "a gap in what the app could read"
                    : "driver".equals(x.confidence) ? "what you saw"
                    : "earlier".equals(x.confidence) ? "found earlier by this app"
                    : "how sure the cause is: " + x.confidence.toUpperCase(Locale.ROOT)) + "]");
            out.line("   Why: " + x.why.trim());
            if (!"-".equals(x.notChecked)) out.line("   Not checked: " + x.notChecked);
            // on a "do not drive" page only the strictest findings speak about driving
            String doIt = worst == 4 && x.level < 4 ? x.action : x.doFirst;
            if (!doIt.isEmpty()) out.line("   Do first: " + doIt);
        }
        otherUnread.removeIf(u -> u.startsWith("745") || u.startsWith("7E"));
        if (otherUnread.contains("760")) {
            out.line("");
            out.line(Out.WARN, BRAKES_UNREAD);
            otherUnread.remove("760");
        }
        if (!otherUnread.isEmpty()) {
            out.line("");
            out.line(Out.DIM, "Also not read: " + String.join(", ", otherUnread) + " (many such units stay silent to a plain code request).");
        }
        if (!fs.isEmpty()) {
            out.line("");
            out.line(Out.DIM, "A best guess from the codes and one reading. It is not a diagnosis: a mechanic must confirm it.");
        }
    }

    static final String BRAKES_UNREAD = "Brakes were not checked: the brake computer (760) did not answer. If the BRAKE or ABS light has been on, treat it as a real fault.";

    /** The short verdict for the home screen: the same findings and the same drive level as the What's wrong page. */
    public static final class Summary {
        public final int level;          // 0 = nothing to say, 1-4 = the drive level of the strictest finding
        public final String headline;    // title of the strictest finding ("" if none)
        public final int findings;
        public final boolean keyUnread;  // an important unit did not answer: the result is incomplete
        public final String doFirst;     // "Do first" of the strictest finding ("" if none)

        Summary(int level, String headline, int findings, boolean keyUnread, String doFirst) {
            this.level = level;
            this.headline = headline;
            this.findings = findings;
            this.keyUnread = keyUnread;
            this.doFirst = doFirst;
        }
    }

    public static Summary summarize(Set<String> codes, Map<String, Double> live, List<String> unread) {
        return summarize(codes, live, unread, null);
    }

    public static Summary summarize(Set<String> codes, Map<String, Double> live, List<String> unread, Context ctx) {
        List<Finding> fs = analyze(codes, live, unread, ctx);
        boolean gap = false;
        if (unread != null) for (String u : unread) if (keyUnit(u)) gap = true;
        for (Finding x : fs) if ("gap".equals(x.confidence)) gap = true;   // a gap in the data is never an all-clear
        return fs.isEmpty() ? new Summary(0, "", 0, gap, "") : new Summary(fs.get(0).level, fs.get(0).title, fs.size(), gap, fs.get(0).doFirst);
    }

    public static void print(Set<String> codes, Map<String, Double> live, Out out) {
        print(codes, live, null, false, out);
    }
}
