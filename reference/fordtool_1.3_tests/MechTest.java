package sim;

import com.fordtool.escape.core.*;

import java.io.File;
import java.util.*;

/** ford_tool: Mechanic mode (write gate, snapshot, audit log, clear, transaxle switch) and the guided tests, on the simulated Escape Hybrid. */
public class MechTest {
    static int fails = 0;

    static void check(boolean ok, String name) {
        System.out.println((ok ? "PASS  " : "FAIL  ") + name);
        if (!ok) fails++;
    }

    /** A simulated car that answers clear requests. */
    static class SimClear extends SimLink {
        final Map<String, String> refuse = new HashMap<>();      // header -> negative reply
        final Set<String> silentUnits = new HashSet<>();
        final Map<String, Map<String, String>> afterClear = new HashMap<>();   // header -> table entries set by a clear

        @Override
        String hook(String header, String c, String reply) {
            if (c.equals("04") || c.equals("14FF00")) {
                if (silentUnits.contains(header)) return "NO DATA";
                if (refuse.containsKey(header)) return refuse.get(header);
                Map<String, String> t = ecus.get(header);
                Map<String, String> after = afterClear.get(header);
                if (after != null) t.putAll(after);
                return c.equals("04") ? "44" : "54FF00";
            }
            return reply;
        }

        long count(String header, String req) {
            return sent.stream().filter(s -> s.equals(header + " " + req)).count();
        }
    }

    static SimClear newCar() {
        SimClear l = new SimClear();
        l.ecus.get("7E0").put("03", "43010420");           // P0420 on the engine unit
        l.ecus.get("7E1").put("03", "43010A7A");           // P0A7A on the transaxle unit
        l.afterClear.put("7E0", map("03", "4300"));
        l.afterClear.put("7E1", map("03", "4300"));
        return l;
    }

