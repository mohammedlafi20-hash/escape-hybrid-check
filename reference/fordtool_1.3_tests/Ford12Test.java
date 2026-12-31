package sim;

import com.fordtool.escape.core.*;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.*;

/** 1.2: what the real Prius taught us, checked on a simulated 2007 Escape Hybrid. */
public class Ford12Test {
    static int fails = 0;
    static File root;

    static void check(boolean ok, String name) {
        System.out.println((ok ? "PASS  " : "FAIL  ") + name);
        if (!ok) fails++;
    }

    static class R {
        String codes = "", page = "", copy = "";
        Diag.Wrong w;
        HomeVerdict v;
        Car car;
    }

    static R run(String name, SimLink l) throws Exception {
        R r = new R();
        r.car = FordTest.connect(l, new File(root, name));
        StringBuilder a = new StringBuilder(), b = new StringBuilder();
        List<String> un = new ArrayList<>();
        List<Diag.CodeEntry> es = Diag.dtc(r.car, (s, t) -> a.append(t).append('\n'), null, un);
        r.w = Diag.whatsWrong(r.car, (s, t) -> b.append(t).append('\n'));
        r.codes = a.toString();
        r.page = b.toString();
        r.copy = Diag.mechanicText(es, true, "car", r.w.page, un);
        r.v = HomeVerdict.of(true, r.w.level, r.w.headline, r.w.incomplete, r.w.doFirst);
        System.out.println("---- " + name + ": level " + r.w.level + " incomplete " + r.w.incomplete + " [" + r.v.tag + "] " + r.v.head);
        for (String s : l.sent) if (!Elm327.isReadService(Integer.parseInt(s.split(" ")[1].substring(0, 2), 16))) check(false, "non-read request " + s);
        return r;
    }

    static SimLink car(String... e) {
        SimLink l = new SimLink();
        for (int i = 0; i < e.length; i += 3) if (e[i + 2] == null) l.ecus.get(e[i]).remove(e[i + 1]); else l.ecus.get(e[i]).put(e[i + 1], e[i + 2]);
        return l;
    }

