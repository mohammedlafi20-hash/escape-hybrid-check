package com.fordtool.escape.core;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Plain-words explanation of a fault code for the owner (what it means, what the car does, can I drive,
 * what to tell the mechanic, rough cost in JOD) and the mechanic's layer (likely causes in order, how to
 * confirm each, bulletin, information code hints). The data is generated from tools/explain/*.json.
 * It is a guide written from the Ford Escape Hybrid manual code list, Ford bulletins and recalls and owner forums, and every
 * entry says whether a mechanic has reviewed it.
 */
public final class DtcExplain {
    private DtcExplain() {
    }

    public static final String COST_FOOTNOTE = "Costs are rough guesses in Jordanian dinar (1 USD = 0.709 JOD). Most have no Jordan price source. "
            + "Always ask the garage for a quote.";

    public static final class Cause {
        public final String name, likelihood, confirm, source;

        Cause(String name, String likelihood, String confirm, String source) {
            this.name = name;
            this.likelihood = likelihood;
            this.confirm = confirm;
            this.source = source;
        }
    }

    public static final class Info {
        public final String code, unit, title, owner, reaction, driveText, tell, costNote, costBasis, tsb, safety,
                reviewedBy, date;
        public final int driveLevel;
        public final Integer costLow, costHigh;
        public final List<Cause> causes = new ArrayList<>();
        public final List<String> infHints = new ArrayList<>(), related = new ArrayList<>(), tags = new ArrayList<>();

        Info(String[][] e) {
            String[] m = e[0];
            code = m[0];
            unit = m[1];
            title = m[2];
            owner = m[3];
            reaction = m[4];
            driveLevel = Integer.parseInt(m[5]);
            driveText = m[6];
            String t = m[7].replaceFirst("^Codes? [A-Z0-9]{5}( / [A-Z0-9]{5})*\\.\\s*", "Code " + m[0] + ". ")
                    .replaceFirst("^Codes in the [^.]*\\.\\s*", "Code " + m[0] + " (inverter / motor group). ");
            tell = t.contains(m[0]) ? t : "Code " + m[0] + ". " + t;
            costLow = m[8].isEmpty() ? null : Integer.valueOf(m[8]);
            costHigh = m[9].isEmpty() ? null : Integer.valueOf(m[9]);
            costNote = m[10];
            costBasis = m[11];
            tsb = m[12];
            safety = m[13];
            reviewedBy = m[14];
            date = m[15];
            for (int i = 0; i + 3 < e[1].length; i += 4) causes.add(new Cause(e[1][i], e[1][i + 1], e[1][i + 2], e[1][i + 3]));
            Collections.addAll(infHints, e[2]);
            Collections.addAll(related, e[3]);
            Collections.addAll(tags, e[4]);
        }

        public boolean reviewed() {
            return !reviewedBy.isEmpty();
        }
    }

    private static final Map<String, Info> ALL = new HashMap<>();

    static {
        for (String[][] e : DtcExplainData.all()) ALL.put(e[0][0], new Info(e));
    }

    public static int count() {
        return ALL.size();
    }

    /** The explanation for a code, or null when there is none yet. */
    public static Info get(String code) {
        return ALL.get(code);
    }

    public static String driveLabel(int level) {
        switch (level) {
            case 1: return "DRIVE NORMALLY";
            case 2: return "YOU CAN DRIVE GENTLY: GARAGE THIS WEEK";
            case 3: return "GO STRAIGHT TO A GARAGE";
            default: return "DO NOT DRIVE: HAVE IT TOWED";
        }
    }

    /** Label when part of the car could not be read: level 1 must never say "drive normally". */
    public static String driveLabel(int level, boolean incomplete) {
        return level <= 1 && incomplete ? "NOTHING FOUND THAT LIMITS DRIVING (NOT AN ALL-CLEAR)" : driveLabel(level);
    }

    public static String driveHint(int level, boolean incomplete) {
        if (level <= 1 && incomplete)
            return "Nothing found limits driving, but part of the car could not be read, so this is not an all-clear. "
                    + "Drive normally only if nothing feels wrong, and have a Ford scan tool (FORScan or IDS) read the units this app could not.";
        return driveHint(level);
    }

