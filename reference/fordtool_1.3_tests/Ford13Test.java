package sim;

import com.fordtool.escape.core.*;
import java.io.File;
import java.util.*;
import java.util.regex.*;

/** The findings of the blind test round of 1.2, each as a check on 1.3. */
public class Ford13Test {
    static int bad = 0, n = 0;
    static File root;
    static final Out QUIET = (s, t) -> { };

    static void check(boolean ok, String what) {
        n++;
        if (!ok) bad++;
        System.out.println((ok ? "PASS  " : "FAIL  ") + what);
    }

    static final Pattern DRIVES = Pattern.compile("(drive|driving) only to a garage|only to a garage|drive gently|you can drive|ok to drive|fine to drive|gentle trip|short trips|drive straight to|go straight to a garage|safe to drive",
            Pattern.CASE_INSENSITIVE);

    /** A code as the hex of a reply. */
    static String hex(String c) {
        return String.format("%04X", "PCBU".indexOf(c.charAt(0)) << 14 | Integer.parseInt(c.substring(1), 16));
    }

    static SimLink own(String unit, String... codes) {
        SimLink l = new SimLink();
        StringBuilder sb = new StringBuilder("58" + String.format("%02X", codes.length));
        for (String c : codes) sb.append(hex(c)).append("E3");
        l.ecus.get(unit).put("1800FF00", sb.toString());
        return l;
    }

    /** Every code that has an explanation. */
    static List<String> explained() {
        List<String> l = new ArrayList<>();
        for (char f : "PCBU".toCharArray()) for (int i = 0; i < 0x4000; i++) {
            String c = f + String.format("%04X", i);
            if (DtcExplain.get(c) != null) l.add(c);
        }
        return l;
    }

    static HomeVerdict card(Diag.Wrong w) {
        return HomeVerdict.of(true, w.level, w.headline, w.incomplete, w.doFirst, w.cleared, w.brakesUnread);
    }

    static Diag.Wrong go(Car c) throws Exception {
        return Diag.whatsWrong(c, QUIET);
    }

    static Car car(SimLink l, String name) throws Exception {
        return FordTest.connect(l, new File(root, name));
    }

    static String copy(Car c, Diag.Wrong w) throws Exception {
        return Diag.mechanicText(w.entries, true, c.title(), w.page, w.unread, Diag.clearNote(c), CarNotes.load(c.folder));
    }