    static List<Guided.Row> pump(double a, double b, int n) {
        List<Guided.Row> r = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            Map<String, Double> m = new HashMap<>();
            m.put("mect", a + (b - a) * i / Math.max(1, n - 1));
            r.add(new Guided.Row(i * 2.0, i < 5 ? 0 : 1, m));
        }
        return r;
    }

    public static void main(String[] a) throws Exception {
        root = new File(a.length > 0 ? a[0] : "ford12_data");
        FordTest.deleteTree(root);
        root.mkdirs();

        // ---- Ford's own code list
        R r = run("healthy", new SimLink());
        check(r.w.level == 0 && !r.w.incomplete && r.v.tone == 1, "healthy car with all lists read: still green");
        r = run("hidden", car("7E1", "1800FF00", "58021A0AE30A0AE3", "745", "1800FF00", "58010A8163"));
        check(r.w.level == 4 && r.v.tone == 3 && r.codes.contains("P1A0A") && r.codes.contains("P0A0A") && r.codes.contains("P0A81"),
                "codes only in the transaxle and battery computers' own lists are found (1.1: green card)");
        check(r.codes.contains("only in Ford's own list (present now, asks for a warning light)"), "status byte E3 in words");
        check(r.copy.contains("P1A0A") && r.copy.contains("DO NOT DRIVE") && r.copy.contains("only in Ford's own list"), "copy for mechanic says where the code came from");
        // a real Ford reply (2005-2010 Focus engine computer, ELM327 v1.5 clone, ffclub.ru): 7 codes in 4 frames
        r = run("real_reply", car("7E0", "1800FF00", "58070400630460631260631549632121632122" + "63D900E3"));
        for (String c : "P0400 P0460 P1260 P1549 P2121 P2122 U1900".split(" ")) check(r.codes.contains(c), "real Ford reply decoded: " + c);
        r = run("cut_short", car("7E1", "1800FF00", "58031A0AE3"));
        check(!r.codes.contains("P1A0A") && r.w.incomplete, "own list cut short: no invented code, not green");
        r = run("refused", car("7E1", "1800FF00", "7F1811", "7E0", "1800FF00", "7F1811"));
        check(r.w.incomplete && r.v.tone == 2 && r.w.level <= 1 && r.codes.contains("NOT ruled out") && r.codes.contains("7F 18 11"), "own list refused: amber, with the reply for later");
        r = run("uds", car("7E1", "1800FF00", "7F1811", "7E1", "19020D", "59020D1A0A00090A7A0050"));
        check(r.codes.contains("P1A0A") && !r.codes.contains("P0A7A") && r.w.level == 4, "newer list (19 02): confirmed code found, 'test not run' record ignored");
        r = run("p1000", car("7E0", "1800FF00", "5801100063"));
        check(r.w.level == 0 && r.page.contains("P1000 is not a fault"), "P1000 is information, not a fault");
        r = run("pending", car("7E0", "07", "47010441"));
        check(r.page.contains("Pending only: P0441") && r.copy.contains("pending: seen, not confirmed yet"), "pending is said to be pending");
        r = run("since", car("7E0", "0120", "412080038011".replace("80038011", "8003C001"), "7E0", "0130", "413005", "7E0", "0131", "41310029"));
        check(r.page.contains("41 km and 5 warm-up(s)"), "km and warm-ups since the last clear, by any tool");

        // ---- units the adapter cannot reach
        SimLink only = new SimLink();
        only.ecus.remove("745");
        r = run("no_745", only);
        check(r.w.incomplete && r.v.tone == 2 && r.w.level == 1, "battery computer silent: amber, driving advice not raised by silence");
        Map<String, Double> h = Diag.hybrid(r.car, (s, t) -> { });
        check(h.get("pack_v") == null && Math.abs(h.get("pack_v_tcm") - 330) < 1 && h.get("mect") == 37, "without 745: pack 330 V and coolant 37 C from the transaxle computer");
        StringBuilder ck = new StringBuilder();
        Diag.check(r.car, (s, t) -> ck.append(t).append('\n'));
        check(ck.toString().contains("way 2  224923 -> NO DATA") && ck.toString().contains("can be the adapter") && !r.car.elm.oldFilter, "connection report shows what the adapter said for 745");
        SimLink old = new SimLink() {            // answers from 745 only when ATCF is used
            boolean cf = false;
            @Override public synchronized void send(byte[] d) throws IOException {
                String c = new String(d, StandardCharsets.US_ASCII).trim();
                if (c.startsWith("ATCF7")) cf = true;
                if (c.startsWith("ATCRA")) cf = false;
                super.send(d);
            }
            @Override String hook(String hd, String c, String reply) { return hd.equals("745") && !cf ? "NO DATA" : reply; }
        };
        Car oc = FordTest.connect(old, new File(root, "old"));
        ck.setLength(0);
        Diag.check(oc, (s, t) -> ck.append(t).append('\n'));
        check(oc.elm.oldFilter && ck.toString().contains("15 of 15"), "a clone that needs ATCF/ATCM: found and used");
        r = run("no_7E1", car("7E1", "03", null, "7E1", "07", null, "7E1", "0A", null, "7E1", "1800FF00", null));
        check(r.w.incomplete && r.page.contains("transaxle computer (7E1"), "transaxle computer gives no codes: said, amber");

        // ---- voltage scales
        r = run("scale", car("745", "22490B", "62490B2A3D"));
        check(Math.abs(Diag.hybrid(r.car, (s, t) -> { }).get("pack_v") - 330) < 1, "battery computer using the other scale (4x): still 330 V");

        // ---- wrong unit / late reply
        SimLink deaf = new SimLink() {
            @Override public synchronized void send(byte[] d) throws IOException {
                String c = new String(d, StandardCharsets.US_ASCII).trim();
                if (c.equals("ATSH7E1")) { calls++; sentAt(c); } else super.send(d);
            }
        };
        Elm327 e = new Elm327(deaf);
        e.init("0");
        e.setEcu("7E0");
        boolean threw = false;
        try { e.setEcu("7E1"); } catch (IOException x) { threw = true; }
        check(threw && e.cur == null, "adapter does not confirm the address: nothing is asked of the wrong unit");
        final int[] n = {0};
        SimLink late = new SimLink() {
            @Override String hook(String hd, String c, String reply) {
                if (hd.equals("7E0") && c.equals("03") && n[0]++ == 0) return "NO DATA";
                if (hd.equals("7E0") && c.equals("07") && n[0]++ == 1) return "43010441";     // late answer to 03
                return reply;
            }
        };
        late.ecus.get("7E0").put("03", "43010441");
        late.ecus.get("7E0").put("07", "47010455");
        Elm327 le = new Elm327(late);
        le.init("0");
        Map<String, List<String>> lc = Obd.readCodes(le, "7E0");
        check(lc.get("stored").equals(Arrays.asList("P0441")) && lc.get("pending").equals(Arrays.asList("P0455")), "late reply (seen on the Prius 12-23) is not taken as the next answer");

        // ---- 12 V, cold battery, electronics coolant
        r = run("key_on", car("7E0", "0142", "41422D50", "7E0", "010C", "410C0000"));
        check(r.w.level == 2 && r.w.headline.contains("start the car and check again"), "11.6 V with the engine not turning: start and check again (1.1: Garage now)");
        r = run("low_running", car("7E0", "0142", "41422D50"));
        check(r.w.level == 3, "11.6 V with the engine turning: garage now");
        r = run("no_pid42", car("7E0", "0142", null));
        check(Math.abs(Diag.hybrid(r.car, (s, t) -> { }).get("aux_v") - 12.6) < 0.01, "engine computer without the 12 V value: the adapter's own reading is used");
        r = run("cold", car("745", "22A914", "62A91430", "745", "224911", "62491132302F00", "745", "22A912", "62A91232"));
        check(r.w.level == 0 && r.v.tone == 1, "cold battery (8 C) with a 25 A limit: normal in winter (1.1: Check soon)");
        r = run("warm_limit", car("745", "22A912", "62A91232"));
        check(r.w.level == 2, "the same limit on a warm battery is still flagged");
        r = run("hot_coolant", car("7E1", "224983", "62498376"));
        check(r.w.level == 3 && r.w.headline.contains("coolant pump") && r.w.doFirst.contains("key at RUN"), "electronics coolant 78 C, no code: garage now, pump");
        for (String c : new String[]{"0A7C", "0A3C", "0A3E", "0A05"}) {
            r = run("P" + c, car("7E0", "03", "4301" + c));
            check(r.w.level == 3 && r.w.headline.contains("coolant pump") && DtcExplain.get("P" + c).tsb.contains("08-24-5"), "P" + c + ": pump first, garage now (1.1: unknown code)");
        }

        // ---- still read-only: every service number except the listed reads is refused, and so are other adapter commands
        int let = 0;
        StringBuilder which = new StringBuilder();
        Elm327 ro = r.car.elm;
        for (int i = 0; i < 256; i++) {
            try { ro.query(String.format("%02XFF00", i)); let++; which.append(String.format("%02X ", i)); } catch (Elm327.BlockedRequest x) { }
        }
        check(which.toString().trim().equals("01 02 03 06 07 09 0A 13 17 18 19 1A 22"), "only these services can be sent: " + which);
        for (String c : new String[]{"ATPP00SV00", "ATCSM0", "ATMA", "ATCF", "ATWS"}) {
            boolean b = false;
            try { ro.cmd(c, 500); } catch (Elm327.BlockedRequest x) { b = true; }
            check(b, "adapter command refused: " + c);
        }

        // ---- guided tests
        check(Guided.judge("pump", pump(40, 80, 150)).level.equals("FAIL"), "pump test: 80 C fails");
        check(Guided.judge("pump", pump(38, 41, 150)).level.equals("INCONCLUSIVE") && Guided.judge("pump", pump(38, 41, 150)).question != null, "pump test: steady 41 C asks whether the pump was heard");
        check(Guided.judge("pump", pump(30, 60, 150)).level.equals("CHECK"), "pump test: still climbing is a check");
        check(Guided.judge("pump", pump(38, 41, 25)).level.equals("INCONCLUSIVE"), "pump test: 40 s is too short");
        check(!Guided.judge("pump", pump(15, 20, 150)).level.equals("PASS"), "pump test: cold coolant proves nothing");
        check(Guided.judge("pump", new ArrayList<>()).level.equals("INCONCLUSIVE"), "pump test: no readings");
        Guided.fast = true;
        Car dc = FordTest.connect(car("7E1", "1800FF00", "58010AA6E3"), new File(root, "drive"));
        Guided.Verdict dv = Guided.run(dc, Guided.find("load"), (s, t) -> { }, Guided.live(dc));
        check(dv.reasons.get(0).startsWith("Not started. P0AA6"), "road test refused with P0AA6 in the own list");
        Guided.Verdict ar = Guided.afterRepair(dc, (s, t) -> { });
        check(!ar.level.equals("PASS"), "after-repair check never passes with P0AA6 stored");

        // ---- clearing
        WriteGate.settleMs = 0;
        Car mv = FordTest.connect(car("7E0", "03", "43010441", "7E0", "010D", "410D14"), new File(root, "moving"));
        WriteGate.unlock("MECHANIC");
        String no = "";
        try { WriteGate.prepare(mv, Arrays.asList(WriteGate.Unit.ENGINE), false, (s, t) -> { }); } catch (IOException x) { no = x.getMessage(); }
        check(no.contains("moving"), "clear refused while the car moves");
        Car sil = FordTest.connect(car("7E0", "03", "43010441", "745", "1800FF00", null, "745", "224923", null), new File(root, "warn"));
        WriteGate.Plan pl = WriteGate.prepare(sil, Arrays.asList(WriteGate.Unit.ENGINE), false, (s, t) -> { });
        check(pl.text.contains("nobody has seen yet"), "clear warns when hybrid codes could not be read");
        WriteGate.lock();

        // ---- parked watch, continuing after a lost link, unread lists
        SimLink wl = new SimLink();
        Car wc = FordTest.connect(wl, new File(root, "watch"));
        wl.addCodeAfter = -1;
        TripLog t1 = new TripLog(wc, "PARKED WATCH. ", 1, false, null);
        t1.setWatch();
        t1.sampleSleepMs = 50;
        stopLater(t1, 1500);
        File d1 = t1.run((s, t) -> { });
        wl.ecus.get("7E1").put("1800FF00", "58011A0AE3");              // appears while the link is down
        TripLog t2 = new TripLog(wc, "part 2", 1, false, null);
        t2.continueFrom(t1);
        final Map<String, String> tab = wl.ecus.get("7E0");
        new Thread(() -> { try { Thread.sleep(1200); tab.put("07", "7F0711"); } catch (InterruptedException x) { } }).start();
        stopLater(t2, 2500);
        File d2 = t2.run((s, t) -> { });
        String ev = text(d2, "_events.csv"), info = text(d2, "_info.txt");
        check(ev.contains("code_new") && ev.contains("P1A0A") && ev.contains("found after reconnecting"), "a code that appeared while disconnected is reported as new");
        check(ev.contains("freeze_frame"), "freeze frame asked for after the new code");
        check(info.contains("NOT READ at the end (unknown): 7E0 pending"), "a list missing at the end is said to be unknown");
        check(java.nio.file.Files.readAllLines(d1.toPath()).get(0).contains("Motor electronics coolant temp (C)"), "trips record the electronics coolant");

        // ---- full read with the data search
        Car fr = FordTest.connect(new SimLink(), new File(root, "full"));
        String full = new String(java.nio.file.Files.readAllBytes(Diag.readAll(fr, (s, t) -> { }).toPath()), StandardCharsets.UTF_8);
        check(full.contains("7E1: 4 data numbers answer") && full.contains("4983=4D"), "full read lists every data number that answers");

        // ---- a normal (not hybrid) Escape
        SimLink gas = new SimLink();
        gas.ecus.remove("745");
        gas.ecus.remove("7E1");
        String gv = "1FMCU93Z47KA00001";
        StringBuilder hx = new StringBuilder("490201");
        for (char c : gv.toCharArray()) hx.append(String.format("%02X", (int) c));
        gas.ecus.get("7E0").put("0902", hx.toString());
        r = run("gas", gas);
        check(!r.car.isEscapeHybrid() && r.v.tone != 1 && r.page.contains("NOT a verdict"), "petrol Escape: recognised as not hybrid, never green");

        System.out.println(fails == 0 ? "ALL 1.2 CHECKS PASSED" : fails + " CHECKS FAILED");
        System.exit(fails == 0 ? 0 : 1);
    }

    static void stopLater(TripLog t, long ms) {
        new Thread(() -> { try { Thread.sleep(ms); t.stop(); } catch (InterruptedException x) { } }).start();
    }

    static String text(File d, String suf) throws IOException {
        return new String(java.nio.file.Files.readAllBytes(new File(d.getPath().replace("_data.csv", suf)).toPath()), StandardCharsets.UTF_8);
    }
}
