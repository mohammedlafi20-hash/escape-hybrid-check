package sim;

import com.fordtool.escape.core.*;

import java.io.File;
import java.util.*;
import java.util.zip.ZipFile;
import com.fordtool.escape.core.DtcExplainAccess;

/** ford_tool: every core feature against the simulated 2007 Escape Hybrid, plus fault scenarios for the What's wrong page. */
public class FordTest {
    static int fails = 0;
    static final StringBuilder all = new StringBuilder();

    static void check(boolean ok, String name) {
        System.out.println((ok ? "PASS  " : "FAIL  ") + name);
        if (!ok) fails++;
    }

    static Out quiet() {
        return (s, t) -> { };
    }

    static Out capture() {
        return (s, t) -> all.append(t).append('\n');
    }

    static Car connect(SimLink link, File root) throws Exception {
        Elm327 elm = new Elm327(link);
        elm.init("0");
        return new Car(elm, root, null, null);
    }

    static void deleteTree(File f) {
        File[] k = f.listFiles();
        if (k != null) for (File c : k) deleteTree(c);
        f.delete();
    }

    /** One scenario: the What's wrong result for a car changed by the given edits. */
    static Diag.Wrong wrong(File root, String name, String... edits) throws Exception {
        SimLink l = new SimLink();
        for (int i = 0; i < edits.length; i += 3) {
            Map<String, String> t = l.ecus.computeIfAbsent(edits[i], k -> new HashMap<>());
            if (edits[i + 2] == null) t.remove(edits[i + 1]);
            else t.put(edits[i + 1], edits[i + 2]);
        }
        Car c = connect(l, new File(root, name));
        StringBuilder page = new StringBuilder();
        Diag.Wrong w = Diag.whatsWrong(c, (s, t) -> page.append(t).append('\n'));
        HomeVerdict hv = HomeVerdict.of(true, w.level, w.headline, w.incomplete, w.doFirst);
        System.out.println("---- " + name + ": level " + w.level + ", incomplete " + w.incomplete + ", card [" + hv.tag + "] " + hv.head);
        for (String s : l.sent) {
            int svc = Integer.parseInt(s.split(" ")[1].substring(0, 2), 16);
            if (!Elm327.isReadService(svc)) check(false, name + ": non-read request sent " + s);
        }
        lastPage = page.toString();
        lastCard = hv;
        return w;
    }

    static String lastPage = "";
    static HomeVerdict lastCard;