    /** What the drive level means in practice, in a sentence. */
    public static String driveHint(int level) {
        switch (level) {
            case 1: return "Nothing here stops you driving. Have it checked at your next service.";
            case 2: return "Drive gently, no motorway and no heavy load, and get it to a garage this week. If it loses power or a new warning comes on, stop where it is safe and have it towed.";
            case 3: return "One gentle trip straight to a garage, today, away from heavy traffic and motorways, without passengers if you can. If it has already lost power, or does so again, do not drive: have it towed.";
            default: return "Do not drive. Have it towed on a flatbed.";
        }
    }

    public static int driveStyle(int level) {
        return level <= 1 ? Out.GOOD : level == 2 ? Out.WARN : Out.URGENT;
    }

    private static String money(int v) {
        return String.format(Locale.ROOT, "%,d", v);
    }

    /** "JOD 500 to 1,300" or "" when no figure is known. */
    public static String costRange(Info i) {
        if (i.costLow == null || i.costHigh == null) return "";
        if (i.costHigh >= 10 * Math.max(1, i.costLow)) return "from about JOD " + money(i.costLow) + " (it depends on the real cause)";
        return i.costLow.equals(i.costHigh) ? "JOD " + money(i.costLow)
                : "JOD " + money(i.costLow) + " to " + money(i.costHigh);
    }

    public static String costLine(Info i) {
        String range = costRange(i);
        if (range.isEmpty()) return "Rough cost: " + (i.costNote.isEmpty() ? "not known; ask for a quote." : i.costNote);
        String basis = "sourced".equals(i.costBasis) ? "from price pages and owner forums, checked " + i.date
                : "rough estimate, no price source found";
        return "Rough cost: " + range + (i.costNote.isEmpty() ? "" : ". " + i.costNote) + " (" + basis + ")";
    }

    /** The owner's layer: plain words, no jargon. Printed under the code line. */
    public static void ownerLines(Info i, Out out, String indent) {
        out.line(driveStyle(i.driveLevel), indent + ">> " + driveLabel(i.driveLevel));
        out.line(indent + "What it means: " + i.owner);
        out.line(indent + "What the car does: " + i.reaction);
        out.line(indent + "Can I drive? " + i.driveText);
        out.line(indent + "Tell the mechanic: \"" + i.tell + "\"");
        out.line(indent + costLine(i));
        if (!i.reviewed())
            out.line(Out.DIM, indent + "Not yet checked by a mechanic: treat it as a guide.");
    }

    private static int rank(String likelihood) {
        return "high".equals(likelihood) ? 0 : "medium".equals(likelihood) ? 1 : 2;
    }

    /** The mechanic's layer: causes in order, how to confirm each, bulletin, information code hints. */
    public static void mechanicLines(Info i, DtcDb.Info table, Out out) {
        mechanicLines(i, table, i.unit, out);
    }

    /** reportedBy: the unit that actually gave the code on this car (the explanation's own unit is only a default). */
    public static void mechanicLines(Info i, DtcDb.Info table, String reportedBy, Out out) {
        out.line(Out.HEADING, "[" + i.code + "] " + (table != null && !table.text.isEmpty() ? table.text : i.title)
                + "  (reported by " + (reportedBy == null || reportedBy.isEmpty() ? i.unit : reportedBy) + ")");
        out.line("  Likely causes (our estimate, most likely first):");
        List<Cause> cs = new ArrayList<>(i.causes);
        cs.sort((a, b) -> Integer.compare(rank(a.likelihood), rank(b.likelihood)));   // stable
        int n = 0;
        for (Cause c : cs) {
            n++;
            out.line("    " + n + ". " + c.name + " [" + c.likelihood + "]");
            out.line("       Confirm: " + c.confirm);
            out.line(Out.DIM, "       Source: " + c.source);
        }
        if (!i.tsb.isEmpty()) out.line("  Ford bulletin / recall: " + i.tsb);
        for (String h : i.infHints) out.line("  Information code: " + h);
        if (!i.related.isEmpty()) out.line("  Related codes: " + String.join(", ", i.related));
        if (!i.safety.isEmpty()) out.line(Out.WARN, "  Safety: " + i.safety);
        if (table != null && !table.hint.isEmpty()) out.line(Out.DIM, "  Short hint: " + table.hint);
        out.line(Out.DIM, "  Based on: " + String.join(", ", i.tags) + ". "
                + (i.reviewed() ? "Reviewed by " + i.reviewedBy + " on " + i.date + "." : "Not yet checked by a mechanic."));
    }
}
