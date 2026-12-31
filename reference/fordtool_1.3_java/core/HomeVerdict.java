package com.fordtool.escape.core;

import java.util.ArrayList;
import java.util.List;

/**
 * The text of the home screen's verdict card, in one place so the phone screen and any text rendering of it
 * say exactly the same thing. tone: 0 neutral (not checked yet), 1 green, 2 amber, 3 red.
 */
public final class HomeVerdict {
    public final String tag, head, body;
    public final int tone;

    private HomeVerdict(String tag, String head, String body, int tone) {
        this.tag = tag;
        this.head = head;
        this.body = body;
        this.tone = tone;
    }

    /** First sentence or two of a "do first" text, short enough for the card. */
    static String firstPart(String s) {
        if (s == null) return "";
        s = s.trim();
        if (s.length() <= 230) return s;
        int cut = s.lastIndexOf(". ", 230);
        return cut > 60 ? s.substring(0, cut + 1) : s.substring(0, 227) + "...";
    }

    public static HomeVerdict of(boolean known, int level, String headline, boolean incomplete, String doFirst) {
        return of(known, level, headline, incomplete, doFirst, false, false);
    }

    /** cleared: the memory was emptied recently; brakesUnread: the brake computer did not answer. */
    public static HomeVerdict of(boolean known, int level, String headline, boolean incomplete, String doFirst, boolean cleared, boolean brakesUnread) {
        HomeVerdict v = make(known, level, headline, incomplete, doFirst, cleared);
        String add = known && brakesUnread && level < 4 ? " Brakes were not checked." : "";
        return new HomeVerdict(v.tag, v.head, v.body + add, v.tone);
    }

    /**
     * The card after something new was learned since the last full check: a code read, a guided test or a recording. It can only get stricter;
     * a new check replaces it. notes: remembered results; newCodes: codes of a later read that the check did not include.
     */
    public static int merged(int level, CarNotes notes, java.util.Collection<String> newCodes) {
        int m = Math.max(level, notes == null ? 0 : notes.level());
        for (String c : newCodes) {
            if (c.equals("P1000")) continue;
            DtcExplain.Info ex = DtcExplain.get(c);
            m = Math.max(m, ex != null ? ex.driveLevel : DtcDb.URGENT.equals(DtcDb.info(c, true).level) || c.startsWith("C") ? 3 : 2);
        }
        return m;
    }

    /** Headline that goes with merged(): empty when nothing is stricter than, or new to, the last check. */
    public static String mergedHeadline(int level, CarNotes notes, java.util.Collection<String> newCodes) {
        int m = merged(level, notes, newCodes);
        List<String> shown = new ArrayList<>(newCodes);
        shown.remove("P1000");
        if (!shown.isEmpty() && merged(0, null, shown) >= m) return "Codes found: " + String.join(", ", shown) + ". Tap Check again for the full advice";
        if (notes != null) for (CarNotes.Note n : notes.notes.values()) if (n.level == m && m > level) return n.title;
        return m > level ? "You reported a warning on the dashboard" : "";
    }

    private static HomeVerdict make(boolean known, int level, String headline, boolean incomplete, String doFirst, boolean cleared) {
        if (!known)
            return new HomeVerdict("Not checked yet", "What is wrong with the car?",
                    "Start the car (key to START and let go; the green car symbol shows READY), then tap Check the car. It reads every unit's codes "
                            + "and the hybrid data, and says what is wrong and whether you can drive.", 0);
        if (level <= 0) {
            if (cleared)
                return new HomeVerdict("Memory was emptied recently", "No fault found, but the car has not finished checking itself",
                        "Nothing found stops you driving. The car's fault memory was emptied recently: normal after a 12V battery change, but codes can also have been cleared to "
                                + "hide a fault. Check again after several days. Before buying: record a 15 minute drive and run the battery load test.", 2);
            if (incomplete)
                return new HomeVerdict("Not an all-clear", "No fault found, but the read is incomplete",
                        "Some units or code lists did not answer. Do not take this as an all-clear.", 2);
            return new HomeVerdict("Nothing found", "No stored faults found",
                    "Nothing found in the units that answered, and the live readings look normal. Not an all-clear on its own. "
                            + "If 'Stop safely now' or a red light has come on recently, do not rely on it.", 1);
        }
        if (level <= 1 && incomplete) {      // a gap in the data is never shown as green
            String first = firstPart(doFirst);
            return new HomeVerdict("Not an all-clear", headline == null || headline.isEmpty() ? "The read is incomplete" : headline,
                    DtcExplain.driveHint(1, true) + (first.isEmpty() ? "" : " First: " + first)
                            , 2);
        }
        String tag = level <= 1 ? "OK to drive" : level == 2 ? "Check soon" : level == 3 ? "Garage now" : "Do not drive";
        String head = headline == null || headline.isEmpty() ? DtcExplain.driveLabel(level) : headline;
        String first = firstPart(doFirst);
        String body = DtcExplain.driveHint(level) + (first.isEmpty() ? "" : " First: " + first)
                + (incomplete ? " Not everything could be read, so this may be incomplete." : "");
        return new HomeVerdict(tag, head, body, level <= 1 ? 1 : level == 2 ? 2 : 3);
    }
}