    public static void main(String[] a) throws Exception {
        File root = new File(a.length > 0 ? a[0] : "ford_data");
        deleteTree(root);
        root.mkdirs();

        // ---- connection, VIN, profile ----
        SimLink link = new SimLink();
        Car car = connect(link, root);
        check(car.isEscapeHybrid() && car.profileNote.equals("from the VIN"), "profile Escape Hybrid from the VIN");
        check(SimData.VIN.equals(car.vin) && Integer.valueOf(2007).equals(car.year) && "Ford".equals(car.make), "VIN, year 2007, make Ford");
        check(Boolean.TRUE.equals(car.checkOk), "VIN check digit is valid");

        Diag.check(car, capture());
        check(all.toString().contains("Escape Hybrid data: 15 of 15 values readable"), "check: all hybrid values readable");
        check(all.toString().contains("745  Hybrid battery control (TBCM)") && all.toString().contains("answers a basic test message"), "check: battery unit answers");

        // ---- decoding ----
        Map<String, Double> h = Diag.hybrid(car, capture());
        check(Math.abs(h.get("soc") - 53.0) < 0.01, "charge 53 % (raw 87AE / 65536)");
        check(Math.abs(h.get("pack_v") - 330.0) < 0.01, "pack voltage 330 V (raw A8F6 x 1000 / 2^17)");
        check(Math.abs(h.get("mod_delta") - 0.15) < 1e-9, "module voltage difference 0.15 V (3 x 50 mV)");
        check(h.get("batt_t") == 32 && h.get("mod_tmax") == 34 && h.get("mod_tmin") == 30 && h.get("mod_tavg") == 32, "battery temperatures (byte - 40)");
        check(h.get("chg_lim") == 69 && h.get("dis_lim") == 69, "current limits 69 A (0x8A x 0.5)");
        check(Math.abs(h.get("aux_v") - 14.1) < 1e-9, "12 V from PID 42: 14.1 V");
        check(all.toString().contains("Battery charge: 53 %"), "battery notes printed");
        check(!EscHybrid.plausible("pack_v", 0) && !EscHybrid.plausible("soc", 120) && EscHybrid.plausible("batt_t", 45), "plausibility limits");

        // ---- codes ----
        SimLink lc = new SimLink();
        lc.ecus.get("7E0").put("03", "43020A810A96");
        lc.ecus.get("7E1").put("03", "43010A7A");
        Car cc = connect(lc, new File(root, "codes"));
        all.setLength(0);
        List<Diag.CodeEntry> codes = Diag.dtc(cc, capture(), null);
        StringBuilder cs = new StringBuilder();
        for (Diag.CodeEntry c : codes) cs.append(c.addr).append(':').append(c.code).append(' ');
        check(cs.toString().trim().equals("7E0:P0A81 7E0:P0A96 7E1:P0A7A"), "codes read from PCM and TCM: " + cs);
        check(all.toString().contains("16-0118") && all.toString().contains("14S19"), "code advice names the fan bulletin and the pump recall");
        check(DtcDb.info("P0AA6", true).level.equals("urgent") && DtcDb.info("P0420", true).text.contains("Catalyst"), "code table");
        check(DtcExplain.get("P0A81") != null && DtcExplain.get("P0A81").tsb.contains("5M6Z-10C659-B"), "explanation with the fan kit part number");
        check(DtcDb.info("P9999", true).text.contains("Escape Hybrid list"), "unknown code says so");

        // ---- What's wrong scenarios ----
        Diag.Wrong w = wrong(root, "healthy");
        check(w.level == 0 && w.codeCount == 0, "healthy car: no finding");
        check(lastCard.tone != 3, "healthy car: card not red");

        w = wrong(root, "fans", "7E0", "03", "43020A810A96", "745", "22A914", "62A9145C");
        check(w.level == 2 && w.headline.contains("cooling") && w.doFirst.contains("fans"), "fan codes, battery 52 C: check soon, cooling");
        check(lastPage.contains("16-0118"), "fan finding names the Ford bulletin");

        w = wrong(root, "fans_hot", "7E0", "03", "43010A81", "745", "22A914", "62A91466");
        check(w.level == 3 && w.headline.contains("far too hot"), "fan code and 62 C: garage now");

        w = wrong(root, "isolation", "7E0", "03", "43010AA6");
        check(w.level == 4 && lastCard.tag.equals("Do not drive") && lastPage.contains("orange"), "isolation fault: do not drive, orange-cable warning");

        w = wrong(root, "pump", "7E0", "03", "43011A0A", "7E1", "03", "43010A7A");
        check(w.level == 4 && w.headline.contains("coolant pump") && w.doFirst.contains("14S19"), "shutdown + inverter code: do not drive, pump recall");

        w = wrong(root, "inverter_only", "7E1", "03", "43010A7A");
        check(w.level == 3 && w.headline.contains("coolant pump"), "inverter code alone: garage now, pump first");

        w = wrong(root, "weak12v", "7E0", "03", "4302C1111A10", "7E0", "0142", "41422CEC");
        check(w.level == 3 && w.headline.contains("not being charged") && lastPage.contains("U0111"), "11.5 V with the engine turning, U0111 + P1A10: not charging first, garage");

        w = wrong(root, "12v_nocode", "7E0", "0142", "41422EE0");
        check(w.level == 3 && w.headline.contains("not being charged") && w.doFirst.contains("towed"), "12.0 V with the engine turning, no codes: garage, towed");

        w = wrong(root, "pack", "7E0", "03", "43010A7F", "745", "22A912", "62A91228", "745", "22A90F", "62A90F28");
        check(w.level == 3 && w.headline.contains("worn out") && lastPage.contains("20 A"), "pack code with 20 A limit: garage now");

        w = wrong(root, "pack_plain", "7E0", "03", "43010A7F");
        check(w.level == 3 && w.headline.contains("worn out"), "pack code alone: garage now, same as the code list");

        w = wrong(root, "cat", "7E0", "03", "43010420");
        check(w.level == 1 && lastCard.tag.equals("OK to drive"), "P0420 alone: OK to drive");

        w = wrong(root, "evap", "7E0", "03", "43010455");
        check(w.level == 1 && w.headline.contains("fuel cap"), "P0455: fuel cap");

        w = wrong(root, "unknown_ford", "7E0", "03", "43011A05");
        check(w.level == 2 && w.headline.contains("P1A05"), "Ford code without explanation still gets a finding");

        w = wrong(root, "battery_silent", "745", "224923", null, "745", "22490B", null, "745", "22A911", null, "745", "22A914", null,
                "745", "224911", null, "745", "22A912", null, "745", "22A90F", null);
        check(w.incomplete && w.level == 1 && lastCard.tone == 2 && lastCard.tag.equals("Not an all-clear") && lastPage.contains("UNKNOWN"), "battery data missing: incomplete, amber, never a green all-clear");
        check(lastPage.contains("adapter or the app") && lastPage.contains("FORScan"), "battery gap: may be the adapter or the app, says nothing good about the battery");

        w = wrong(root, "engine_silent", "7E0", "03", null, "7E0", "07", null, "7E0", "0A", null, "7E0", "1800FF00", null);
        check(w.incomplete && lastPage.contains("UNKNOWN"), "engine unit silent: codes UNKNOWN, incomplete");

        w = wrong(root, "hot_no_code", "745", "22A914", "62A91464");
        check(w.level == 3 && w.headline.contains("far too hot"), "battery 60 C without a code: garage now");

        w = wrong(root, "soc_low", "745", "224923", "6249233000");
        check(w.level == 2 && w.headline.contains("charge is very low"), "charge 19 %: very low");

        w = wrong(root, "not_ford", "7E0", "0902", "490201" + "4A54444B42323055333837313233343536", "745", "224923", null);
        check(w.incomplete && lastCard.tone != 1, "a car that is not an Escape Hybrid never gets a green card");

        // ---- every explained code, alone and in pairs: the verdict is never milder than the code's own explanation ----
        List<String> explained = new ArrayList<>();
        for (String[][] e : DtcExplainAccess.all()) explained.add(e[0][0]);
        int bad = 0, pairs = 0;
        for (String c1 : explained)
            for (String c2 : explained) {
                if (c2.compareTo(c1) < 0) continue;
                Set<String> set = new HashSet<>(Arrays.asList(c1, c2));
                int need = Math.max(DtcExplain.get(c1).driveLevel, DtcExplain.get(c2).driveLevel);
                for (Map<String, Double> live : Arrays.asList(h, null)) {
                    pairs++;
                    if (Findings.summarize(set, live, null).level < need) {
                        bad++;
                        if (bad < 5) System.out.println("milder than the explanation: " + set + " live=" + (live != null));
                    }
                }
            }
        check(bad == 0, pairs + " code combinations: verdict never milder than an explanation (" + explained.size() + " explained codes)");

        // ---- no VIN: found from the battery data ----
        SimLink l4 = new SimLink();
        l4.reportVin = false;
        Car c4 = connect(l4, root);
        check(c4.isEscapeHybrid() && c4.profileNote.contains("no VIN"), "Escape Hybrid found from the battery data without a VIN");

        // ---- trip with a new code, then the report ----
        SimLink lt = new SimLink();
        Car ct = connect(lt, root);
        lt.addCodeAfter = lt.calls + 300;
        TripLog trip = new TripLog(ct, "stop safely now on the highway", 1, false, null);
        Thread th = new Thread(() -> {
            try {
                Thread.sleep(400);
                trip.marker();
                Thread.sleep(2600);
                trip.stop();
            } catch (InterruptedException ignored) {
            }
        });
        th.start();
        File data = trip.run(quiet());
        th.join();
        String ev = new String(java.nio.file.Files.readAllBytes(new File(data.getPath().replace("_data.csv", "_events.csv")).toPath()));
        check(ev.contains("marker 1") && ev.contains("code_new") && ev.contains("P0A7A"), "trip: marker and the new code P0A7A recorded");
        String head = java.nio.file.Files.readAllLines(data.toPath()).get(0);
        check(head.contains("Battery charge (state of charge) (%)") && head.contains("Battery module voltage difference (V)"), "trip header has the battery columns");
        all.setLength(0);
        Report.write(data, capture());
        check(all.toString().contains("Serious codes among them: P0A7A"), "report: serious code named");
        check(all.toString().contains("Largest battery module voltage difference: 0.15 V"), "report: module voltage difference");

        // ---- read-only on every simulated car ----
        for (SimLink l : new SimLink[]{link, lc, l4, lt})
            for (String s : l.sent) {
                int svc = Integer.parseInt(s.split(" ")[1].substring(0, 2), 16);
                check(Elm327.isReadService(svc), "read only: " + s);
                if (!Elm327.isReadService(svc)) break;
            }
        boolean blocked = false;
        try {
            car.elm.query("04");
        } catch (Elm327.BlockedRequest e) {
            blocked = true;
        }
        check(blocked && !Elm327.isReadService(0x21) && Elm327.isReadService(0x22), "04 blocked; Toyota service 21 removed; 22 allowed");

        // ---- share ----
        Thread.sleep(1100);
        File zip = Share.build(root, data, false, "test device");
        try (ZipFile z = new ZipFile(zip)) {
            check(z.getEntry("manifest.txt") != null && z.getEntry("trip_summary.txt") != null, "share zip with manifest and trip summary");
        }

        // ---- the explanation table is consistent ----
        for (String code : new String[]{"P0A7F", "P0A80", "P0A7D", "P0A1F", "P0A81", "P0A96", "P0A7E", "P0AA6", "P0AA7", "P0A0A", "P0A95",
                "P0A27", "P0A7A", "P1A0A", "P1A10", "P1A13", "P1A0C", "P0A8D", "U0111", "P0171", "P0300", "P0420", "P0442", "P2111", "P0128", "P1285"}) {
            DtcExplain.Info ex = DtcExplain.get(code);
            check(ex != null && ex.driveLevel >= 1 && ex.driveLevel <= 4 && !ex.owner.contains("Prius") && !ex.owner.contains("Toyota"),
                    "explanation " + code);
        }
        // ---- 1.1 checks
        java.util.Map<String, Double> partial = new java.util.HashMap<>();
        partial.put("soc", 53.0);
        partial.put("aux_v", 14.1);
        check(EscHybrid.batteryUnreadable(partial), "1.1: one stray battery value is not 'battery read'");
        Findings.Summary ps = Findings.summarize(new java.util.LinkedHashSet<>(), partial, null);
        check(ps.keyUnread, "1.1: partial battery data is incomplete, not green");
        StringBuilder pp = new StringBuilder();
        Findings.print(new java.util.LinkedHashSet<>(), partial, null, false, (st, t) -> pp.append(t).append('\n'));
        check(!pp.toString().contains("DRIVE NORMALLY") && !pp.toString().contains("Safe to drive"), "1.1: no 'drive normally' next to an unknown battery");
        check(pp.toString().contains("NOT AN ALL-CLEAR"), "1.1: the header says not an all-clear");
        check(DtcExplain.get("P0A80").tell.startsWith("Code P0A80.") && !DtcExplain.get("P0A80").tell.contains("P0A7F"), "1.1: tell-the-mechanic names only its own code");
        check(DtcExplain.get("P2111").driveLevel == 3, "1.1: throttle fault is 'garage now'");
        check(DtcExplain.get("P0A7F").driveLevel == 3 && DtcDb.info("P0A7F", true).level.equals(DtcDb.URGENT), "1.1: worn-pack code agrees across screens");
        check(DtcExplain.get("P1A0D") != null, "1.1: P1A0D has an explanation");
        System.out.println(fails == 0 ? "ALL FORD CHECKS PASSED" : fails + " CHECKS FAILED");
        if (fails > 0) System.exit(1);
    }
}