    public static void main(String[] a) throws Exception {
        root = java.nio.file.Files.createTempDirectory("ford13").toFile();
        Guided.fast = true;

        // ---- brakes
        for (String b : new String[]{"C1478", "C1479", "C1480", "C1481", "C1095"}) {
            Car c = car(own("760", b), "brake_" + b);
            Diag.Wrong w = go(c);
            check(w.level == 4 && w.headline.toLowerCase().contains("brake") && card(w).tone == 3, b + ": do not drive, and the headline says brakes [" + w.headline + "]");
            check(!w.page.contains("comes from a hybrid or engine fault"), b + ": no claim that the red light is a hybrid fault");
            Guided.Verdict v = Guided.run(c, Guided.find("load"), QUIET, Guided.live(c));
            check(v.reasons.get(0).startsWith("Not started"), b + ": the road test does not start");
        }
        Diag.Wrong w = go(car(own("760", "C1234"), "brake_unknown"));
        check(w.level >= 3 && w.headline.toLowerCase().contains("brake"), "unexplained brake code: at least garage now [" + w.headline + "]");
        SimLink sil = new SimLink();
        sil.ecus.remove("760");
        w = go(car(sil, "brake_silent"));
        check(card(w).body.contains("Brakes were not checked") && w.page.contains("Brakes were not checked"), "silent brake computer is said on the card and the page");

        // ---- what the driver saw
        Car c = car(new SimLink(), "seen_stop");
        CarNotes.setSeen(c.folder, CarNotes.STOP);
        w = go(c);
        check(w.level >= 3 && card(w).tone == 3, "'Stop safely now' seen, no codes: never green, garage [" + w.headline + "]");
        check(copy(c, w).contains("Stop safely now"), "the mechanic text says what the driver saw");
        c = car(new SimLink(), "seen_brake");
        CarNotes.setSeen(c.folder, CarNotes.BRAKE);
        w = go(c);
        check(w.level == 4, "red BRAKE light seen, no codes: do not drive [" + w.headline + "]");
        c = car(own("7E0", "P0A0A"), "crash");
        CarNotes.setSeen(c.folder, CarNotes.CRASH);
        w = go(c);
        check(w.level == 4 && w.page.toLowerCase().contains("switch"), "safety loop after a crash: names the safety switches");
        check(w.page.toLowerCase().contains("smell"), "and warns about fuel smell before a reset");

        // ---- check-engine light on, codes unread
        SimLink mil = new SimLink();
        mil.ecus.get("7E0").put("0101", "410183076504");
        w = go(car(mil, "mil"));
        check(w.level >= 2 && card(w).tone >= 2 && w.headline.contains("light is on"), "light on with no readable code: never green");

        // ---- remembered results
        c = car(new SimLink(), "remember");
        CarNotes.put(c.folder, "test:charge12v", 3, "Test '12 V charging under load': FAIL. Not charging", "Have it towed.");
        w = go(c);
        check(w.level >= 3 && card(w).tone == 3 && w.page.contains("charging under load"), "a failed test stays on the next check");
        check(copy(c, w).contains("charging under load"), "and in the mechanic text");
        check(HomeVerdict.merged(0, CarNotes.load(c.folder), new ArrayList<>()) == 3, "and on the home card at once");
        CarNotes.dismiss(c.folder);
        check(go(c).level == 0, "gone after 'forget old results'");
        check(HomeVerdict.merged(0, null, Arrays.asList("P0AA6")) == 4, "a serious code of a later read turns the card red");

        // ---- guided test runs end to end: answers and memory
        c = car(new SimLink(), "pump_yes");
        Guided.Test pump = Guided.find("pump");
        Guided.Verdict v = Guided.run(c, pump, QUIET, Guided.live(c));
        check(!v.level.equals("PASS"), "pump test alone never passes: " + v.level);
        if (v.question != null) {
            Guided.answer(c, pump, v, 0, QUIET);
            check(v.level.equals("CHECK") && CarNotes.load(c.folder).notes.containsKey("test:pump"), "pump not noticed: CHECK and remembered");
            v = Guided.run(c, pump, QUIET, Guided.live(c));
            Guided.answer(c, pump, v, -1, QUIET);
            check(!v.level.equals("PASS"), "not sure: never a pass");
        } else check(false, "the pump test asks its question");

        // ---- consistency of the driving advice, over many code pairs
        List<String> all = new ArrayList<>(explained());
        all.addAll(Arrays.asList("P1A05", "U0111", "C1234", "P0562"));
        Map<String, Integer> hits = new TreeMap<>();
        int pages = 0, sorted = 0;
        for (String x : all)
            for (String y : all) {
                Set<String> codes = new LinkedHashSet<>(Arrays.asList(x, y));
                Map<String, Double> live = new HashMap<>();
                live.put("aux_v", 14.0); live.put("rpm", 1150.0); live.put("soc", 53.0); live.put("pack_v", 330.0); live.put("mect", 40.0);
                live.put("mod_tmax", 30.0); live.put("mod_tmin", 28.0); live.put("chg_lim", 69.0); live.put("dis_lim", 69.0); live.put("mod_delta", 0.1);
                Findings.Context ctx = new Findings.Context();
                List<Findings.Finding> fs = Findings.analyze(codes, live, new ArrayList<>(), ctx);
                int prev = 9;
                for (Findings.Finding q : fs) {
                    int l = q.confidence.equals("gap") ? 0 : q.level;
                    if (l > prev) sorted++;
                    prev = l;
                }
                StringBuilder sb = new StringBuilder();
                Findings.print(codes, live, new ArrayList<>(), ctx, (s, t) -> sb.append(t).append('\n'));
                if (Findings.summarize(codes, live, new ArrayList<>(), ctx).level < 4) continue;
                pages++;
                Matcher m = DRIVES.matcher(sb);
                while (m.find()) {
                    String near = sb.substring(Math.max(0, m.start() - 70), Math.min(sb.length(), m.end() + 30)).replace('\n', ' ');
                    hits.merge(near, 1, Integer::sum);
                }
            }
        check(sorted == 0, "findings are always sorted strictest first");
        check(hits.isEmpty(), pages + " 'do not drive' pages: none also says how to drive (" + hits.size() + " phrases)");
        int k = 0;
        for (Map.Entry<String, Integer> e : hits.entrySet()) if (k++ < 12) System.out.println("      " + e.getValue() + "x ..." + e.getKey());

        for (String x : new String[]{"C1478", "P0AA6", "P0A0A", "P1285", "P1A0A"}) {
            Set<String> one = new LinkedHashSet<>(Arrays.asList(x));
            StringBuilder sb = new StringBuilder();
            Findings.print(one, null, new ArrayList<>(), new Findings.Context(), (s, q) -> sb.append(q).append('\n'));
            boolean says = sb.toString().contains("brakes and the steering normally keep working");
            check(says == x.equals("P1A0A") && !DtcExplain.driveHint(4).contains("brake"), x + ": 'you can still brake, one restart' only for a hybrid shutdown: " + says);
        }

        // ---- text facts
        StringBuilder t = new StringBuilder();
        for (String x : explained()) {
            DtcExplain.Info i = DtcExplain.get(x);
            t.append(x).append(' ').append(i.title).append(i.owner).append(i.driveText).append(i.tell).append(i.safety).append('\n');
        }
        check(!t.toString().toLowerCase().contains("behind the rear seat"), "no Prius battery intake left");
        check(!DtcExplain.get("P0AA6").tell.toLowerCase().contains("compressor"), "P0AA6 no longer sends the mechanic to the A/C compressor");
        check(!DtcExplain.get("P0AA7").owner.equals(DtcExplain.get("P0AA6").owner), "P0AA7 has its own explanation");
        check(DtcExplain.get("P1A13").driveText.contains("cannot test your brakes") || !DtcExplain.get("P1A13").driveText.contains("Normal brakes still work"), "P1A13 makes no promise about the brakes");
        for (String x : new String[]{"P1A0C", "P1A0F"}) check(DtcExplain.get(x).driveLevel == 4, x + ": do not drive");
        for (String x : new String[]{"P2105", "P2110", "P0A08", "P0A09"}) check(DtcExplain.get(x) != null && DtcExplain.get(x).driveLevel >= 3, x + ": at least garage now");

        // ---- engine overheating now, 0 A limit, 65 C
        SimLink hot = new SimLink();
        hot.ecus.get("7E0").put("0105", "4105A5");
        w = go(car(hot, "hot"));
        check(w.level == 4 && w.headline.contains("overheating") && w.page.contains("coolant cap"), "engine at 125 C: do not drive, cap warning");
        SimLink zero = new SimLink();
        zero.ecus.get("745").put("22A912", "62A91200");
        zero.ecus.get("745").put("22A90F", "62A90F00");
        check(go(car(zero, "zero")).level >= 2, "0 A battery limit is a finding, not 'no data'");
        SimLink c65 = new SimLink();
        c65.ecus.get("7E1").put("224983", "62498369");
        check(go(car(c65, "c65")).level == 0, "exactly 65 C is normal");

        // ---- memory emptied
        SimLink p1000 = new SimLink();
        p1000.ecus.get("7E0").put("03", "43011000");
        p1000.ecus.get("7E0").remove("0101");
        w = go(car(p1000, "p1000"));
        check(card(w).tone == 2 && card(w).tag.contains("emptied"), "P1000 with the readiness reply lost: amber, memory emptied");

        // ---- nothing but reads, whatever was asked above
        System.out.println(n + " checks, " + bad + " failed");
        System.exit(bad == 0 ? 0 : 1);
    }
}
