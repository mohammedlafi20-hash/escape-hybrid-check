package com.fordtool.escape.app;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanResult;
import android.content.ClipData;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.Settings;
import android.text.InputType;
import android.text.SpannableStringBuilder;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.GridLayout;
import android.widget.LinearLayout;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import com.fordtool.escape.core.AuditLog;
import com.fordtool.escape.core.Car;
import com.fordtool.escape.core.Diag;
import com.fordtool.escape.core.Elm327;
import com.fordtool.escape.core.DtcExplain;
import com.fordtool.escape.core.Files;
import com.fordtool.escape.core.EscHybrid;
import com.fordtool.escape.core.Guided;
import com.fordtool.escape.core.HomeVerdict;
import com.fordtool.escape.core.Link;
import com.fordtool.escape.core.Out;
import com.fordtool.escape.core.Report;
import com.fordtool.escape.core.Share;
import com.fordtool.escape.core.TripLog;
import com.fordtool.escape.core.WriteGate;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;

/**
 * The screens, built in code. The connection, the running task and any trip live in Engine (kept
 * alive by DiagService), so this screen can be closed and rebuilt at any time without losing them.
 */
public class MainActivity extends Activity {

    interface Job {
        void run(Out out) throws Exception;
    }

    private SharedPreferences prefs;
    private File root;

    private TextView status, carLine, mechBar;
    private final TextView[] navItems = new TextView[5];
    private static final String[] NAV = {"Home", "Codes", "Battery", "Tests", "More"};
    private FrameLayout content;
    private String screen = "home";

    // output screen (shows Engine.jobText)
    private TextView outView;
    private ScrollView outScroll;
    private Button stopBtn;
    private BlockBarsView bars;
    private LinearLayout outActions;
    private static final List<Object[]> pendingLines = new ArrayList<>();
    private static boolean flushPosted;

    // trip screen
    private TextView tripState, tripEvents;
    private final Map<String, TextView> liveCells = new java.util.LinkedHashMap<>();

    // connect screen
    private BluetoothLeScanner scanner;
    private ScanCallback scanCallback;

    private Runnable pendingAfterPermission;
    private boolean pendingNeedsScan;
    private static final int REQ_PERMS = 7;
    private static final String[] CLEAR_STEPS = {"Choose units", "Review, confirm"};

    // ------------------------------------------------------------------ setup

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        Engine.screen = this;
        Engine.app = getApplicationContext();
        prefs = getSharedPreferences("settings", MODE_PRIVATE);
        root = ShareProvider.root(this);
        getWindow().setStatusBarColor(Ui.BG);