    static Map<String, String> map(String... kv) {
        Map<String, String> m = new HashMap<>();
        for (int i = 0; i < kv.length; i += 2) m.put(kv[i], kv[i + 1]);
        return m;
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

    static Out quiet() {
        return (s, t) -> { };
    }

    static String read(File f) throws Exception {
        return new String(java.nio.file.Files.readAllBytes(f.toPath()), "UTF-8");
    }

    static boolean blocked(Elm327 e, String req) {
        try {
            e.query(req);
            return false;
        } catch (Elm327.BlockedRequest b) {
            return true;
        } catch (Exception x) {
            return false;
        }
    }

    public static void main(String[] a) throws Exception {
        File root = new File(a.length > 0 ? a[0] : "mech_data");
        deleteTree(root);
        root.mkdirs();
        WriteGate.settleMs = 0;
        WriteGate.lock();

        // ---- 1. locked by default: nothing can be written ----
        SimClear link = newCar();
        Car car = connect(link, new File(root, "c1"));
        Elm327 elm = car.elm;
        check(!WriteGate.isOn(), "Mechanic mode is locked at start");
        check(blocked(elm, "04") && blocked(elm, "14FF00") && blocked(elm, "08") && blocked(elm, "2E0000") && blocked(elm, "3101"),
                "locked: query() refuses clear, test and write services");
        try {
            elm.cmd("04");
            check(false, "cmd(04) refused");
        } catch (Elm327.BlockedRequest b) {
            check(true, "cmd(04) refused");
        }
        try {
            WriteGate.prepare(car, Arrays.asList(WriteGate.Unit.ENGINE), false, quiet());
            check(false, "prepare refused while locked");
        } catch (Elm327.BlockedRequest b) {
            check(true, "prepare refused while locked");
        }
        check(!WriteGate.unlock("mechanic") && !WriteGate.unlock("") && !WriteGate.unlock(null) && !WriteGate.isOn(), "wrong unlock word does nothing");
        check(!WriteGate.unlockBrake("TCM"), "transaxle switch cannot be turned on while locked");
        check(link.sent.stream().noneMatch(s -> s.endsWith(" 04") || s.endsWith(" 14FF00")), "nothing was sent to the car so far");

        // a ticket forged by reflection still cannot send while locked
        try {
            java.lang.reflect.Constructor<?> k = null;
            for (java.lang.reflect.Constructor<?> cc : WriteGate.Ticket.class.getDeclaredConstructors())
                if (cc.getParameterCount() == 1) k = cc;
            k.setAccessible(true);
            WriteGate.Plan fake = null;
            for (java.lang.reflect.Constructor<?> pc : WriteGate.Plan.class.getDeclaredConstructors()) {
                pc.setAccessible(true);
                fake = (WriteGate.Plan) pc.newInstance(car);
            }
            fake.units.add(WriteGate.Unit.ENGINE);
            WriteGate.Ticket forged = (WriteGate.Ticket) k.newInstance(fake);
            elm.setEcu("7E0");
            try {
                elm.writeOnce(forged, WriteGate.Unit.ENGINE, 2000);
                check(false, "forged ticket refused while locked");
            } catch (Elm327.BlockedRequest b) {
                check(true, "forged ticket refused while locked");
            }
        } catch (Exception e) {
            check(false, "reflection setup: " + e);
        }

        // ---- 2. unlock, prepare, snapshot ----
        check(WriteGate.unlock("MECHANIC") && WriteGate.isOn(), "unlock with the typed word");
        check(WriteGate.minutesLeft() > 0 && WriteGate.minutesLeft() <= 30, "30 minute timer");
        try {
            WriteGate.prepare(car, Arrays.asList(WriteGate.Unit.ENGINE), true, quiet());
            check(false, "prepare refused while a trip is recorded");
        } catch (Elm327.BlockedRequest b) {
            check(b.getMessage().contains("trip"), "prepare refused while a trip is recorded");
        }
        WriteGate.Plan plan = WriteGate.prepare(car, Arrays.asList(WriteGate.Unit.ENGINE, WriteGate.Unit.TRANSAXLE), false, quiet());
        check(plan.units.size() == 1 && plan.skipped.containsKey(WriteGate.Unit.TRANSAXLE), "engine in the plan; transaxle skipped without its switch");
        check(plan.codes.get(WriteGate.Unit.ENGINE).contains("P0420"), "plan lists P0420 for the engine unit");
        check(plan.snapshot != null && plan.snapshot.exists() && plan.snapshot.length() > 100, "snapshot file saved");
        String snap = read(plan.snapshot);
        check(snap.contains("CODE|7E0|P0420") && snap.contains("FREEZE FRAME") && snap.contains("READINESS"),
                "snapshot has codes, readiness and freeze frame");
        check(link.sent.stream().noneMatch(s -> s.endsWith(" 04") || s.endsWith(" 14FF00")), "prepare sent nothing that changes the car");
        check(plan.text.contains("P0420") && plan.text.contains("freeze frame") && plan.text.contains("readiness"),
                "confirmation text lists codes and what is lost");
        check(WriteGate.confirm(plan, "clear") == null && WriteGate.confirm(plan, "") == null && WriteGate.confirm(null, "CLEAR") == null,
                "wrong confirmation word gives no ticket");
        WriteGate.Plan emptyPlan = WriteGate.prepare(car, Arrays.asList(WriteGate.Unit.ENGINE), false, quiet());
        WriteGate.Ticket t = WriteGate.confirm(plan, "CLEAR");
        check(t != null, "typed CLEAR gives a ticket");
        check(WriteGate.confirm(plan, "CLEAR") == null, "a plan is confirmed only once");
        // 2.1: the ticket belongs to the car it was confirmed for
        SimClear otherLink = newCar();
        Car otherCar = connect(otherLink, new File(root, "c_other"));
        try {
            WriteGate.execute(otherCar, t, quiet());
            check(false, "a ticket is refused for another car");
        } catch (Elm327.BlockedRequest b) {
            check(b.getMessage().contains("different car"), "a ticket is refused for another car");
        }
        check(otherLink.sent.stream().noneMatch(x -> x.endsWith(" 04") || x.endsWith(" 14FF00")), "nothing was sent to the other car");
        try {
            WriteGate.execute(null, t, quiet());
            check(false, "a ticket is refused with no car");
        } catch (Elm327.BlockedRequest b) {
            check(true, "a ticket is refused with no car");
        }

        // ---- 3. execute: one send per unit, audit before and after, re-read ----
        link.afterClear.get("7E0").put("03", "43010420");        // engine: P0420 comes straight back (hard fault)
        StringBuilder log = new StringBuilder();
        WriteGate.Result res = WriteGate.execute(car, t, (s, x) -> log.append(x).append('\n'));
        check(link.count("7E0", "04") == 1, "exactly one clear sent to the chosen unit");
        check(link.count("7E1", "04") == 0, "the transaxle unit was not touched");
        WriteGate.UnitResult hyb = res.units.get(0);
        check(hyb.status == WriteGate.Status.ACCEPTED && hyb.back.contains("P0420"), "engine: accepted, P0420 came back at once");
        check(log.toString().contains("came back at once"), "screen says which code came back");
        List<String> audit = AuditLog.lines(car.folder);
        int iIntent = -1, iResult = -1;
        for (int i = 0; i < audit.size(); i++) {
            if (audit.get(i).contains("| INTENT | 7E0 |") && iIntent < 0) iIntent = i;
            if (audit.get(i).contains("| RESULT | 7E0 |") && iResult < 0) iResult = i;
        }
        check(iIntent >= 0 && iResult > iIntent, "audit log has INTENT before RESULT for the engine unit");
        check(audit.stream().filter(l -> l.contains("| INTENT |")).count() == 1, "one INTENT line (one unit)");
        check(AuditLog.lastClear(car.folder) != null && AuditLog.lastClear(car.folder)[1].contains("7E0"), "last clear is found in the audit log");
        check(Diag.clearNote(car) != null && Diag.clearNote(car).contains("cleared with this app"), "clear note for What's wrong and Copy");
        check(Diag.mechanicText(new ArrayList<>(), true, "car", null, null, Diag.clearNote(car)).contains("cleared with this app")
                && !Diag.mechanicText(new ArrayList<>(), true, "car", null, null, Diag.clearNote(car)).contains("has not cleared anything"),
                "copy text names the clear and no longer says nothing was cleared");

        // 1.1: the adapter is aimed at the unit again right before the clear, and nothing goes out as a broadcast
        int at04 = link.allCmds.indexOf("04");
        boolean aimed = false;
        for (int k = Math.max(0, at04 - 4); k < at04; k++) if (link.allCmds.get(k).equals("ATSH7E0")) aimed = true;
        check(at04 > 0 && aimed, "the unit address is set again right before the clear");
        check(link.sent.stream().noneMatch(x -> x.startsWith("7DF 04")), "no clear was ever sent to every unit (7DF)");

        // the ticket cannot send a second time
        long before7E0 = link.count("7E0", "04");
        WriteGate.Result again = WriteGate.execute(car, t, quiet());
        check(link.count("7E0", "04") == before7E0 && again.sent() == 0, "a used ticket never sends again");

        // ---- 4. refusals and silence are never retried ----
        SimClear l2 = newCar();
        l2.refuse.put("7E0", "7F0422");
        l2.silentUnits.add("7E1");
        Car c2 = connect(l2, new File(root, "c2"));
        WriteGate.unlock("MECHANIC");
        WriteGate.unlockBrake("TCM");
        WriteGate.Plan p2 = WriteGate.prepare(c2, Arrays.asList(WriteGate.Unit.ENGINE, WriteGate.Unit.TRANSAXLE), false, quiet());
        WriteGate.Result r2 = WriteGate.execute(c2, WriteGate.confirm(p2, "CLEAR"), quiet());
        check(r2.units.get(1).status == WriteGate.Status.NO_ANSWER && l2.count("7E1", "04") == 1, "no answer: sent once, not repeated");
        check(r2.units.get(0).status == WriteGate.Status.REFUSED && r2.units.get(0).note.contains("conditions not correct") && l2.count("7E0", "04") == 1,
                "refusal 7F 04 22 reported in words and not repeated");
        check(!AuditLog.lines(c2.folder).stream().anyMatch(l -> l.contains("ACCEPTED")), "no ACCEPTED line when nothing was accepted");

        // ---- 5. the transaxle unit needs its own switch ----
        SimClear l3 = newCar();
        Car c3 = connect(l3, new File(root, "c3"));
        WriteGate.lock();
        WriteGate.unlock("MECHANIC");
        try {
            WriteGate.prepare(c3, Arrays.asList(WriteGate.Unit.TRANSAXLE), false, quiet());
            check(false, "transaxle refused without its switch");
        } catch (Elm327.BlockedRequest b) {
            check(b.getMessage().contains("transaxle unit switch"), "transaxle refused without its switch");
        }
        check(!WriteGate.unlockBrake("tcm") && WriteGate.unlockBrake("TCM") && WriteGate.brakeAllowed(), "transaxle switch needs the word TCM");
        WriteGate.Plan p3 = WriteGate.prepare(c3, Arrays.asList(WriteGate.Unit.TRANSAXLE), false, quiet());
        check(p3.units.contains(WriteGate.Unit.TRANSAXLE) && p3.text.contains("EXPERIMENTAL"), "transaxle plan carries the experimental warning");
        WriteGate.Ticket t3 = WriteGate.confirm(p3, "CLEAR");
        WriteGate.lock();
        WriteGate.Result r3 = WriteGate.execute(c3, t3, quiet());
        check(l3.count("7E1", "04") == 0 && r3.sent() == 0, "locking Mechanic mode after the confirmation stops the send");
        WriteGate.unlock("MECHANIC");
        check(!WriteGate.brakeAllowed(), "unlocking again turns the transaxle switch off");
        WriteGate.unlockBrake("TCM");
        WriteGate.Plan p3b = WriteGate.prepare(c3, Arrays.asList(WriteGate.Unit.TRANSAXLE), false, quiet());
        WriteGate.Result r3b = WriteGate.execute(c3, WriteGate.confirm(p3b, "CLEAR"), quiet());
        check(l3.count("7E1", "04") == 1 && r3b.units.get(0).status == WriteGate.Status.ACCEPTED, "transaxle clear: sent once with its switch on");

        // ---- 6. other refusals ----
        Car c4 = connect(newCar(), new File(root, "c4"));
        c4.elm.craOk = false;
        WriteGate.unlock("MECHANIC");
        try {
            WriteGate.prepare(c4, Arrays.asList(WriteGate.Unit.ENGINE), false, quiet());
            check(false, "no ATCRA: refused");
        } catch (Elm327.BlockedRequest b) {
            check(true, "adapter without ATCRA: refused");
        }
        SimClear l5 = newCar();
        Car c5 = connect(l5, new File(root, "c5"));
        WriteGate.unlock("MECHANIC");
        WriteGate.Plan p5 = WriteGate.prepare(c5, Arrays.asList(WriteGate.Unit.ENGINE), false, quiet());
        WriteGate.Ticket t5 = WriteGate.confirm(p5, "CLEAR");
        c5.elm.setEcu("7E1");
        try {
            c5.elm.writeOnce(t5, WriteGate.Unit.ENGINE, 2000);
            check(false, "write to the wrong address refused");
        } catch (Elm327.BlockedRequest b) {
            check(l5.count("7E0", "04") == 0 && l5.count("7E1", "04") == 0, "a write is refused when the adapter is aimed at another unit");
        }
        try {
            c5.elm.writeOnce(t5, WriteGate.Unit.TRANSAXLE, 2000);
            check(false, "unit not in the plan refused");
        } catch (Elm327.BlockedRequest b) {
            check(true, "a ticket only covers the units that were confirmed");
        }
        // expiry
        long[] now = {System.currentTimeMillis()};
        WriteGate.clock = () -> now[0];
        WriteGate.lock();
        WriteGate.unlock("MECHANIC");
        now[0] += 31 * 60 * 1000L;
        check(!WriteGate.isOn(), "Mechanic mode locks itself after 30 minutes");
        WriteGate.clock = System::currentTimeMillis;
        WriteGate.unlock("MECHANIC");
        WriteGate.Plan p6 = WriteGate.prepare(c5, Arrays.asList(WriteGate.Unit.ENGINE), false, quiet());
        long base = System.currentTimeMillis();
        WriteGate.clock = () -> base + 11 * 60 * 1000L;
        check(WriteGate.confirm(p6, "CLEAR") == null, "a plan older than 10 minutes cannot be confirmed");
        WriteGate.clock = System::currentTimeMillis;
        // audit failure stops the write
        SimClear l7 = newCar();
        Car c7 = connect(l7, new File(root, "c7"));
        WriteGate.unlock("MECHANIC");
        WriteGate.Plan p7 = WriteGate.prepare(c7, Arrays.asList(WriteGate.Unit.ENGINE), false, quiet());
        WriteGate.Ticket t7 = WriteGate.confirm(p7, "CLEAR");
        File af = AuditLog.file(c7.folder);
        af.delete();
        af.mkdir();                                                 // the log cannot be written any more
        WriteGate.Result r7 = WriteGate.execute(c7, t7, quiet());
        check(l7.count("7E0", "04") == 0 && r7.units.get(0).note.contains("audit log"), "if the audit log cannot be written nothing is sent");
        af.delete();
        // prepare aborts if the snapshot folder cannot be written
        SimClear l8 = newCar();
        Car c8 = connect(l8, new File(root, "c8"));
        WriteGate.unlock("MECHANIC");
        AuditLog.file(c8.folder).mkdirs();
        try {
            WriteGate.prepare(c8, Arrays.asList(WriteGate.Unit.ENGINE), false, quiet());
            check(false, "prepare aborts when the audit log is unusable");
        } catch (java.io.IOException e) {
            check(l8.count("7E0", "04") == 0, "prepare aborts when the audit log is unusable (nothing sent)");
        }
        deleteTree(AuditLog.file(c8.folder));

        // nothing to clear
        SimClear l9 = newCar();
        l9.ecus.get("7E0").put("03", "4300");
        Car c9 = connect(l9, new File(root, "c9"));
        WriteGate.unlock("MECHANIC");
        WriteGate.Plan p9 = WriteGate.prepare(c9, Arrays.asList(WriteGate.Unit.ENGINE), false, quiet());
        check(p9.isEmpty() && p9.text.contains("nothing to clear") && WriteGate.confirm(p9, "CLEAR") == null, "no codes: nothing to clear, no ticket");

        // ---- 7. fuzz: neither locked nor unlocked can a random request get past the read guard ----
        SimClear lf = newCar();
        Car cf = connect(lf, new File(root, "cf"));
        Random rnd = new Random(7);
        int sentBefore = lf.sent.size();
        int passed = 0;
        for (int round = 0; round < 2; round++) {
            if (round == 0) WriteGate.lock();
            else WriteGate.unlock("MECHANIC");
            for (int i = 0; i < 40000; i++) {
                int n = 1 + rnd.nextInt(5);
                StringBuilder sb = new StringBuilder();
                for (int j = 0; j < n; j++) sb.append(String.format("%02X", rnd.nextInt(256)));
                String req = sb.toString();
                int svc = Integer.parseInt(req.substring(0, 2), 16);
                boolean readSvc = Elm327.isReadService(svc);
                boolean ok;
                try {
                    cf.elm.query(req, 50);
                    ok = true;
                } catch (Elm327.BlockedRequest b) {
                    ok = false;
                } catch (java.io.IOException e) {
                    ok = true;
                }
                if (ok != readSvc) passed++;
                if (ok && !readSvc) break;
            }
        }
        check(passed == 0, "80,000 random requests: only read services get through, locked or unlocked");
        boolean badSent = false;
        for (String s : lf.sent.subList(sentBefore, lf.sent.size())) {
            int svc = Integer.parseInt(s.substring(4, 6), 16);
            if (!Elm327.isReadService(svc)) badSent = true;
        }
        check(!badSent, "the adapter only ever received read services during the fuzz");
        // every allowed write is a fixed pair
        for (WriteGate.Unit u : WriteGate.Unit.values())
            check(!u.addr.equals("7DF") && (u.request.equals("04") || u.request.equals("14FF00")), "unit " + u.addr + " uses a fixed request, never the broadcast address");

        // ---- 8. guided tests: judging ----
        WriteGate.lock();
        System.out.println("---- guided tests ----");
        List<Guided.Row> rows = charge(14.0, 13.9, 14.0);
        check(Guided.judge("charge12v", rows).level.equals("PASS"), "charging 14.0 V under load: PASS");
        check(Guided.judge("charge12v", charge(12.4, 12.3, 12.4)).level.equals("FAIL"), "12.4 V in READY: FAIL (not charging)");
        check(Guided.judge("charge12v", charge(13.8, 12.5, 13.8)).level.equals("FAIL"), "falls to 12.5 V under load: FAIL");
        check(Guided.judge("charge12v", charge(14.0, 13.1, 14.0)).level.equals("CHECK"), "drops 0.9 V under load: CHECK");
        check(Guided.judge("charge12v", charge(13.3, 13.2, 13.3)).level.equals("CHECK"), "13.3 V in READY: CHECK");
        check(Guided.judge("charge12v", new ArrayList<>()).level.equals("INCONCLUSIVE"), "no readings: INCONCLUSIVE");
        check(Guided.judge("rest12v", rest(12.6, 11.5)).level.equals("PASS"), "rest 12.6 V: PASS");
        check(Guided.judge("rest12v", rest(12.2, 11.5)).level.equals("CHECK"), "rest 12.2 V: CHECK");
        check(Guided.judge("rest12v", rest(11.7, 11.0)).level.equals("FAIL"), "rest 11.7 V: FAIL");
        check(Guided.judge("rest12v", rest(12.6, 9.8)).level.equals("CHECK"), "sag to 9.8 V at start: CHECK");
        check(Guided.judge("fan", fan(30, 31)).level.equals("INCONCLUSIVE"), "cool battery: INCONCLUSIVE");
        check(Guided.judge("rest12v", rest(14.1, 14.0)).level.equals("INCONCLUSIVE"), "1.1: 12 V 'rest' test at 14.1 V (car READY) is inconclusive");
        check(Guided.judge("fan", fan(33, 34)).level.equals("INCONCLUSIVE"), "1.1: fan test on a 34 C battery is inconclusive");
        check(Guided.judge("load", loadSoc(17)).level.equals("INCONCLUSIVE"), "1.1: load test on a pack at 17 % charge is inconclusive");
        check(Guided.judge("fan", fan(36, 48)).level.equals("CHECK"), "battery keeps climbing to the end: CHECK");
        check(Guided.judge("fan", fanOk()).level.equals("PASS"), "temperature levels off: PASS");
        check(Guided.judge("fan", fan(40, 62)).level.equals("FAIL"), "62 C battery: FAIL");
        check(Guided.judge("fan", new ArrayList<>()).level.equals("INCONCLUSIVE"), "fan test without readings: INCONCLUSIVE");
        check(Guided.judge("load", load(0.10, 0.20, true, 69)).level.equals("PASS"), "load test, module difference small: PASS");
        check(Guided.judge("load", load(0.10, 0.80, true, 69)).level.equals("CHECK"), "load test, module difference grows to 0.8 V: CHECK");
        check(Guided.judge("load", load(0.10, 0.20, true, 20)).level.equals("CHECK"), "load test, current limit 20 A: CHECK");
        check(Guided.judge("load", load(0.10, 0.20, false, 69)).level.equals("INCONCLUSIVE"), "load test without hard acceleration: INCONCLUSIVE");
        check(Guided.find("pump") != null, "electronics coolant pump test exists (1.2)");

        // ---- 9. a guided test end to end on the simulator (read-only) ----
        SimClear lg = newCar();
        Car cg = connect(lg, new File(root, "cg"));
        Guided.fast = true;
        Guided.Verdict gv = Guided.run(cg, Guided.find("charge12v"), quiet(), Guided.live(cg));
        check(gv.level.equals("FAIL") || gv.level.equals("CHECK") || gv.level.equals("PASS"), "guided charging test runs on the simulator");
        File[] gfiles = cg.folder.listFiles((d, n) -> n.startsWith("guided_charge12v_"));
        check(gfiles != null && gfiles.length == 2, "report and readings saved");
        check(lg.sent.stream().allMatch(s -> s.length() < 4 || Elm327.isReadService(Integer.parseInt(s.substring(4, 6), 16))), "guided test sent only read requests");
        // stop early
        cg.elm.cancelled = false;
        Guided.Verdict gs = Guided.run(cg, Guided.find("rest12v"), quiet(), new Guided.Source() {
            int n = 0;
            public Map<String, Double> sample() {
                if (++n == 5) cg.elm.cancelled = true;
                Map<String, Double> m = new HashMap<>();
                m.put("port_v", 12.6);
                return m;
            }
        });
        check(gs.reasons.stream().anyMatch(r -> r.contains("Stopped early")), "Stop gives a result from the readings so far");
        cg.elm.cancelled = false;

        // ---- 10. after-repair check against the snapshot ----
        SimClear lr = newCar();
        Car cr = connect(lr, new File(root, "cr"));
        WriteGate.unlock("MECHANIC");
        WriteGate.unlockBrake("TCM");
        WriteGate.Plan pr = WriteGate.prepare(cr, Arrays.asList(WriteGate.Unit.ENGINE, WriteGate.Unit.TRANSAXLE), false, quiet());
        lr.afterClear.get("7E1").put("03", "43010A7A");
        WriteGate.execute(cr, WriteGate.confirm(pr, "CLEAR"), quiet());
        Guided.Verdict ar = Guided.afterRepair(cr, quiet());
        check(ar.level.equals("FAIL") && ar.reasons.stream().anyMatch(r -> r.contains("7E1 P0A7A")), "after-repair: P0A7A came back, FAIL");
        check(ar.figures.stream().anyMatch(f -> f.contains("Gone:") && f.contains("7E0 P0420")), "after-repair: P0420 gone");
        check(ar.figures.stream().anyMatch(f -> f.contains("Units this app cleared")), "after-repair compares only the cleared units");
        lr.ecus.get("7E1").put("03", "4300");
        Guided.Verdict ar2 = Guided.afterRepair(cr, quiet());
        check(!ar2.level.equals("FAIL"), "after-repair: nothing came back, no FAIL");
        Car cn = connect(newCar(), new File(root, "cn"));
        check(!Guided.afterRepair(cn, quiet()).level.equals("PASS"), "after-repair without a snapshot: never PASS");
        WriteGate.lock();

        System.out.println(fails == 0 ? "ALL MECH CHECKS PASSED" : fails + " CHECKS FAILED");
        if (fails > 0) System.exit(1);
    }

    // ---- synthetic readings ----

    static Guided.Row row(double t, int step, Object... kv) {
        Map<String, Double> m = new HashMap<>();
        for (int i = 0; i < kv.length; i += 2) m.put((String) kv[i], ((Number) kv[i + 1]).doubleValue());
        return new Guided.Row(t, step, m);
    }

    static List<Guided.Row> charge(double base, double load, double rec) {
        List<Guided.Row> r = new ArrayList<>();
        double t = 0;
        for (int i = 0; i < 20; i++, t += 2) r.add(row(t, 0, "aux_v", base, "rpm", 1150));
        for (int i = 0; i < 30; i++, t += 2) r.add(row(t, 1, "aux_v", load, "rpm", 1150));
        for (int i = 0; i < 20; i++, t += 2) r.add(row(t, 2, "aux_v", rec, "rpm", 1150));
        return r;
    }

    static List<Guided.Row> rest(double rest, double start) {
        List<Guided.Row> r = new ArrayList<>();
        double t = 0;
        for (int i = 0; i < 15; i++, t += 2) r.add(row(t, 0, "port_v", rest));
        for (int i = 0; i < 20; i++, t += 2) r.add(row(t, 1, "port_v", i == 5 ? start : 13.8));
        return r;
    }

    static List<Guided.Row> fan(double t0, double t1) {
        List<Guided.Row> r = new ArrayList<>();
        for (int i = 0; i < 60; i++) {
            double T = t0 + (t1 - t0) * i / 59.0;
            r.add(row(i * 2.0, 0, "batt_t", T, "mod_tmax", T + 1, "mod_tmin", T - 2, "mod_tavg", T));
        }
        return r;
    }

    static List<Guided.Row> fanOk() {
        List<Guided.Row> r = new ArrayList<>();
        for (int i = 0; i < 120; i++) {
            double T = i < 40 ? 38 + i * 0.1 : 42 - (i - 40) * 0.02;
            r.add(row(i * 2.0, 0, "batt_t", T, "mod_tmax", T + 1, "mod_tmin", T - 2, "mod_tavg", T));
        }
        return r;
    }

    static List<Guided.Row> loadSoc(double soc) {
        List<Guided.Row> r = new ArrayList<>();
        for (int i = 0; i < 60; i++) {
            boolean loaded = i >= 20 && i < 40;
            r.add(row(i * 2.0, 0, "pack_v", loaded ? 300 : 330, "mod_delta", 0.1, "soc", soc, "chg_lim", 69, "dis_lim", 69));
        }
        return r;
    }

    static List<Guided.Row> load(double restDiff, double loadDiff, boolean hard, double limit) {
        List<Guided.Row> r = new ArrayList<>();
        for (int i = 0; i < 60; i++) {
            boolean loaded = hard && i >= 20 && i < 40;
            r.add(row(i * 2.0, 0, "pack_v", loaded ? 300 : 330, "mod_delta", loaded ? loadDiff : restDiff, "soc", 53,
                    "chg_lim", limit, "dis_lim", limit));
        }
        return r;
    }
}
