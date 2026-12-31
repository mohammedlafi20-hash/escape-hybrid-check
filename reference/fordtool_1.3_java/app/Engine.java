package com.fordtool.escape.app;

import android.os.Handler;
import android.os.Looper;
import android.text.SpannableStringBuilder;

import com.fordtool.escape.core.Car;
import com.fordtool.escape.core.Elm327;
import com.fordtool.escape.core.TripLog;

import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;

/**
 * Everything that must outlive a screen: the adapter connection, the running task, the trip and
 * their output. The screen (MainActivity) can be closed and rebuilt at any time; it only shows this.
 */
final class Engine {
    private Engine() {
    }

    /** All car work, one task at a time. */
    static final ExecutorService worker = Executors.newSingleThreadExecutor();
    /** File work (zips, saving to Downloads), so it never waits behind car work. */
    static final ExecutorService io = Executors.newSingleThreadExecutor();
    static final Handler ui = new Handler(Looper.getMainLooper());

    /** Application context, for refreshing the service when no screen is open. */
    static volatile android.content.Context app;
    static volatile Elm327 elm;
    static volatile Car car;
    static volatile String adapterName;
    static volatile boolean busy;
    /** A guided test that may run with the screen off (keeps the phone awake like a trip). */
    static volatile boolean longJob;
    /** The clear plan waiting for the mechanic's typed confirmation. UI thread only. */
    static com.fordtool.escape.core.WriteGate.Plan lastPlan;
    static volatile Elm327 connectingElm;     // the adapter being set up, so Stop can cancel it
    static volatile boolean connecting;
    static volatile TripLog trip;
    static volatile long tripStartedMs;
    /** Set while the app tries to reconnect after the adapter connection dropped during a trip. */
    static volatile boolean reconnecting, reconnectCancelled;
    /** True while the running (or next) trip is a parked watch. */
    static volatile boolean watch;
    /** What to do once connected when the user first had to pick an adapter. UI thread only. */
    static Consumer<MainActivity> afterConnect;

    // Shown again when a screen is rebuilt. Touched on the UI thread only.
    static String jobTitle = "";
    static boolean jobBars;
    static final SpannableStringBuilder jobText = new SpannableStringBuilder();
    static Map<String, Double> lastHybrid;
    /** The codes of the last Fault codes read, for the mechanic details screen. */
    static java.util.List<com.fordtool.escape.core.Diag.CodeEntry> lastCodes;
    static java.util.List<String> lastUnread;
    static String lastSummary;
    /** The verdict of the last What's wrong run, for the home screen (level 0 = none yet or nothing found). */
    static volatile boolean verdictKnown;
    static volatile int verdictLevel, verdictFindings, verdictCodes;
    static volatile String verdictHeadline = "", verdictFirst = "";
    static volatile boolean verdictIncomplete, verdictCleared, verdictBrakesUnread;
    /** The codes the verdict is about: a later read with other codes makes the card stricter. */
    static volatile java.util.Set<String> verdictCodeSet = new java.util.HashSet<>();
    static volatile long verdictAtMs;
    /** The VIN of the car the verdict and the last reads belong to (null = unknown). */
    static volatile String verdictVin;

    /** Forget everything that belongs to the car that was connected: call whenever the car is lost, replaced or changed by a clear. */
    static void resetSession() {
        verdictKnown = false;
        verdictVin = null;
        verdictCodeSet = new java.util.HashSet<>();
        lastCodes = null;
        lastUnread = null;
        lastSummary = null;
        lastHybrid = null;
        lastPlan = null;
    }
    static TripLog.Sample lastSample;
    static final SpannableStringBuilder tripEvents = new SpannableStringBuilder();

    /** The screen currently alive, if any. Set and cleared on the UI thread. */
    static MainActivity screen;

    /** Runs f on the UI thread with the live screen; does nothing if no screen is open. */
    static void onScreen(Consumer<MainActivity> f) {
        ui.post(() -> {
            MainActivity a = screen;
            if (a != null && !a.isFinishing() && !a.isDestroyed()) f.accept(a);
        });
    }

    /** True when the verdict was made for the car that is connected now. */
    static boolean verdictValid() {
        return verdictKnown && connected() && java.util.Objects.equals(verdictVin, car.vin);
    }

    /** What earlier tests and recordings found on the connected car, and what the driver reported. */
    static com.fordtool.escape.core.CarNotes notes() {
        Car c = car;
        return com.fordtool.escape.core.CarNotes.load(c == null ? null : c.folder);
    }

    /** Codes of a later read that the last check did not include. */
    static java.util.List<String> newCodes() {
        java.util.List<String> out = new java.util.ArrayList<>();
        java.util.List<com.fordtool.escape.core.Diag.CodeEntry> l = lastCodes;
        if (l == null || !connected()) return out;
        for (com.fordtool.escape.core.Diag.CodeEntry ce : l) {
            boolean onlyPermanent = ce.labels.size() == 1 && ce.labels.contains("permanent");
            if (!onlyPermanent && !ce.code.equals("P1000") && !(verdictValid() && verdictCodeSet.contains(ce.code)) && !out.contains(ce.code)) out.add(ce.code);
        }
        return out;
    }

    /** The drive level known for this car right now: the last check, made stricter by anything found since. */
    static int driveLevel() {
        return connected() ? com.fordtool.escape.core.HomeVerdict.merged(verdictValid() ? verdictLevel : 0, notes(), newCodes()) : 0;
    }

    static boolean connected() {
        return car != null && elm != null;
    }

    /** Opens the Bluetooth link to a saved adapter address (worker thread). */
    static com.fordtool.escape.core.Link openLink(android.content.Context ctx, String addr, boolean ble) throws java.io.IOException {
        android.bluetooth.BluetoothManager m = (android.bluetooth.BluetoothManager)
                ctx.getSystemService(android.content.Context.BLUETOOTH_SERVICE);
        android.bluetooth.BluetoothAdapter a = m == null ? null : m.getAdapter();
        if (a == null) throw new java.io.IOException("Bluetooth is not available.");
        android.bluetooth.BluetoothDevice d;
        try {
            d = a.getRemoteDevice(addr);
        } catch (IllegalArgumentException e) {
            throw new java.io.IOException("The saved adapter address is not valid. Choose the adapter again.");
        }
        return ble ? BleLink.connect(ctx, d) : BtClassicLink.connect(a, d);
    }

    /** Asks the current task to stop at its next request. */
    static void cancelCurrent() {
        Elm327 e = elm;
        if (e != null) e.cancelled = true;
        Elm327 c = connectingElm;
        if (c != null) c.cancelled = true;
        if (connecting) {
            BtClassicLink.cancelConnect();
            BleLink.cancelConnect();
        }
    }
}