        LinearLayout page = Ui.column(this);
        page.setBackgroundColor(Ui.BG);
        int p = Ui.dp(this, 12);
        LinearLayout top = Ui.column(this);
        top.setPadding(p, p, p, 0);
        LinearLayout head = Ui.row(this);
        TextView title = Ui.text(this, "Ford Tool", 22, Ui.TEXT);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setOnClickListener(v -> showHome());
        head.addView(title, Ui.lp(this, 0, Ui.WRAP, 1, 0));
        status = Ui.text(this, "Not connected", 14, Ui.DIM);
        head.addView(status);
        top.addView(head);
        carLine = Ui.text(this, "for the 2005-2008 Ford Escape Hybrid", 12, Ui.DIM);
        top.addView(carLine);
        mechBar = Ui.text(this, "", 13, Ui.TEXT);
        mechBar.setTypeface(Typeface.DEFAULT_BOLD);
        Ui.box(this, mechBar, Ui.RED_BG, Ui.RED, 10);
        mechBar.setPadding(Ui.dp(this, 12), Ui.dp(this, 8), Ui.dp(this, 12), Ui.dp(this, 8));
        mechBar.setVisibility(View.GONE);
        mechBar.setOnClickListener(v -> showMechanicEntry());
        top.addView(mechBar, Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 4));
        page.addView(top);
        content = new FrameLayout(this);
        content.setPadding(p, p / 2, p, 0);
        page.addView(content, Ui.lp(this, Ui.MATCH, 0, 1, 0));
        LinearLayout nav = Ui.row(this);
        nav.setBackgroundColor(Ui.SURFACE);
        for (int i = 0; i < NAV.length; i++) {
            final int tab = i;
            TextView t = Ui.text(this, NAV[i], 13, Ui.DIM);
            t.setGravity(Gravity.CENTER);
            t.setPadding(0, Ui.dp(this, 14), 0, Ui.dp(this, 14));
            t.setOnClickListener(v -> onNav(tab));
            navItems[i] = t;
            nav.addView(t, Ui.lp(this, 0, Ui.WRAP, 1, 0));
        }
        page.addView(nav, Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 0));
        setContentView(page);
        if (Engine.trip != null) showTrip();
        else showHome();
    }

    @Override
    protected void onResume() {
        super.onResume();
        Engine.screen = this;
        updateStatus();
        DiagService.refresh(this);   // (re)starts the keep-alive service while the app is on screen
    }

    @Override
    protected void onDestroy() {
        stopScan();
        if (isFinishing()) WriteGate.lock();            // Mechanic mode never survives closing the app
        if (Engine.screen == this) Engine.screen = null;
        // The connection, task and trip keep running in Engine; nothing is stopped here.
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (screen.equals("guidedIntro")) showGuided();
        else if (!screen.equals("home")) showHome();
        else {
            WriteGate.lock();                  // leaving the app: Mechanic mode locks again
            moveTaskToBack(true);
        }
    }

    private void toast(String s) {
        Toast.makeText(this, s, Toast.LENGTH_LONG).show();
    }

    private void setScreen(String name, View v) {
        if (!name.equals("connect")) stopScan();
        screen = name;
        content.removeAllViews();
        content.addView(v);
        if (!name.equals("output")) {
            outView = null;
            outScroll = null;
            stopBtn = null;
            bars = null;
            outActions = null;
        }
        if (!name.equals("trip")) {
            tripState = null;
            tripEvents = null;
            liveCells.clear();
        }
        highlightNav();
    }

    /** The bottom bar: which tab a screen belongs to (-1 = none). */
    private int tabFor() {
        if (screen.equals("home")) return 0;
        if (screen.equals("output")) {
            String t = Engine.jobTitle == null ? "" : Engine.jobTitle;
            if (t.equals("Fault codes") || t.equals("What's wrong")) return 1;
            if (t.equals("Hybrid battery")) return 2;
            if (t.toLowerCase(Locale.ROOT).contains("test") || t.toLowerCase(Locale.ROOT).contains("after-repair")) return 3;
            return -1;
        }
        if (screen.equals("mechanic")) return 1;
        if (screen.equals("guided") || screen.equals("guidedIntro")) return 3;
        if (screen.equals("trip")) return -1;
        return 4;       // settings, share, saved trips, help, Mechanic mode, connect: all live under More
    }

    private void highlightNav() {
        int cur = screen == null ? 0 : tabFor();
        for (int i = 0; i < navItems.length; i++) {
            if (navItems[i] == null) continue;
            navItems[i].setTextColor(i == cur ? Ui.BLUE : Ui.DIM);
            navItems[i].setTypeface(i == cur ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
        }
    }

    private void onNav(int tab) {
        // tapping the tab you are already on must not start another car read
        if ((tab == 1 || tab == 2) && screen != null && tabFor() == tab && Engine.busy) return;
        switch (tab) {
            case 0: showHome(); break;
            case 1: open("dtc"); break;
            case 2: open("hybrid"); break;
            case 3: showGuided(); break;
            default: showMore(); break;
        }
    }

    private ScrollView scroll(View inner) {
        ScrollView s = new ScrollView(this);
        s.addView(inner);
        return s;
    }

    private LinearLayout titleBar(String title) {
        LinearLayout top = Ui.row(this);
        top.addView(Ui.text(this, title, 18, Ui.TEXT), Ui.lp(this, 0, Ui.WRAP, 1, 0));
        top.addView(Ui.button(this, "Back", Ui.CARD, v -> showHome()), Ui.lp(this, Ui.WRAP, Ui.WRAP, 0, 4));
        return top;
    }

    void updateStatus() {
        if (status == null) return;
        Car car = Engine.car;
        if (car != null) {
            status.setText(Engine.trip != null ? "Recording" : "Connected");
            status.setTextColor(Engine.trip != null ? Ui.RED : Ui.GREEN);
            carLine.setText(car.title());
        } else {
            status.setText(Engine.reconnecting ? "Reconnecting..." : Engine.connecting ? "Connecting..." : "Not connected");
            status.setTextColor(Ui.DIM);
            carLine.setText("for the 2005-2008 Ford Escape Hybrid");
        }
        if (WriteGate.isOn()) {
            mechBar.setText("MECHANIC MODE ON: this app can clear codes. Locks in " + WriteGate.minutesLeft() + " min. Tap to open.");
            mechBar.setVisibility(View.VISIBLE);
        } else mechBar.setVisibility(View.GONE);
        highlightNav();
    }

    // ------------------------------------------------------------------ home

    void showHome() {
        LinearLayout col = Ui.column(this);
        if (Engine.trip != null)
            col.addView(Ui.button(this, "Trip recording... tap to return", Ui.RED, v -> showTrip()),
                    Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 4));
        else if (Engine.reconnecting)
            col.addView(Ui.button(this, "Trip: reconnecting to the adapter... tap to view", Ui.ORANGE, v -> showTrip()),
                    Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 4));
        else if (Engine.busy)
            col.addView(Ui.button(this, "Running: " + Engine.jobTitle + "... tap to view", Ui.ORANGE,
                    v -> showOutput(Engine.jobTitle, Engine.jobBars, true)), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 4));

        // connection
        String last = prefs.getString("lastName", null);
        LinearLayout conn = Ui.card(this, Ui.SURFACE, Ui.STROKE);
        if (!Engine.connected()) {
            conn.addView(Ui.bold(this, "Not connected", 15, Ui.TEXT));
            conn.addView(Ui.text(this, last != null ? "Adapter: " + last
                    : "Plug the adapter into the car and turn the car ON or READY first.", 12, Ui.DIM));
            conn.addView(Ui.button(this, last != null ? "Connect to " + last : "Connect to the adapter", Ui.BLUE,
                    v -> connectLastOrChoose(null)), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 4));
            if (last != null)
                conn.addView(Ui.button(this, "Choose another adapter", Ui.CARD, v -> withPermissions(false, this::showConnect)),
                        Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 4));
        } else {
            LinearLayout r = Ui.row(this);
            r.addView(Ui.bold(this, "Connected" + (Engine.adapterName != null ? ": " + Engine.adapterName : ""), 15, Ui.GREEN),
                    Ui.lp(this, 0, Ui.WRAP, 1, 0));
            r.addView(Ui.button(this, "Disconnect", Ui.CARD, v -> disconnect()), Ui.lp(this, Ui.WRAP, Ui.WRAP, 0, 0));
            conn.addView(r);
        }
        col.addView(conn, Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 4));

        col.addView(verdictCard(), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 4));

        String codesSub = Engine.lastCodes == null ? "Every unit's codes"
                : Engine.lastCodes.isEmpty() ? "None in the last read" : Engine.lastCodes.size() + " in the last read";
        LinearLayout r1 = Ui.row(this);
        r1.addView(Ui.tile(this, "Fault codes", codesSub, v -> open("dtc")), Ui.lp(this, 0, Ui.WRAP, 1, 4));
        r1.addView(Ui.tile(this, "Hybrid battery", "Charge, temperatures, 12 V", v -> open("hybrid")), Ui.lp(this, 0, Ui.WRAP, 1, 4));
        col.addView(r1);
        LinearLayout r2 = Ui.row(this);
        r2.addView(Ui.tile(this, "Guided tests", "12 V, coolant pump, battery", v -> showGuided()), Ui.lp(this, 0, Ui.WRAP, 1, 4));
        r2.addView(Ui.tile(this, "Record a trip", Engine.trip != null ? "Recording now" : drivingAdvisedAgainst() ? "Not now: the check said do not drive" : "Log a drive", v -> open("trip")),
                Ui.lp(this, 0, Ui.WRAP, 1, 4));
        col.addView(r2);
        col.addView(Ui.text(this, "\nNormally this app only reads from the car. Clearing codes is possible only in Mechanic "
                + "mode (under More), which stays locked until you type a word. Hybrid battery values use data numbers published by "
                + "Escape Hybrid owners and are not official Ford data.", 12, Ui.DIM));
        setScreen("home", scroll(col));
        updateStatus();
    }

    /** The home verdict: the strictest finding of the last "What's wrong" run, with the same drive advice as that page. */
    private View verdictCard() {
        // the verdict belongs to the car it was made for: no connected car, or another car, means no verdict
        boolean valid = Engine.verdictValid();
        int base = valid ? Engine.verdictLevel : 0, level = base;
        String head = Engine.verdictHeadline, first = Engine.verdictFirst;
        if (Engine.connected() && Engine.car.isEscapeHybrid()) {     // a test, a recording or a later code read can only make the card stricter
            com.fordtool.escape.core.CarNotes notes = Engine.notes();
            List<String> fresh = Engine.newCodes();
            String newer = HomeVerdict.mergedHeadline(base, notes, fresh);
            if (!newer.isEmpty()) {
                level = HomeVerdict.merged(base, notes, fresh);
                head = newer;
                first = "";
                for (com.fordtool.escape.core.CarNotes.Note n : notes.notes.values()) if (n.title.equals(newer)) first = n.advice;
                valid = valid || level >= 2;               // never a green card without a full check
            }
        }
        HomeVerdict hv = HomeVerdict.of(valid, level, head, Engine.verdictIncomplete, first, Engine.verdictCleared, Engine.verdictBrakesUnread);
        String[] old = getSharedPreferences("settings", MODE_PRIVATE).getString("lastSerious", "").split("\\|", 4);
        if (hv.tone == 0 && !Engine.connected() && old.length == 4) {
            LinearLayout c = Ui.card(this, Ui.RED_BG, Ui.RED);
            c.addView(Ui.bold(this, "Last check, " + old[1] + ": " + (old[0].equals("4") ? "Do not drive" : "Garage now"), 13, Ui.RED));
            c.addView(Ui.bold(this, old[2], 17, Ui.TEXT));
            c.addView(Ui.text(this, old[3] + "\nNot connected now. Connect to that car and check again after the repair.", 13, Ui.TEXT));
            c.addView(Ui.button(this, "Check the car", Ui.GREEN, v -> open("wrong")), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 6));
            return c;
        }
        if (hv.tone == 0) {
            LinearLayout c = Ui.card(this, Ui.SURFACE, Ui.STROKE);
            c.addView(Ui.text(this, hv.tag, 12, Ui.DIM));
            c.addView(Ui.bold(this, hv.head, 17, Ui.TEXT));
            c.addView(Ui.text(this, hv.body, 13, Ui.DIM));
            c.addView(Ui.button(this, "Check the car", Ui.GREEN, v -> open("wrong")), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 6));
            return c;
        }
        int fill = hv.tone == 1 ? Ui.GREEN_BG : hv.tone == 2 ? Ui.AMBER_BG : Ui.RED_BG;
        int edge = hv.tone == 1 ? Ui.GREEN : hv.tone == 2 ? Ui.YELLOW : Ui.RED;
        LinearLayout c = Ui.card(this, fill, edge);
        c.addView(Ui.bold(this, hv.tag, 13, edge));
        c.addView(Ui.bold(this, hv.head, 17, Ui.TEXT));
        c.addView(Ui.text(this, hv.body, 13, Ui.TEXT));
        c.addView(Ui.text(this, !Engine.verdictValid() ? "Not checked again since then" : "Checked " + new SimpleDateFormat("d MMM HH:mm", Locale.ENGLISH).format(new Date(Engine.verdictAtMs))
                + ", " + Engine.verdictFindings + " finding(s), " + Engine.verdictCodes + " code(s)", 11, Ui.DIM));
        LinearLayout btns = Ui.row(this);
        btns.addView(Ui.button(this, "Check again", Ui.CARD, v -> open("wrong")), Ui.lp(this, 0, Ui.WRAP, 1, 4));
        if (Engine.lastCodes != null)
            btns.addView(Ui.button(this, "Copy for mechanic", Ui.CARD, v -> copyForMechanic()), Ui.lp(this, 0, Ui.WRAP, 1, 4));
        c.addView(btns);
        return c;
    }

    /** More: everything that is not one of the four main tabs. */
    void showMore() {
        LinearLayout col = Ui.column(this);
        col.addView(Ui.bold(this, "More", 18, Ui.TEXT));
        if (WriteGate.available())
            col.addView(Ui.listRow(this, WriteGate.isOn() ? "Mechanic mode: ON" : "Mechanic mode",
                    WriteGate.isOn() ? "Clearing codes is possible now. Tap to open." : "Locked. Clearing codes needs a typed word.",
                    WriteGate.isOn() ? Ui.RED : Ui.TEXT, v -> showMechanicEntry()), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 4));
        String[][] items = {
                {"What's wrong?", "Plain summary of the codes and live data", "wrong"},
                {"Self-tests", "Readiness monitors and check-engine light", "test"},
                {"Check connection", "Is the adapter talking to the car?", "check"},
                {"Full read", "Everything in one go", "readall"},
                {"Discover units", "Which control units answer", "discover"},
                {"Saved trips", "Reports of recorded drives", "trips"},
                {"Share data", "A zip for analysis", "share"},
                {"Settings", "Car profile, units, Mechanic PIN", "settings"},
        };
        for (String[] it : items) {
            final String what = it[2];
            col.addView(Ui.listRow(this, it[0], it[1], Ui.TEXT, v -> open(what)), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 4));
        }
        col.addView(Ui.listRow(this, "How to use / safety", "Plugging in, pairing, what the app can and cannot do", Ui.TEXT,
                v -> showHelp()), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 4));
        col.addView(Ui.text(this, "\nFord Tool " + Files.APP_VERSION, 11, Ui.DIM));
        setScreen("more", scroll(col));
        updateStatus();
    }

    void open(String what) {
        switch (what) {
            case "dtc":
                runJob("Fault codes", what, false, (out) -> {
                    List<String> unread = new java.util.ArrayList<>();
                    List<com.fordtool.escape.core.Diag.CodeEntry> found = Diag.dtc(Engine.car, out, null, unread);
                    Engine.lastCodes = found;
                    Engine.lastUnread = unread;
                    Engine.lastSummary = null;
                }, false, a -> a.addCodeButtons());
                break;
            case "hybrid":
                runJob("Hybrid battery", what, true, (out) -> {
                    Map<String, Double> v = Diag.hybrid(Engine.car, out);
                    if (v != null) Engine.ui.post(() -> {
                        Engine.lastHybrid = v;
                        MainActivity a = Engine.screen;
                        if (a != null) a.showBars();
                    });
                });
                break;
            case "wrong":
                if (!Engine.connected()) needConnection(a -> a.open("wrong"));
                else showLights();
                break;
            case "wrong_go":
                runJob("What's wrong", what, false, (out) -> {
                    Diag.Wrong w = Diag.whatsWrong(Engine.car, out);
                    Engine.lastCodes = w.entries;
                    Engine.lastUnread = w.unread;
                    Engine.lastSummary = w.page;
                    if (Engine.car != null && Engine.car.isEscapeHybrid()) {
                        Engine.verdictLevel = w.level;
                        Engine.verdictHeadline = w.headline;
                        Engine.verdictFirst = w.doFirst;
                        Engine.verdictFindings = w.findings;
                        Engine.verdictCodes = w.codeCount;
                        Engine.verdictIncomplete = w.incomplete;
                        Engine.verdictCleared = w.cleared;
                        Engine.verdictBrakesUnread = w.brakesUnread;
                        Engine.verdictCodeSet = new java.util.HashSet<>(w.codes);
                        Engine.verdictAtMs = System.currentTimeMillis();
                        Engine.verdictVin = Engine.car == null ? null : Engine.car.vin;
                        Engine.verdictKnown = true;
                        // a serious result stays readable when the adapter is unplugged or the app is closed; a better check of the same car removes it
                        SharedPreferences pr = Engine.app.getSharedPreferences("settings", MODE_PRIVATE);
                        String who = Engine.car.title().replace('|', '/');
                        int lv = com.fordtool.escape.core.HomeVerdict.merged(w.level, Engine.notes(), new ArrayList<String>());
                        if (lv >= 3) pr.edit().putString("lastSerious", lv + "|" + new SimpleDateFormat("d MMM HH:mm", Locale.ENGLISH).format(new Date())
                                + "|" + w.headline.replace('|', '/') + "|" + who).apply();
                        else if (pr.getString("lastSerious", "").endsWith("|" + who)) pr.edit().remove("lastSerious").apply();
                    }
                }, false, a -> {
                    a.addCodeButtons();
                    a.addDismissButton();
                });
                break;
            case "test":
                runJob("Self-tests", what, false, (out) -> Diag.test(Engine.car, out));
                break;
            case "check":
                runJob("Check connection", what, false, (out) -> Diag.check(Engine.car, out));
                break;
            case "readall":
                runJob("Full read", what, false, (out) -> Diag.readAll(Engine.car, out));
                break;
            case "discover":
                runJob("Discover control units", what, false, (out) -> Diag.discover(Engine.car, out));
                break;
            case "trip":
                if (!Engine.connected() && Engine.trip == null) needConnection(MainActivity::showTrip);
                else showTrip();
                break;
            case "trips":
                showTrips();
                break;
            case "share":
                showShare(null);
                break;
            case "settings":
                showSettings();
                break;
        }
    }

    private void needConnection(Consumer<MainActivity> then) {
        toast("Connecting to the adapter first...");
        connectLastOrChoose(then);
    }

    // ------------------------------------------------------------------ permissions

    /** Android 12+: Nearby devices (and notifications on 13+, optional). Before 12: location only for LE scans. */
    private List<String> missingPermissions(boolean scan, boolean includeOptional) {
        List<String> need = new ArrayList<>();
        if (Build.VERSION.SDK_INT >= 31) {
            need.add(Manifest.permission.BLUETOOTH_CONNECT);
            // Same "Nearby devices" dialog: ask for search together with connect, but only require it to search.
            if (scan || checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED)
                need.add(Manifest.permission.BLUETOOTH_SCAN);
            if (includeOptional && Build.VERSION.SDK_INT >= 33) need.add(Manifest.permission.POST_NOTIFICATIONS);
        } else if (scan) need.add(Manifest.permission.ACCESS_FINE_LOCATION);
        List<String> missing = new ArrayList<>();
        for (String p : need) if (checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) missing.add(p);
        return missing;
    }

    private void withPermissions(boolean scan, Runnable r) {
        List<String> missing = missingPermissions(scan, !prefs.getBoolean("askedNotif", false));
        if (missing.isEmpty()) {
            r.run();
            return;
        }
        prefs.edit().putBoolean("askedNotif", true).apply();
        pendingAfterPermission = r;
        pendingNeedsScan = scan;
        requestPermissions(missing.toArray(new String[0]), REQ_PERMS);
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        if (code != REQ_PERMS) return;
        Runnable r = pendingAfterPermission;
        pendingAfterPermission = null;
        if (missingPermissions(pendingNeedsScan, false).isEmpty()) {   // the notification permission is optional
            if (r != null) r.run();
        } else if (pendingNeedsScan && Build.VERSION.SDK_INT < 31)
            toast("Searching for Bluetooth LE adapters needs the Location permission on this Android version.");
        else toast("The app needs the 'Nearby devices' permission to talk to the Bluetooth adapter.");
    }

    private BluetoothAdapter adapter() {
        BluetoothManager m = (BluetoothManager) getSystemService(Context.BLUETOOTH_SERVICE);
        return m == null ? null : m.getAdapter();
    }

    private boolean bluetoothOn() {
        BluetoothAdapter a = adapter();
        if (a == null) {
            toast("This phone has no Bluetooth.");
            return false;
        }
        try {
            if (!a.isEnabled()) {
                startActivity(new Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE));
                return false;
            }
        } catch (SecurityException e) {
            toast("Allow 'Nearby devices' for this app in Android settings.");
            return false;
        }
        return true;
    }

    // ------------------------------------------------------------------ connecting

    private void connectLastOrChoose(Consumer<MainActivity> then) {
        withPermissions(false, () -> {
            if (!bluetoothOn()) return;
            String addr = prefs.getString("lastAddr", null);
            if (addr == null) {
                Engine.afterConnect = then;        // run it after the user picks the adapter
                showConnect();
            } else connectTo(adapter().getRemoteDevice(addr), "ble".equals(prefs.getString("lastType", "")), then);
        });
    }

    private static boolean looksLikeObd(String name) {
        return name != null && name.toLowerCase(Locale.ROOT).matches(".*(obd|elm|konnwei|v-?link|vgate|veepeak|icar|scan|kw9).*");
    }

    void showConnect() {
        if (!bluetoothOn()) return;
        LinearLayout col = Ui.column(this);
        col.addView(titleBar("Choose your adapter"));
        col.addView(Ui.text(this, "KW906 / KONNWEI: plug it into the OBD port under the dashboard on the driver's side, turn the key to RUN or start the car (green car symbol = READY), then pair it once in Android "
                + "Bluetooth settings (it shows as KONNWEI; PIN 1234 if asked). Then pick it below.", 13, Ui.DIM));
        col.addView(Ui.button(this, "Open Bluetooth settings", Ui.CARD,
                v -> startActivity(new Intent(Settings.ACTION_BLUETOOTH_SETTINGS))), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 4));
        col.addView(Ui.text(this, "\nPaired devices (classic Bluetooth, recommended)", 15, Ui.BLUE));
        List<BluetoothDevice> paired = new ArrayList<>();
        try {
            Set<BluetoothDevice> bonded = adapter().getBondedDevices();
            if (bonded != null) paired.addAll(bonded);
        } catch (SecurityException e) {
            toast("Allow 'Nearby devices' for this app.");
        }
        paired.sort((x, y) -> Boolean.compare(looksLikeObd(name(y)), looksLikeObd(name(x))));
        if (paired.isEmpty())
            col.addView(Ui.text(this, "No paired devices yet. Pair the adapter in Bluetooth settings first.", 13, Ui.ORANGE));
        for (BluetoothDevice d : paired) {
            String n = name(d);
            col.addView(Ui.button(this, n + (looksLikeObd(n) ? "   (OBD adapter)" : ""), looksLikeObd(n) ? Ui.BLUE : Ui.CARD,
                    v -> connectTo(d, false, takeAfterConnect())), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 3));
        }
        col.addView(Ui.text(this, "\nBluetooth LE adapters (no pairing needed)", 15, Ui.BLUE));
        LinearLayout found = Ui.column(this);
        Button scanBtn = Ui.button(this, "Search for Bluetooth LE adapters (10 s)", Ui.CARD, null);
        scanBtn.setOnClickListener(v -> withPermissions(true, () -> scanBle(found, scanBtn)));
        col.addView(scanBtn, Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 4));
        col.addView(found);
        setScreen("connect", scroll(col));
    }

    private static Consumer<MainActivity> takeAfterConnect() {
        Consumer<MainActivity> c = Engine.afterConnect;
        Engine.afterConnect = null;
        return c;
    }

    private static String name(BluetoothDevice d) {
        try {
            String n = d.getName();
            return n != null ? n : d.getAddress();
        } catch (SecurityException e) {
            return d.getAddress();
        }
    }

    private void stopScan() {
        if (scanner != null && scanCallback != null) {
            try {
                scanner.stopScan(scanCallback);
            } catch (SecurityException | IllegalStateException ignored) {
            }
        }
        scanner = null;
        scanCallback = null;
    }

    private void scanBle(LinearLayout found, Button btn) {
        BluetoothAdapter a = adapter();
        BluetoothLeScanner s = a == null ? null : a.getBluetoothLeScanner();
        if (s == null) {
            toast("Turn Bluetooth on first.");
            return;
        }
        stopScan();
        found.removeAllViews();
        List<String> seen = new ArrayList<>();
        ScanCallback cb = new ScanCallback() {
            @Override
            public void onScanResult(int type, ScanResult r) {
                if (scanCallback != this) return;          // a stopped or replaced scan must not touch the screen
                BluetoothDevice d = r.getDevice();
                String n = name(d);
                if (seen.contains(d.getAddress()) || n.equals(d.getAddress())) return;
                seen.add(d.getAddress());
                found.addView(Ui.button(MainActivity.this, n + (looksLikeObd(n) ? "   (OBD adapter)" : ""),
                        looksLikeObd(n) ? Ui.BLUE : Ui.CARD, v -> connectTo(d, true, takeAfterConnect())),
                        Ui.lp(MainActivity.this, Ui.MATCH, Ui.WRAP, 0, 3));
            }
        };
        try {
            s.startScan(cb);
            scanner = s;
            scanCallback = cb;
            btn.setText("Searching...");
            Engine.ui.postDelayed(() -> {
                if (scanCallback != cb) return;   // already stopped (connecting, or left the screen)
                stopScan();
                btn.setText("Search again");
                if (seen.isEmpty())
                    found.addView(Ui.text(this, "Nothing found. Before Android 12, Location must be switched on to search.", 13, Ui.ORANGE));
            }, 10000);
        } catch (SecurityException e) {
            toast("Allow 'Nearby devices' (or Location on older Android) for this app.");
        }
    }

    private void connectTo(BluetoothDevice d, boolean ble, Consumer<MainActivity> then) {
        if (Engine.trip != null) {
            toast("Stop the recording first.");
            return;
        }
        stopScan();
        String n = name(d);
        Context app = getApplicationContext();
        BluetoothAdapter adapter = adapter();
        runJob("Connecting", "connect", false, (out) -> {
            Engine.connecting = true;
            Engine.onScreen(MainActivity::updateStatus);
            try {
                if (Engine.elm != null) {
                    Engine.elm.close();
                    Engine.elm = null;
                    Engine.car = null;
                }
                Engine.ui.post(Engine::resetSession);
                out.line("Connecting to " + n + (ble ? " over Bluetooth LE..." : "..."));
                Link link = ble ? BleLink.connect(app, d) : BtClassicLink.connect(adapter, d);
                out.line(Out.GOOD, "Bluetooth connected: " + link.describe());
                out.line("Talking to the adapter and the car...");
                Elm327 e = new Elm327(link);
                Engine.connectingElm = e;
                try {
                    e.init("0");
                    out.line("Adapter: " + e.adapterInfo("ATI") + "   voltage: " + e.adapterInfo("ATRV"));
                    Car c = new Car(e, root, prefs.getString("vin", ""), prefs.getString("profile", ""));
                    Engine.elm = e;
                    Engine.car = c;
                    Engine.adapterName = n;
                } catch (IOException ex) {
                    e.close();
                    throw ex;
                }
            } finally {
                Engine.connecting = false;
                Engine.connectingElm = null;
            }
            prefs.edit().putString("lastAddr", d.getAddress()).putString("lastName", n)
                    .putString("lastType", ble ? "ble" : "classic").apply();
            out.line(Out.GOOD, "Connected. " + Engine.car.title());
            if (!Engine.car.isEscapeHybrid())
                out.line(Out.WARN, "The Escape Hybrid profile was not detected. If this is a 2005-2008 Escape (or Mariner) Hybrid, "
                        + "choose it in Settings and connect again.");
        }, true, then);
    }

    private void disconnect() {
        WriteGate.lock();
        if (Engine.trip != null || Engine.reconnecting) {
            toast("Stop the recording first.");
            return;
        }
        if (Engine.busy) Engine.cancelCurrent();   // the running task stops at its next request
        Engine.ui.post(Engine::resetSession);      // the verdict and the last reads belong to the car that was connected
        toast("Disconnecting...");
        Engine.worker.submit(() -> {
            if (Engine.elm != null) Engine.elm.close();
            Engine.elm = null;
            Engine.car = null;
            Engine.ui.post(() -> {
                if (Engine.app != null) DiagService.refresh(Engine.app);
                MainActivity a = Engine.screen;
                if (a != null && !a.isDestroyed()) a.showHome();
            });
        });
    }

    // ------------------------------------------------------------------ running a command

    private void runJob(String title, String session, boolean showBars, Job job) {
        runJob(title, session, showBars, job, false, null);
    }

    /**
     * Runs a car task on the worker thread, showing its output and saving it as a session.
     * then: run on the live screen after the task succeeded and the app is no longer busy.
     */
    private void runJob(String title, String session, boolean showBars, Job job, boolean noCarNeeded,
                        Consumer<MainActivity> then) {
        if (Engine.busy) {
            toast("Please wait for the current task, or press Stop.");
            return;
        }
        if (!noCarNeeded && !Engine.connected()) {
            needConnection(a -> a.runJob(title, session, showBars, job, false, then));
            return;
        }
        clearCancel();                 // a Stop from before must not stop this task
        Engine.busy = true;
        Engine.jobTitle = title;
        Engine.jobBars = showBars;
        Engine.jobText.clear();
        if (showBars) Engine.lastHybrid = null;
        synchronized (pendingLines) {
            pendingLines.clear();
        }
        showOutput(title, showBars, false);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        Engine.longJob = true;          // wake lock while a car read runs, also with the screen off
        DiagService.refresh(this);
        Out screenOut = (style, text) -> {
            synchronized (pendingLines) {
                pendingLines.add(new Object[]{style, text});
                if (!flushPosted) {
                    flushPosted = true;
                    Engine.ui.postDelayed(MainActivity::flushLines, 60);
                }
            }
        };
        final File rootDir = root;
        Engine.worker.submit(() -> {
            Files.Session s = null;
            boolean ok = false;
            try {
                s = new Files.Session(rootDir, session);
                Elm327 e = Engine.elm;
                if (e != null && !session.equals("readall") && !session.equals("connect")) s.recordRaw(e);
                job.run(Out.both(screenOut, s.out()));
                ok = true;
            } catch (Exception e) {
                String msg = e instanceof IOException ? e.getMessage() : e.toString();
                if ("stopped".equals(msg)) screenOut.line(Out.WARN, "Stopped.");
                else screenOut.line(Out.URGENT, "Problem: " + msg);
                if (s != null) s.error(e);
                checkStillConnected();
            } catch (OutOfMemoryError e) {
                screenOut.line(Out.URGENT, "Not enough memory on this phone for this task.");
                if (s != null) s.error(e);
            } finally {
                if (s != null) s.close();
                Elm327 e = Engine.elm;
                if (e != null) {
                    e.cancelled = false;
                    e.restoreTimeout();
                }
                Engine.busy = false;
                Engine.longJob = false;
                final boolean success = ok;
                Engine.ui.post(() -> {                   // also with no screen open: lets the wake lock go
                    if (Engine.app != null) DiagService.refresh(Engine.app);
                });
                Engine.onScreen(a -> {
                    if (Engine.trip == null) a.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    if (a.stopBtn != null) a.stopBtn.setVisibility(View.GONE);
                    a.updateStatus();
                    DiagService.refresh(a);
                    if (a.screen.equals("home")) a.showHome();        // remove the "Running" banner
                    else if (a.outScroll != null && !session.equals("readall") && !session.equals("discover")) {
                        ScrollView sv = a.outScroll;
                        Engine.ui.postDelayed(() -> sv.fullScroll(View.FOCUS_UP), 150);
                    }
                    if (session.equals("clear_execute") && !a.screen.equals("output")) a.toast("The clear has finished: see the audit log in Mechanic mode for its result.");
                    if (success && then != null) then.accept(a);     // only now, when no longer busy
                });
            }
        });
    }

    /** Runs on the worker thread after a failure: forgets the adapter if it no longer answers. */
    private static void checkStillConnected() {
        Elm327 e = Engine.elm;
        if (e == null) return;
        try {
            for (int i = 0; ; i++) {
                e.cancelled = false;
                try {
                    if (e.cmd("ATI", 3000).isEmpty()) throw new IOException("no answer");
                    break;
                } catch (IOException stop) {              // a second tap on Stop is not a lost connection
                    if (!"stopped".equals(stop.getMessage()) || i >= 20) throw stop;
                }
            }
        } catch (IOException ex) {
            e.close();
            Engine.elm = null;
            Engine.car = null;
            WriteGate.lock();                                  // Mechanic mode never survives a lost connection
            Engine.ui.post(() -> {
                Engine.resetSession();
                if (Engine.app != null) DiagService.refresh(Engine.app);
                MainActivity a = Engine.screen;
                if (a != null && !a.isDestroyed()) {
                    a.toast("The adapter connection was lost. Connect again.");
                    a.updateStatus();
                }
            });
        }
    }

    private static void flushLines() {
        SpannableStringBuilder sb = new SpannableStringBuilder();
        synchronized (pendingLines) {
            for (Object[] l : pendingLines) Ui.append(sb, (Integer) l[0], (String) l[1]);
            pendingLines.clear();
            flushPosted = false;
        }
        Engine.jobText.append(sb);
        MainActivity a = Engine.screen;
        if (a == null || a.outView == null) return;
        a.outView.append(sb);
        if (Engine.busy) {
            ScrollView sv = a.outScroll;
            sv.post(() -> sv.fullScroll(View.FOCUS_DOWN));
        }
    }

    private void stopPressed() {
        TripLog t = Engine.trip;
        if (t != null) t.stop();
        else if (Engine.reconnecting) {
            Engine.reconnectCancelled = true;
            Engine.cancelCurrent();
        } else if (Engine.busy) Engine.cancelCurrent();   // nothing running: nothing to stop
    }

    private static void clearCancel() {
        Elm327 e = Engine.elm;
        if (e != null) e.cancelled = false;
    }

    /** reattach: show the running (or last) task's output so far, instead of starting empty. */
    private void showOutput(String title, boolean showBars, boolean reattach) {
        LinearLayout col = Ui.column(this);
        LinearLayout top = Ui.row(this);
        top.addView(Ui.text(this, title, 18, Ui.TEXT), Ui.lp(this, 0, Ui.WRAP, 1, 0));
        Button stop = Ui.button(this, "Stop", Ui.RED, v -> stopPressed());
        top.addView(stop);
        top.addView(Ui.button(this, "Back", Ui.CARD, v -> showHome()), Ui.lp(this, Ui.WRAP, Ui.WRAP, 0, 4));
        col.addView(top);
        BlockBarsView bv = new BlockBarsView(this);
        bv.setVisibility(View.GONE);
        col.addView(bv);
        LinearLayout actions = Ui.row(this);
        col.addView(actions);
        if (showBars)
            actions.addView(Ui.button(this, "Read again", Ui.CARD, v -> open("hybrid")), Ui.lp(this, 0, Ui.WRAP, 1, 4));
        TextView tv = new TextView(this);
        tv.setTypeface(Typeface.MONOSPACE);
        tv.setTextSize(12);
        tv.setTextColor(Ui.TEXT);
        tv.setTextIsSelectable(true);
        tv.setText(reattach ? new SpannableStringBuilder(Engine.jobText) : "", TextView.BufferType.SPANNABLE);
        ScrollView sv = new ScrollView(this);
        LinearLayout inner = Ui.column(this);
        inner.addView(tv);
        sv.addView(inner);
        col.addView(sv, Ui.lp(this, Ui.MATCH, 0, 1, 0));
        setScreen("output", col);
        outView = tv;
        outScroll = sv;
        stopBtn = stop;
        bars = bv;
        outActions = actions;
        stop.setVisibility(Engine.busy ? View.VISIBLE : View.GONE);
        if (showBars) showBars();
    }

    /** After a Fault codes read: buttons for the mechanic's layer and for copying it. */
    void addCodeButtons() {
        if (outActions == null || Engine.lastCodes == null) return;
        outActions.addView(Ui.button(this, "Mechanic details", Ui.GREEN, v -> showMechanic()),
                Ui.lp(this, 0, Ui.WRAP, 1, 4));
        outActions.addView(Ui.button(this, "Copy for mechanic", Ui.CARD, v -> copyForMechanic()),
                Ui.lp(this, 0, Ui.WRAP, 1, 4));
    }

    /** Before a check: what the driver saw. The app cannot see the dashboard, and these answers change the advice. */
    private void showLights() {
        com.fordtool.escape.core.CarNotes notes = Engine.notes();
        LinearLayout col = Ui.column(this);
        col.addView(titleBar("Before the check"));
        col.addView(Ui.text(this, "\nIn the last weeks, did any of this happen? Tick it even if it is gone now. The app cannot see the dashboard.", 15, Ui.TEXT));
        final List<CheckBox> boxes = new ArrayList<>();
        for (int i = 0; i < com.fordtool.escape.core.CarNotes.QUESTIONS.length; i++) {
            CheckBox cb = new CheckBox(this);
            cb.setText(com.fordtool.escape.core.CarNotes.QUESTIONS[i]);
            cb.setTextColor(Ui.TEXT);
            cb.setChecked(notes.has(com.fordtool.escape.core.CarNotes.FLAGS[i]));
            col.addView(cb, Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 6));
            boxes.add(cb);
        }
        col.addView(Ui.button(this, "Check the car", Ui.GREEN, v -> {
            int seen = 0;
            for (int i = 0; i < boxes.size(); i++) if (boxes.get(i).isChecked()) seen |= com.fordtool.escape.core.CarNotes.FLAGS[i];
            try {
                if (Engine.car != null) com.fordtool.escape.core.CarNotes.setSeen(Engine.car.folder, seen);
            } catch (IOException e) {
                toast(e.getMessage());
            }
            open("wrong_go");
        }), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 8));
        setScreen("lights", scroll(col));
    }

    /** Remembered results stay until the car is repaired: this is the only way to remove them. */
    void addDismissButton() {
        if (outActions == null || Engine.notes().notes.isEmpty()) return;
        outActions.addView(Ui.button(this, "Repaired: forget old results", Ui.CARD, v -> new AlertDialog.Builder(this)
                .setTitle("Forget the remembered results?")
                .setMessage("Only do this after a repair. The app forgets the failed tests and codes it caught earlier on this car, and the warning lights you reported. "
                        + "Nothing is changed in the car.")
                .setPositiveButton("Keep them", null)
                .setNegativeButton("Forget them", (d, w) -> {
                    try {
                        if (Engine.car != null) com.fordtool.escape.core.CarNotes.dismiss(Engine.car.folder);
                        Engine.verdictKnown = false;
                        getSharedPreferences("settings", MODE_PRIVATE).edit().remove("lastSerious").apply();
                        toast("Forgotten. Check the car again.");
                    } catch (IOException e) {
                        toast(e.getMessage());
                    }
                    showHome();
                })
                .show()), Ui.lp(this, 0, Ui.WRAP, 1, 4));
    }

    private String mechanicText() {
        Car car = Engine.car;
        return Diag.mechanicText(Engine.lastCodes, car != null && car.isEscapeHybrid(), car == null ? "" : car.title(),
                Engine.lastSummary, Engine.lastUnread, Diag.clearNote(car), Engine.notes());
    }

    private void copyForMechanic() {
        try {
            android.content.ClipboardManager cm =
                    (android.content.ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            cm.setPrimaryClip(ClipData.newPlainText("Fault codes", mechanicText()));
            toast("Copied. Paste it into a message to your mechanic.");
        } catch (Exception e) {
            toast("Could not copy. Use Share data instead.");
        }
    }

    /** The mechanic's layer: likely causes in order, how to confirm each, Ford bulletins and recalls. */
    void showMechanic() {
        LinearLayout col = Ui.column(this);
        LinearLayout top = Ui.row(this);
        top.addView(Ui.text(this, "Mechanic details", 18, Ui.TEXT), Ui.lp(this, 0, Ui.WRAP, 1, 0));
        top.addView(Ui.button(this, "Back", Ui.CARD, v -> {
            showOutput(Engine.jobTitle.isEmpty() ? "Fault codes" : Engine.jobTitle, false, true);
            addCodeButtons();
        }), Ui.lp(this, Ui.WRAP, Ui.WRAP, 0, 4));
        col.addView(top);
        col.addView(Ui.button(this, "Copy for mechanic", Ui.GREEN, v -> copyForMechanic()),
                Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 4));
        TextView tv = new TextView(this);
        tv.setTypeface(Typeface.MONOSPACE);
        tv.setTextSize(12);
        tv.setTextColor(Ui.TEXT);
        tv.setTextIsSelectable(true);
        tv.setText(mechanicText());
        ScrollView sv = new ScrollView(this);
        sv.addView(tv);
        col.addView(sv, Ui.lp(this, Ui.MATCH, 0, 1, 0));
        setScreen("mechanic", col);
    }

    void showBars() {
        if (bars == null || Engine.lastHybrid == null) return;
        // The Escape Hybrid battery computer gives no per-block voltages, so there is no bar chart: the page lists the values.
        bars.setVisibility(View.GONE);
    }

    // ------------------------------------------------------------------ trip log

    void showTrip() {
        LinearLayout col = Ui.column(this);
        col.addView(titleBar("Record a trip"));
        updateStatus();
        TripLog running = Engine.trip;
        if (running == null && Engine.reconnecting) {
            col.addView(Ui.text(this, "The adapter connection dropped. Reconnecting (up to " + (Engine.watch ? WATCH_TRIES : RECONNECT_TRIES)
                    + " tries); recording continues by itself when it works. The trip so far is saved.", 15, Ui.ORANGE));
            col.addView(Ui.button(this, "Stop trying", Ui.RED, v -> stopPressed()), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 6));
            if (Engine.tripEvents.length() > 0) {
                TextView ev = Ui.text(this, "", 12, Ui.TEXT);
                ev.setText(new SpannableStringBuilder(Engine.tripEvents));
                col.addView(ev);
            }
            setScreen("trip", scroll(col));
            return;
        }
        if (running == null) {
            col.addView(Ui.text(this, "Records engine and hybrid data while you drive, re-checks fault codes, and "
                    + "lets you mark the moment a warning light comes on. Recording continues with the screen off "
                    + "or another app open (a notification shows it is running).", 13, Ui.DIM));
            EditText note = new EditText(this);
            note.setHint("What happens? e.g. triangle comes on uphill");
            note.setTextColor(Ui.TEXT);
            note.setHintTextColor(Ui.DIM);
            note.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);   // one line
            col.addView(note, Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 4));
            col.addView(Ui.button(this, "Start recording", Ui.GREEN, v -> {
                Engine.watch = false;
                startTrip(note.getText().toString());
            }), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 4));
            col.addView(Ui.button(this, "Parked watch (car standing still)", Ui.CARD, v -> startWatch(note.getText().toString())),
                    Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 4));
            col.addView(Ui.text(this, "Parked watch: for a fault that comes and goes while the car stands. The app re-reads the codes every 10 seconds and "
                    + "records what the car reports. Keep the car in READY (green car symbol), in the open air, and stay with it: with the key only at RUN the 12V "
                    + "battery drains. Stops by itself if the car stays silent for 30 minutes.", 12, Ui.DIM));
            col.addView(Ui.text(this, "\nSafety: the driver should not use the phone while driving. Let a passenger "
                    + "press MARK, or just drive: new fault codes are recorded automatically.", 13, Ui.ORANGE));
            setScreen("trip", scroll(col));
            return;
        }
        TextView state = Ui.text(this, "Recording...", 15, Ui.GREEN);
        col.addView(state);
        Button mark = Ui.button(this, "MARK THIS MOMENT\n(warning light came on)", Ui.ORANGE, v -> {
            TripLog t = Engine.trip;
            if (t != null) {
                t.marker();
                Alerts.buzz(MainActivity.this, 80);
            }
        });
        mark.setTextSize(22);
        mark.setMinHeight(Ui.dp(this, 130));
        col.addView(mark, Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 6));
        GridLayout grid = new GridLayout(this);
        grid.setColumnCount(3);
        String[] cells = {"Speed", "RPM", "Coolant", "Charge", "Pack V", "Module diff", "Batt temp", "12V", "Electronics"};
        int w = (getResources().getDisplayMetrics().widthPixels - Ui.dp(this, 40)) / 3;
        Map<String, TextView> live = new java.util.LinkedHashMap<>();
        for (String c : cells) {
            LinearLayout box = Ui.column(this);
            box.setBackground(Ui.round(Ui.CARD, this));
            box.setPadding(Ui.dp(this, 8), Ui.dp(this, 6), Ui.dp(this, 8), Ui.dp(this, 6));
            box.addView(Ui.text(this, c, 12, Ui.DIM));
            TextView v = Ui.text(this, "-", 20, Ui.TEXT);
            box.addView(v);
            live.put(c, v);
            GridLayout.LayoutParams lp = new GridLayout.LayoutParams();
            lp.width = w;
            lp.setMargins(Ui.dp(this, 3), Ui.dp(this, 3), Ui.dp(this, 3), Ui.dp(this, 3));
            grid.addView(box, lp);
        }
        col.addView(grid);
        col.addView(Ui.button(this, "Stop recording", Ui.RED, v -> {
            TripLog t = Engine.trip;
            if (t != null) t.stop();
        }), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 6));
        col.addView(Ui.text(this, "Events", 15, Ui.BLUE));
        TextView ev = Ui.text(this, "", 13, Ui.TEXT);
        ev.setText(new SpannableStringBuilder(Engine.tripEvents), TextView.BufferType.SPANNABLE);
        col.addView(ev);
        setScreen("trip", scroll(col));
        tripState = state;
        tripEvents = ev;
        liveCells.putAll(live);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Engine.lastSample != null) showSample(Engine.lastSample);
    }

    private static String fmt(Double v, String pattern) {
        return v == null ? "-" : String.format(Locale.ROOT, pattern, v);
    }

    /** True when the last check of THIS car said "Garage now" or "Do not drive". */
    private static boolean drivingAdvisedAgainst() {
        return Engine.driveLevel() >= 3;
    }

    /** Recording a trip or a test means driving: ask first when the last check said not to. */
    private void confirmDriving(String what, Runnable go) {
        if (!drivingAdvisedAgainst()) {
            go.run();
            return;
        }
        new AlertDialog.Builder(this)
                .setTitle("This car should not be driven now")
                .setMessage(what + " means driving the car, but the app's advice for this car is \"" + (Engine.driveLevel() >= 4
                        ? "Do not drive" : "Garage now") + "\" (see the Home card).\n\nAt standstill the app still reads "
                        + "everything it needs (Fault codes, Hybrid battery). Only drive if a mechanic told you to.")
                .setPositiveButton("Do not drive", null)
                .setNegativeButton("Drive anyway", (d, w) -> go.run())
                .show();
    }

    private void startTrip(String note) {
        if (drivingAdvisedAgainst() && Engine.trip == null) {
            confirmDriving("Recording a trip", () -> startTripNow(note));
            return;
        }
        startTripNow(note);
    }

    /** Parked watch: waits for a code to appear while the car stands still (no driving warning needed). */
    private void startWatch(String note) {
        if (Engine.trip == null) Engine.watch = true;
        startTripNow(note);
    }

    private void startTripNow(String note) {
        if (Engine.busy) {
            toast("Please wait for the current task to finish.");
            return;
        }
        if (!Engine.connected()) {
            needConnection(a -> a.startTrip(note));
            return;
        }
        beginTrip(note, 0);
        showTrip();
    }

    /** How many times one trip may continue in a new file after the connection dropped. */
    private static final int MAX_CONTINUES = 3, RECONNECT_TRIES = 3;
    /** A parked watch is waiting for a rare fault: try much longer to get the link back. */
    private static final int WATCH_CONTINUES = 20, WATCH_TRIES = 30;
    private static TripLog lastTrip;

    /**
     * Starts recording. Works with or without a screen, so a trip can continue after an automatic
     * reconnect while the phone is in a pocket. part: 0 for a new trip, 1.. for a continuation.
     */
    private static void beginTrip(String note, int part) {
        Context app = Engine.app;
        SharedPreferences prefs = app.getSharedPreferences("settings", MODE_PRIVATE);
        int every = prefs.getInt("codeEvery", 60);
        String fullNote = part == 0 ? note : note + (note.isEmpty() ? "" : " ")
                + "(part " + (part + 1) + ": continued after the adapter connection dropped)";
        TripLog t = new TripLog(Engine.car, (Engine.watch ? "PARKED WATCH. " : "") + fullNote, every, false, new TripLog.Listener() {
            @Override
            public void onSample(TripLog.Sample s) {
                Engine.ui.post(() -> {
                    Engine.lastSample = s;
                    MainActivity a = Engine.screen;
                    if (a != null) a.showSample(s);
                });
            }

            @Override
            public void onEvent(double time, String kind, String detail) {
                Engine.ui.post(() -> eventArrived(time, kind, detail));
            }
        });
        if (Engine.watch) t.setWatch();
        if (part > 0 && lastTrip != null) t.continueFrom(lastTrip);
        lastTrip = t;
        if (part == 0) Engine.tripEvents.clear();
        else Ui.append(Engine.tripEvents, Out.WARN, "----- reconnected: recording continues in a new file (part " + (part + 1) + ") -----");
        Engine.lastSample = null;
        Engine.tripStartedMs = System.currentTimeMillis();
        clearCancel();
        Engine.trip = t;
        Engine.busy = true;
        Engine.jobTitle = "Trip log";
        DiagService.refresh(app);     // foreground service + wake lock: keeps recording with the screen off
        final File rootDir = ShareProvider.root(app);
        Engine.worker.submit(() -> {
            File data = null;
            Files.Session s = null;
            try {
                s = new Files.Session(rootDir, "log");
                data = t.run(s.out());
            } catch (Exception e) {
                if (s != null) s.error(e);
                final String msg = e.getMessage();
                Engine.onScreen(a -> a.toast("Trip stopped: " + msg));
            } finally {
                if (s != null) s.close();
                boolean failed = t.lostConnection && !t.stoppedByUser();
                if (t.lostConnection) checkStillConnected();
                if (t.stoppedByUser()) failed = false;             // Stop pressed during that check
                clearCancel();
                // Reconnect only when the link really died; any other problem is shown once, with no retry loop.
                final boolean dropped = failed && !Engine.connected();
                final boolean otherProblem = failed && !dropped;
                final File d = data;
                // a parked watch waits for a rare fault: go on even when the adapter only paused
                final boolean tryAgain = (dropped || otherProblem && Engine.watch && Engine.connected()) && part < (Engine.watch ? WATCH_CONTINUES : MAX_CONTINUES);
                if (tryAgain) Engine.reconnecting = true;    // before trip ends, so the service stays on
                Engine.busy = tryAgain;
                Engine.trip = null;
                Engine.ui.post(() -> {
                    if (Engine.app != null) DiagService.refresh(Engine.app);   // releases the wake lock if done
                    if (tryAgain) {
                        reconnectAndContinue(note, part + 1, d);
                        return;
                    }
                    if (dropped)
                        Alerts.alert(app, "Trip recording stopped",
                                "The adapter connection dropped again. The trip so far is saved under Saved trips.", true);
                    else if (otherProblem)
                        Alerts.alert(app, "Trip recording stopped",
                                "The adapter reported a problem (details in the trip's events). The trip so far is saved "
                                        + "under Saved trips.", true);
                    tripFinished(d);
                });
            }
        });
    }

    /** UI thread: show the report of a finished trip if a screen is open (it is under Saved trips anyway). */
    private static void tripFinished(File d) {
        MainActivity a = Engine.screen;
        if (a == null || a.isDestroyed()) return;
        a.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (d != null) a.showTripReport(d);
        else a.showHome();
    }

    /** UI thread: the connection dropped during a trip. Try to reconnect a few times, then continue recording. */
    private static void reconnectAndContinue(String note, int part, File savedSoFar) {
        Context app = Engine.app;
        Engine.reconnectCancelled = false;
        Engine.onScreen(a -> {
            a.updateStatus();
            if (a.screen.equals("trip")) a.showTrip();
            else if (a.screen.equals("home")) a.showHome();
        });
        if (Engine.connected()) {       // the adapter still answers: continue at once
            finishReconnect(true, note, part, savedSoFar);
            return;
        }
        SharedPreferences prefs = app.getSharedPreferences("settings", MODE_PRIVATE);
        String addr = prefs.getString("lastAddr", null);
        boolean ble = "ble".equals(prefs.getString("lastType", ""));
        Engine.worker.submit(() -> {
            boolean ok = false;
            for (int i = 1; i <= (Engine.watch ? WATCH_TRIES : RECONNECT_TRIES) && !ok && !Engine.reconnectCancelled && addr != null; i++) {
                long wakeAt = System.nanoTime() + (i == 1 ? 3000 : 10000) * 1_000_000L;
                try {                              // short steps, so "Stop trying" works at once
                    while (System.nanoTime() < wakeAt && !Engine.reconnectCancelled) Thread.sleep(200);
                } catch (InterruptedException e) {
                    break;
                }
                if (Engine.reconnectCancelled) break;
                Engine.connecting = true;
                Elm327 e = null;
                try {
                    Link link = Engine.openLink(app, addr, ble);
                    e = new Elm327(link);
                    Engine.connectingElm = e;
                    e.init("0");
                    Car c = new Car(e, ShareProvider.root(app), prefs.getString("vin", ""), prefs.getString("profile", ""));
                    if (String.join(" ", c.elm.cmd("0100")).replace(" ", "").indexOf("4100") < 0)
                        throw new IOException("the car does not answer");
                    Engine.elm = e;
                    Engine.car = c;
                    ok = true;
                } catch (IOException | RuntimeException ex) {
                    if (e != null) e.close();
                } finally {
                    Engine.connecting = false;
                    Engine.connectingElm = null;
                }
            }
            final boolean success = ok;
            Engine.ui.post(() -> finishReconnect(success, note, part, savedSoFar));
        });
    }

    private static void finishReconnect(boolean ok, String note, int part, File savedSoFar) {
        Context app = Engine.app;
        boolean cancelled = Engine.reconnectCancelled;
        Engine.reconnecting = false;
        Engine.busy = false;
        if (ok && !cancelled && !TripLog.sameCar(lastTrip, Engine.car)) {
            lastTrip = null;
            DiagService.refresh(app);
            Engine.ui.post(Engine::resetSession);
            Engine.onScreen(MainActivity::updateStatus);
            Alerts.alert(app, "Recording stopped", "The adapter is in another car now, so the recording does not go on. The part so far is saved under Saved trips.", true);
            tripFinished(savedSoFar);
            return;
        }
        if (ok && !cancelled) {
            Alerts.alert(app, "Reconnected", "Trip recording continues (part " + (part + 1) + ").", false);
            beginTrip(note, part);
            MainActivity a = Engine.screen;
            if (a != null && !a.isDestroyed()) {
                a.updateStatus();
                if (a.screen.equals("trip")) a.showTrip();
                else if (a.screen.equals("home")) a.showHome();
            }
            return;
        }
        DiagService.refresh(app);
        Engine.onScreen(MainActivity::updateStatus);
        if (!cancelled)
            Alerts.alert(app, "Trip recording stopped",
                    "Could not reconnect (the adapter or the car does not answer). The trip so far is saved under Saved trips.", true);
        tripFinished(savedSoFar);
    }

    void showSample(TripLog.Sample s) {
        if (!screen.equals("trip") || liveCells.isEmpty() || tripState == null) return;
        TripLog t = Engine.trip;                       // read once: it can end at any moment
        long sec = (System.currentTimeMillis() - Engine.tripStartedMs) / 1000;
        tripState.setText(String.format(Locale.ROOT, "Recording  %d:%02d  |  %d samples  |  %d marker(s)",
                sec / 60, sec % 60, s.n, t != null ? t.markers() : 0));
        Map<String, Double> v = s.values, h = s.hybrid;
        liveCells.get("Speed").setText(fmt(v.get("Vehicle speed"), "%.0f km/h"));
        liveCells.get("RPM").setText(fmt(v.get("Engine RPM"), "%.0f"));
        liveCells.get("Coolant").setText(fmt(v.get("Coolant temp"), "%.0f C"));
        Double soc = h.get("soc");
        TextView socCell = liveCells.get("Charge");
        socCell.setText(fmt(soc, "%.0f %%"));
        socCell.setTextColor(soc != null && (soc < EscHybrid.SOC_LOW || soc > EscHybrid.SOC_HIGH) ? Ui.ORANGE : Ui.TEXT);
        liveCells.get("Pack V").setText(fmt(h.get("pack_v"), "%.0f V"));
        liveCells.get("Module diff").setText(fmt(s.blockGap, "%.2f V"));
        double tm = EscHybrid.battTempMax(h);
        Double tmax = Double.isNaN(tm) ? null : tm;
        TextView bt = liveCells.get("Batt temp");
        bt.setText(fmt(tmax, "%.0f C"));
        bt.setTextColor(tmax != null && tmax >= EscHybrid.BATT_VERY_HOT ? Ui.RED : tmax != null && tmax >= EscHybrid.BATT_HOT ? Ui.ORANGE : Ui.TEXT);
        Double aux = h.get("aux_v") != null ? h.get("aux_v") : v.get("Control module voltage");
        TextView auxCell = liveCells.get("12V");
        auxCell.setText(fmt(aux, "%.1f V"));
        boolean running = v.get("Engine RPM") != null && v.get("Engine RPM") > 0
                || v.get("Vehicle speed") != null && v.get("Vehicle speed") > 0;
        auxCell.setTextColor(aux != null && aux < 11.8 ? Ui.RED : aux != null && running && aux < 13.0 ? Ui.ORANGE : Ui.TEXT);
        Double me = h.get("mect");
        TextView meCell = liveCells.get("Electronics");
        meCell.setText(fmt(me, "%.0f C"));
        meCell.setTextColor(me != null && me >= EscHybrid.MECT_HOT ? Ui.RED : Ui.TEXT);
    }

    /** UI thread: keeps the event for rebuilt screens and alerts the driver, also with no screen open. */
    private static void eventArrived(double t, String kind, String detail) {
        boolean bad = kind.equals("code_new") || kind.equals("error") || kind.equals("car_off_stop")
                || kind.equals("trip_error") || kind.equals("urgent_at_start");
        int style = bad ? Out.URGENT : kind.equals("marker") || kind.equals("car_silent") || kind.equals("code_first_read") ? Out.WARN
                : kind.equals("car_back") ? Out.GOOD : Out.NORMAL;
        SpannableStringBuilder sb = new SpannableStringBuilder();
        Ui.append(sb, style, String.format(Locale.ROOT, "%5.0fs  %s: %s", t, kind, detail));
        Engine.tripEvents.append(sb);
        Context app = Engine.app;
        if (app != null) {
            switch (kind) {
                case "code_new":
                    Alerts.alert(app, "New fault code", detail, true);
                    break;
                case "urgent_at_start":
                    Alerts.alert(app, "Serious fault codes found", detail, true);
                    break;
                case "error":
                    Alerts.alert(app, "Trip: adapter connection lost", detail
                            + ". The app checks the connection and reconnects if it was lost.", true);
                    break;
                case "trip_error":
                    Alerts.alert(app, "Trip stopped", detail, true);
                    break;
                case "code_first_read":
                    Alerts.alert(app, "Fault code read", detail + ". This code list could not be read when the trip "
                            + "started, so the code may be older than this trip.", false);
                    break;
                case "car_silent":
                    Alerts.alert(app, "The car stopped answering", "Switched off? Recording slows down and stops "
                            + "after a while without an answer.", false);
                    break;
                case "car_off_stop":
                    Alerts.alert(app, "Trip recording stopped", "The car did not answer for a long time. "
                            + "The trip is saved under Saved trips.", false);
                    break;
                default:
                    break;
            }
        }
        MainActivity a = Engine.screen;
        if (a == null || a.isDestroyed()) return;
        if (kind.equals("code_new")) a.toast("New fault code: " + detail);
        if (a.tripEvents != null && a.screen.equals("trip")) a.tripEvents.append(sb);
    }

    void showTripReport(File data) {
        if (Engine.busy) {
            toast("Please wait for the current task, or press Stop.");
            return;
        }
        runJob("Trip report", "report", false, (out) -> Report.write(data, out), true, null);
        if (outActions != null)
            outActions.addView(Ui.button(this, "Share this trip", Ui.BLUE, v -> showShare(data)), Ui.lp(this, 0, Ui.WRAP, 1, 4));
    }

    // ------------------------------------------------------------------ saved trips

    private static final SimpleDateFormat NAME = new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.ROOT),
            NICE = new SimpleDateFormat("EEE d MMM yyyy, HH:mm", Locale.getDefault());

    private void showTrips() {
        LinearLayout col = Ui.column(this);
        col.addView(titleBar("Saved trips"));
        List<File> trips = Report.trips(root);
        if (trips.isEmpty()) col.addView(Ui.text(this, "No trips yet. Use Record a trip on the Home screen.", 14, Ui.DIM));
        for (File f : trips) {
            String label = f.getName();
            try {
                Date d = NAME.parse(f.getName().substring(5, 20));
                label = NICE.format(d) + "   (" + (f.length() / 1024) + " KB)";
            } catch (Exception ignored) {
            }
            col.addView(Ui.button(this, label, Ui.CARD, v -> showTripReport(f)), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 3));
        }
        setScreen("trips", scroll(col));
    }

    // ------------------------------------------------------------------ sharing (file work, never waits for the car)

    private String deviceInfo() {
        return Build.MANUFACTURER + " " + Build.MODEL + ", Android " + Build.VERSION.RELEASE;
    }

    private void showShare(File trip) {
        LinearLayout col = Ui.column(this);
        col.addView(titleBar("Share data"));
        col.addView(Ui.text(this, "Makes one zip file with " + (trip != null ? "this trip" : "the latest trip")
                + ", its summary, the last 20 command outputs and the last full read. Send it to Claude for analysis "
                + "(share it to the Claude app, or save it to Downloads and attach it in a chat).\n\n"
                + "Privacy: the zip contains the car's full VIN and this phone's model and Android version. "
                + "Share it only with someone you trust.", 13, Ui.DIM));
        col.addView(Ui.button(this, trip != null ? "Make zip of this trip" : "Make zip of the latest trip", Ui.BLUE,
                v -> makeZip(trip, false)), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 4));
        col.addView(Ui.button(this, "Make zip of everything saved", Ui.CARD, v -> makeZip(null, true)),
                Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 4));
        setScreen("share", scroll(col));
    }

    private void makeZip(File trip, boolean everything) {
        toast("Making the zip...");
        final File rootDir = root;
        final String dev = deviceInfo();
        Engine.io.submit(() -> {
            try {
                File zip = Share.build(rootDir, trip, everything, dev);
                Engine.onScreen(a -> {
                    if (zip == null) a.toast("Nothing to share yet. Run Fault codes or record a trip first.");
                    else a.zipReady(zip);
                });
            } catch (IOException | OutOfMemoryError e) {
                Engine.onScreen(a -> a.toast("Could not make the zip: " + e.getMessage()));
            }
        });
    }

    private void zipReady(File zip) {
        String size = String.format(Locale.ROOT, "%.1f MB", zip.length() / 1048576.0);
        new AlertDialog.Builder(this)
                .setTitle("Zip ready (" + size + ")")
                .setMessage(zip.getName())
                .setPositiveButton("Share...", (d, w) -> {
                    Uri uri = ShareProvider.uriFor(zip);
                    Intent i = new Intent(Intent.ACTION_SEND);
                    i.setType("application/zip");
                    i.putExtra(Intent.EXTRA_STREAM, uri);
                    i.putExtra(Intent.EXTRA_SUBJECT, "Escape Hybrid diagnostic data " + zip.getName());
                    i.setClipData(ClipData.newRawUri("", uri));
                    i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    startActivity(Intent.createChooser(i, "Send the data"));
                })
                .setNeutralButton("Save to Downloads", (d, w) -> saveToDownloads(zip))
                .setNegativeButton("Close", null)
                .show();
    }

    private void saveToDownloads(File zip) {
        if (Build.VERSION.SDK_INT < 29) {
            toast("Saving to Downloads needs Android 10 or newer; use Share instead.");
            return;
        }
        Context app = getApplicationContext();
        Engine.io.submit(() -> {
            try {
                ContentValues cv = new ContentValues();
                cv.put(MediaStore.Downloads.DISPLAY_NAME, zip.getName());
                cv.put(MediaStore.Downloads.MIME_TYPE, "application/zip");
                cv.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/FordTool");
                Uri u = app.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                if (u == null) throw new IOException("Downloads is not available");
                try (OutputStream os = app.getContentResolver().openOutputStream(u); InputStream in = new FileInputStream(zip)) {
                    if (os == null) throw new IOException("Downloads is not available");
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
                }
                Engine.onScreen(a -> a.toast("Saved to Downloads/FordTool/" + zip.getName()));
            } catch (IOException e) {
                Engine.onScreen(a -> a.toast("Could not save: " + e.getMessage()));
            }
        });
    }

    // ------------------------------------------------------------------ settings and help

    private void showSettings() {
        LinearLayout col = Ui.column(this);
        col.addView(titleBar("Settings"));
        col.addView(Ui.text(this, "\nCar profile", 15, Ui.BLUE));
        RadioGroup rg = new RadioGroup(this);
        String[][] opts = {{"", "Automatic (from the VIN)"}, {Car.ESCAPE_HYBRID, "Escape / Mariner Hybrid (2005-2008)"},
                {Car.FORD, "Other Ford / Mercury"}};
        String cur = prefs.getString("profile", "");
        for (int i = 0; i < opts.length; i++) {
            RadioButton r = new RadioButton(this);
            r.setText(opts[i][1]);
            r.setTextColor(Ui.TEXT);
            r.setId(100 + i);
            rg.addView(r);
            if (opts[i][0].equals(cur)) rg.check(100 + i);
        }
        col.addView(rg);

        col.addView(Ui.text(this, "\nVIN (only if the car does not report one)", 15, Ui.BLUE));
        EditText vin = new EditText(this);
        vin.setText(prefs.getString("vin", ""));
        vin.setTextColor(Ui.TEXT);
        vin.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS);
        col.addView(vin);

        col.addView(Ui.text(this, "\nRe-check fault codes during a trip every (seconds, 0 = off)", 15, Ui.BLUE));
        EditText every = new EditText(this);
        every.setText(String.valueOf(prefs.getInt("codeEvery", 60)));
        every.setTextColor(Ui.TEXT);
        every.setInputType(InputType.TYPE_CLASS_NUMBER);
        col.addView(every);

        col.addView(Ui.text(this, "\nMechanic mode PIN (optional; leave empty for none)", 15, Ui.BLUE));
        EditText pin = new EditText(this);
        pin.setText(prefs.getString("mechPin", ""));
        pin.setTextColor(Ui.TEXT);
        pin.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_VARIATION_PASSWORD);
        col.addView(pin);
        col.addView(Ui.text(this, "A PIN only stops accidental use by someone who picks up the phone; it is not strong security.", 12, Ui.DIM));

        col.addView(Ui.button(this, "Save", Ui.GREEN, v -> {
            String vv = vin.getText().toString().trim().toUpperCase(Locale.ROOT);
            if (!vv.isEmpty() && !com.fordtool.escape.core.Obd.validVinText(vv)) {
                toast("A VIN has 17 letters and digits (no I, O or Q).");
                return;
            }
            int sel = rg.getCheckedRadioButtonId() - 100;
            int ev;
            try {
                ev = Integer.parseInt(every.getText().toString().trim());
            } catch (NumberFormatException e) {
                ev = 60;
            }
            prefs.edit().putString("vin", vv).putString("profile", sel >= 0 && sel < opts.length ? opts[sel][0] : "")
                    .putInt("codeEvery", Math.max(0, ev))
                    .putString("mechPin", pin.getText().toString().trim()).apply();
            toast("Saved. Profile and VIN changes apply the next time you connect.");
            showHome();
        }), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 6));
        col.addView(Ui.text(this, "\nSaved files: " + root.getPath() + "\nApp version " + Files.APP_VERSION, 12, Ui.DIM));
        setScreen("settings", scroll(col));
    }

    private void showHelp() {
        LinearLayout col = Ui.column(this);
        col.addView(titleBar("How to use"));
        String help = "1. Plug the KW906 into the OBD port under the dashboard (driver's side).\n\n"
                + "2. Start the car: key to START, then let go. The green car symbol (READY) lights; the engine may stop by itself, that is normal. "
                + "(Key at RUN without starting = ON; the computers answer in ON or READY.)\n\n"
                + "3. First time only: open Android Bluetooth settings, pair \"KONNWEI\" (PIN 1234 if asked).\n\n"
                + "4. In this app press Connect and pick KONNWEI. Next time, Connect reconnects by itself.\n\n"
                + "The bottom bar: Home (the verdict card and the main tiles), Codes, Battery, Tests, and More (Mechanic mode, "
                + "saved trips, sharing, settings, extra reads). On Home, tap Check the car: it first asks which warnings you saw (the app cannot see the dashboard), then reads the codes and the hybrid data, "
                + "and the card says what is wrong and whether you can drive. Failed tests and serious codes caught on a drive stay on the card. After the repair, "
                + "tap 'Repaired: forget old results' on that page.\n\n"
                + "5. Fault codes: every unit's codes with what they mean and what to check.\n"
                + "   Hybrid battery: charge, voltage, module voltage difference, temperatures, current limits and the 12 V "
                + "(data numbers from Escape Hybrid owners, not confirmed by Ford).\n"
                + "   Discover units, then Full read once, to save everything the car reports.\n\n"
                + "6. Record a trip (Home tile): type what happens, press Start. Recording continues with the screen off; a "
                + "notification shows it. When a warning light comes on, a passenger presses MARK. Press Stop when parked.\n"
                + "   The phone beeps, vibrates and shows a notification for a new fault code, a lost adapter "
                + "connection (it reconnects by itself and keeps recording) or a car that stops answering "
                + "(recording stops by itself after 5 minutes, a parked watch after 30, so it does not drain the phone).\n\n"
                + "7. Share data (under More): makes one zip. Share it to the Claude app (or save to Downloads and attach it).\n\n"
                + "Only one app can use the adapter at a time: close other OBD apps first.\n\n"
                + "Your trips are kept inside the app. Before uninstalling it, use Share data (Save to "
                + "Downloads) to keep a copy.\n\n"
                + "8. Guided tests: step-by-step checks (12 V charging, 12 V at rest, battery cooling, electronics coolant pump, battery under load). "
                + "The app only watches and judges; it changes nothing in the car.\n\n"
                + "9. Mechanic mode (under More; for a mechanic, or for you after a repair): locked until you type MECHANIC. "
                + "It can clear stored fault codes, one control unit at a time. Before every clear the app saves a "
                + "snapshot of the codes and readings, shows exactly which codes will be erased, and asks you to type CLEAR. "
                + "Everything it does is written to an audit log. Clearing codes does not repair anything: a real fault "
                + "comes back, at once or only after days. It never touches airbag, key, immobiliser or ECU programming.\n\n"
                + "Ford-specific: the 2005-2008 Escape Hybrid had a safety recall for the motor electronics coolant pump (Ford 14S19, "
                + "NHTSA 14V-526). If 'Stop safely now' shows, ask a Ford dealer whether it was done on this VIN.\n\n"
                + "Not covered: airbags, and the power steering. If the steering suddenly becomes heavy or a steering message shows, do not drive. Brakes are only "
                + "checked when the brake computer (760) answers.\n\n"
                + "SAFETY: do not use the phone while driving. Outside Mechanic mode the app only reads. "
                + "If a code says high-voltage fault, do not touch orange cables.";
        col.addView(Ui.text(this, help, 14, Ui.TEXT));
        setScreen("help", scroll(col));
    }

    // ------------------------------------------------------------------ guided tests (read-only)

    void showGuided() {
        LinearLayout col = Ui.column(this);
        col.addView(titleBar("Guided tests"));
        col.addView(Ui.text(this, "\nThe app tells you what to do and watches the car's readings. It only reads; "
                + "it changes nothing in the car. Limits are owner-community rules of thumb, not Ford specifications.", 13, Ui.DIM));
        for (Guided.Test t : Guided.TESTS)
            col.addView(Ui.button(this, t.title, Ui.CARD, v -> showGuidedIntro(t)), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 4));
        col.addView(Ui.button(this, "After-repair check (compare with the last snapshot)", Ui.GREEN, v -> startAfterRepair()),
                Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 4));
        setScreen("guided", scroll(col));
    }

    private void showGuidedIntro(Guided.Test t) {
        LinearLayout col = Ui.column(this);
        LinearLayout top = Ui.row(this);
        top.addView(Ui.text(this, t.title, 18, Ui.TEXT), Ui.lp(this, 0, Ui.WRAP, 1, 0));
        top.addView(Ui.button(this, "Back", Ui.CARD, v -> showGuided()), Ui.lp(this, Ui.WRAP, Ui.WRAP, 0, 4));
        col.addView(top);
        col.addView(Ui.text(this, "\n" + t.summary, 14, Ui.TEXT));
        col.addView(Ui.text(this, "\nSafety: " + t.safety, 14, Ui.ORANGE));
        StringBuilder sb = new StringBuilder("\nWhat you do (about " + (t.totalSeconds() + 59) / 60 + " minutes):\n");
        for (int i = 0; i < t.steps.size(); i++) sb.append(i + 1).append(". ").append(t.steps.get(i).text).append("\n");
        col.addView(Ui.text(this, sb.toString(), 14, Ui.TEXT));
        col.addView(Ui.text(this, "The app waits a few seconds before each step so you can get ready. Stop ends the test early "
                + "and still gives a result from what was recorded.", 12, Ui.DIM));
        col.addView(Ui.button(this, "Start the test", Ui.GREEN, v -> {
            if (t.drives) confirmDriving("This test", () -> startGuided(t));
            else startGuided(t);
        }), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 8));
        setScreen("guidedIntro", scroll(col));
    }

    private void startGuided(Guided.Test t) {
        runJob(t.title, "guided_" + t.id, false, (out) -> {
            Engine.longJob = true;
            Engine.ui.post(() -> {
                if (Engine.app != null) DiagService.refresh(Engine.app);
            });
            try {
                Car c = Engine.car;
                Guided.Verdict v = Guided.run(c, t, out, Guided.live(c));
                if (v.question != null) Engine.onScreen(a -> a.askGuided(c, t, v));
            } finally {
                Engine.longJob = false;
                Engine.ui.post(() -> {
                    if (Engine.app != null) DiagService.refresh(Engine.app);
                });
            }
        });
    }

    /** The question only the user can answer (did the pump run, was the car READY); the answer completes the result. */
    private void askGuided(Car c, Guided.Test t, Guided.Verdict v) {
        new AlertDialog.Builder(this)
                .setTitle(t.title)
                .setMessage(v.question)
                .setPositiveButton("Yes", (d, w) -> guidedAnswer(c, t, v, 1))
                .setNegativeButton("No", (d, w) -> guidedAnswer(c, t, v, 0))
                .setNeutralButton("Not sure", (d, w) -> guidedAnswer(c, t, v, -1))
                .show();
    }

    private void guidedAnswer(Car c, Guided.Test t, Guided.Verdict v, int ans) {
        SpannableStringBuilder sb = new SpannableStringBuilder("\n");
        try {
            Guided.answer(c, t, v, ans, (style, text) -> Ui.append(sb, style, text));
        } catch (IOException e) {
            Ui.append(sb, Out.URGENT, "The result could not be saved: " + e.getMessage());
        }
        Engine.jobText.append(sb);
        if (outView != null && screen.equals("output")) {
            outView.append(sb);
            ScrollView s = outScroll;
            if (s != null) s.post(() -> s.fullScroll(View.FOCUS_DOWN));
        }
    }

    private void startAfterRepair() {
        runJob("After-repair check", "after_repair", false, (out) -> Guided.afterRepair(Engine.car, out));
    }

    // ------------------------------------------------------------------ Mechanic mode (locked by default)

    void showMechanicEntry() {
        if (WriteGate.isOn()) showMechanicHome();
        else showMechanicGate();
    }

    private void showMechanicGate() {
        LinearLayout col = Ui.column(this);
        col.addView(titleBar("Mechanic mode"));
        col.addView(Ui.text(this, "\nMechanic mode lets this app CLEAR stored fault codes in the car, one control unit at a time.\n\n"
                + "- Clearing does not repair anything. If the fault is still there, the code comes straight back.\n"
                + "- It also erases the freeze frame and resets the readiness monitors.\n"
                + "- Before every clear the app saves a snapshot of the codes and readings and writes an audit log.\n"
                + "- The engine / powertrain computer is the normal choice. The transaxle computer has its own extra switch "
                + "because that request is not yet confirmed on a real Escape Hybrid.\n"
                + "- Use it parked, with a stable adapter connection. A cheap clone adapter is fine for reading but less safe for writing.\n"
                + "- It never touches airbag, immobiliser, key, ECU programming or mileage.\n\n"
                + "It locks again after 30 minutes, when you disconnect and when you close the app.", 14, Ui.TEXT));
        String pinSet = prefs.getString("mechPin", "");
        col.addView(Ui.text(this, "\nType MECHANIC (capital letters) to unlock:", 14, Ui.ORANGE));
        EditText word = new EditText(this);
        word.setTextColor(Ui.TEXT);
        word.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS);
        col.addView(word);
        EditText pin = null;
        if (!pinSet.isEmpty()) {
            col.addView(Ui.text(this, "PIN:", 14, Ui.ORANGE));
            pin = new EditText(this);
            pin.setTextColor(Ui.TEXT);
            pin.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_VARIATION_PASSWORD);
            col.addView(pin);
        }
        final EditText pinField = pin;
        col.addView(Ui.button(this, "Unlock Mechanic mode", Ui.RED, v -> {
            if (pinField != null && !pinSet.equals(pinField.getText().toString().trim())) {
                toast("Wrong PIN.");
                return;
            }
            if (!WriteGate.unlock(word.getText().toString())) {
                toast("Type MECHANIC exactly, in capital letters.");
                return;
            }
            updateStatus();
            showMechanicHome();
        }), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 8));
        setScreen("mechgate", scroll(col));
    }

    void showMechanicHome() {
        if (!WriteGate.isOn()) {
            showMechanicGate();
            return;
        }
        updateStatus();
        LinearLayout col = Ui.column(this);
        col.addView(titleBar("Mechanic mode ON"));
        col.addView(Ui.text(this, "\nLocks itself in " + WriteGate.minutesLeft() + " minutes. This app can now clear codes.", 14, Ui.RED));
        col.addView(Ui.button(this, "Clear fault codes...", Ui.RED, v -> showClearChooser()), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 6));
        col.addView(Ui.button(this, "Guided tests", Ui.CARD, v -> showGuided()), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 4));
        col.addView(Ui.button(this, "After-repair check", Ui.GREEN, v -> startAfterRepair()), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 4));
        col.addView(Ui.button(this, "Audit log (what this app did to the car)", Ui.CARD, v -> showAudit()), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 4));
        col.addView(Ui.button(this, "Lock Mechanic mode now", Ui.BLUE, v -> {
            WriteGate.lock();
            updateStatus();
            showHome();
        }), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 8));
        setScreen("mechhome", scroll(col));
    }

    private void showClearChooser() {
        if (!WriteGate.isOn()) {
            showMechanicGate();
            return;
        }
        LinearLayout col = Ui.column(this);
        LinearLayout top = Ui.row(this);
        top.addView(Ui.text(this, "Clear fault codes", 18, Ui.TEXT), Ui.lp(this, 0, Ui.WRAP, 1, 0));
        top.addView(Ui.button(this, "Back", Ui.CARD, v -> showMechanicHome()), Ui.lp(this, Ui.WRAP, Ui.WRAP, 0, 4));
        col.addView(top);
        col.addView(Ui.steps(this, CLEAR_STEPS, 1));
        col.addView(Ui.text(this, "\nChoose the control units to clear. Park the car, handbrake on, adapter plugged in firmly. "
                + "The engine / powertrain computer holds the engine and most hybrid codes on this car.", 14, Ui.TEXT));
        final List<CheckBox> boxes = new ArrayList<>();
        final List<WriteGate.Unit> units = new ArrayList<>();
        for (WriteGate.Unit u : WriteGate.Unit.values()) {
            if (u.experimental && !WriteGate.brakeAllowed()) continue;
            CheckBox cb = new CheckBox(this);
            cb.setText(u.title + " (" + u.addr + ")");
            cb.setTextColor(Ui.TEXT);
            cb.setChecked(u == WriteGate.Unit.ENGINE);
            col.addView(cb);
            boxes.add(cb);
            units.add(u);
            String note = u == WriteGate.Unit.ENGINE ? "Also erases its freeze frame and resets the readiness monitors."
                    : "EXPERIMENTAL: not yet confirmed on a real Escape Hybrid. Also erases its own freeze frame.";
            col.addView(Ui.text(this, "   " + note, 12, Ui.DIM));
        }
        if (!WriteGate.brakeAllowed())
            col.addView(Ui.button(this, "Turn on the transaxle unit option...", Ui.CARD, v -> askBrakeSwitch()), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 6));
        col.addView(Ui.button(this, "Read the codes and prepare", Ui.RED, v -> {
            List<WriteGate.Unit> chosen = new ArrayList<>();
            for (int i = 0; i < boxes.size(); i++) if (boxes.get(i).isChecked()) chosen.add(units.get(i));
            if (chosen.isEmpty()) {
                toast("Choose at least one control unit.");
                return;
            }
            prepareClear(chosen);
        }), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 8));
        col.addView(Ui.text(this, "Nothing is erased yet. The next step reads the codes, saves a snapshot and shows what would be erased.", 12, Ui.DIM));
        setScreen("mechclear", scroll(col));
    }

    private void askBrakeSwitch() {
        EditText et = new EditText(this);
        et.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS);
        new AlertDialog.Builder(this)
                .setTitle("Transaxle unit option")
                .setMessage("The transaxle computer's clear request has not been confirmed on a real Escape Hybrid. It may be refused "
                        + "or do nothing, and a real fault returns at once.\n\nType TCM to turn the option on for this session.")
                .setView(et)
                .setPositiveButton("Turn on", (d, w) -> {
                    if (WriteGate.unlockBrake(et.getText().toString())) showClearChooser();
                    else toast("Type TCM exactly, in capital letters.");
                })
                .setNegativeButton("Cancel", null)
                .show();
    }

    private void prepareClear(List<WriteGate.Unit> chosen) {
        Engine.lastPlan = null;
        runJob("Preparing to clear", "clear_prepare", false, (out) -> {
            WriteGate.Plan p = WriteGate.prepare(Engine.car, chosen, Engine.trip != null, out);
            Engine.ui.post(() -> Engine.lastPlan = p);
        }, false, a -> Engine.ui.postDelayed(() -> {
            // only if the user is still watching the preparation and a plan exists (a refusal stays on screen)
            if ("output".equals(a.screen) && Engine.lastPlan != null) a.showClearConfirm();
        }, 200));
    }

    private void showClearConfirm() {
        WriteGate.Plan plan = Engine.lastPlan;
        LinearLayout col = Ui.column(this);
        LinearLayout top = Ui.row(this);
        top.addView(Ui.text(this, "Confirm: erase codes", 18, Ui.TEXT), Ui.lp(this, 0, Ui.WRAP, 1, 0));
        top.addView(Ui.button(this, "Cancel", Ui.CARD, v -> {
            Engine.lastPlan = null;
            showMechanicHome();
        }), Ui.lp(this, Ui.WRAP, Ui.WRAP, 0, 4));
        col.addView(top);
        col.addView(Ui.steps(this, CLEAR_STEPS, 2));
        if (plan == null) {
            col.addView(Ui.text(this, "\nNo plan is waiting. Start again from Clear fault codes.", 14, Ui.TEXT));
            setScreen("mechconfirm", scroll(col));
            return;
        }
        TextView tv = new TextView(this);
        tv.setTypeface(Typeface.MONOSPACE);
        tv.setTextSize(13);
        tv.setTextColor(Ui.TEXT);
        tv.setText("\n" + plan.text);
        col.addView(tv);
        if (!plan.isEmpty()) {
            col.addView(Ui.text(this, "\nType CLEAR (capital letters) to erase exactly these codes:", 14, Ui.ORANGE));
            EditText word = new EditText(this);
            word.setTextColor(Ui.TEXT);
            word.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS);
            col.addView(word);
            col.addView(Ui.button(this, "Erase these codes now", Ui.RED, v -> {
                WriteGate.Ticket t = WriteGate.confirm(plan, word.getText().toString());
                if (t == null) {
                    toast(WriteGate.isOn() ? "Type CLEAR exactly, in capital letters (or the plan is older than 10 minutes: prepare again)."
                            : "Mechanic mode is locked.");
                    return;
                }
                if (!Engine.connected() || Engine.car != plan.car) {
                    // never reconnect into a clear: the confirmation was for one particular car and connection
                    Engine.lastPlan = null;
                    toast("The connection changed since you prepared this. Nothing was sent. Prepare the clear again.");
                    showMechanicHome();
                    return;
                }
                Engine.lastPlan = null;
                runJob("Clearing codes", "clear_execute", false, (out) -> {
                    WriteGate.Result r = WriteGate.execute(Engine.car, t, out);
                    if (r.sent() > 0) Engine.ui.post(Engine::resetSession);   // the codes changed: the old verdict and code list are stale
                    for (WriteGate.UnitResult u : r.units)
                        if (u.status == WriteGate.Status.NOT_SENT || u.status == WriteGate.Status.NO_ANSWER) {
                            checkStillConnected();          // a dead link locks Mechanic mode and shows "Not connected"
                            break;
                        }
                }, false, a -> a.addAfterButtons());
            }), Ui.lp(this, Ui.MATCH, Ui.WRAP, 0, 8));
        }
        setScreen("mechconfirm", scroll(col));
    }

    /** After a clear: a button for the after-repair check. */
    void addAfterButtons() {
        if (outActions == null) return;
        outActions.addView(Ui.button(this, "After-repair check", Ui.GREEN, v -> startAfterRepair()), Ui.lp(this, 0, Ui.WRAP, 1, 4));
    }

    private void showAudit() {
        Car car = Engine.car;
        LinearLayout col = Ui.column(this);
        LinearLayout top = Ui.row(this);
        top.addView(Ui.text(this, "Audit log", 18, Ui.TEXT), Ui.lp(this, 0, Ui.WRAP, 1, 0));
        top.addView(Ui.button(this, "Back", Ui.CARD, v -> showMechanicHome()), Ui.lp(this, Ui.WRAP, Ui.WRAP, 0, 4));
        col.addView(top);
        TextView tv = new TextView(this);
        tv.setTypeface(Typeface.MONOSPACE);
        tv.setTextSize(11);
        tv.setTextColor(Ui.TEXT);
        tv.setTextIsSelectable(true);
        if (car == null) tv.setText("\nConnect to the car first: the audit log is kept in each car's folder.");
        else {
            List<String> lines = AuditLog.lines(car.folder);
            tv.setText(lines.isEmpty()
                    ? "\nNothing was ever cleared with this app on this car.\n"
                    : "\nThis lists only what THIS app did. It cannot show clearing done with another tool.\n\n" + String.join("\n\n", lines));
        }
        ScrollView sv = new ScrollView(this);
        sv.addView(tv);
        col.addView(sv, Ui.lp(this, Ui.MATCH, 0, 1, 0));
        setScreen("mechaudit", col);
    }
}
