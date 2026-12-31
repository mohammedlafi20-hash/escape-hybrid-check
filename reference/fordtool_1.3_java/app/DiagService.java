package com.fordtool.escape.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * Keeps the app alive while it is connected or recording: a foreground service of type
 * "connected device" with a status notification, plus a partial wake lock during a trip so
 * recording continues with the screen off or while another app is open.
 */
public class DiagService extends Service {
    private static final String CHANNEL = "status";
    private static final int ID = 1;
    private static volatile DiagService running;
    private PowerManager.WakeLock wake;

    /** Call on the UI thread whenever the connection or trip state changes. */
    static void refresh(Context ctx) {
        Context app = ctx.getApplicationContext();
        boolean want = Engine.connected() || Engine.trip != null || Engine.reconnecting;
        DiagService s = running;
        if (!want) {
            if (s != null) app.stopService(new Intent(app, DiagService.class));
            return;
        }
        if (s != null) {
            s.update();
            return;
        }
        // A "connected device" foreground service may only start with the Nearby devices permission
        // (Android 14 refuses it otherwise, and a refused start can crash the app).
        if (Build.VERSION.SDK_INT >= 31
                && app.checkSelfPermission(android.Manifest.permission.BLUETOOTH_CONNECT)
                != android.content.pm.PackageManager.PERMISSION_GRANTED) return;
        try {
            app.startForegroundService(new Intent(app, DiagService.class));
        } catch (RuntimeException e) {
            // Android does not allow starting it right now (app in the background); the app still
            // works while it is on screen, and the next refresh from the screen starts it.
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = this;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null && nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Connection and trip status",
                    NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Shown while the app is connected to the adapter or recording a trip");
            nm.createNotificationChannel(ch);
        }
        try {                                    // at once: a stop before onStartCommand would otherwise crash the app
            if (Build.VERSION.SDK_INT >= 29) startForeground(ID, build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
            else startForeground(ID, build());
        } catch (RuntimeException e) {
            // onStartCommand tries again and stops the service if Android refuses
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            if (Build.VERSION.SDK_INT >= 29)
                startForeground(ID, build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
            else startForeground(ID, build());
        } catch (RuntimeException e) {
            // Must still satisfy startForegroundService(), or Android ends the app: try without a type.
            try {
                startForeground(ID, build());
            } catch (RuntimeException ignored) {
            }
            stopSelf();
            return START_NOT_STICKY;
        }
        update();
        return START_NOT_STICKY;
    }

    private Notification build() {
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        String text;
        if (Engine.reconnecting) text = "Connection lost during a trip: reconnecting to the adapter...";
        else if (Engine.trip != null) {
            String since = new SimpleDateFormat("HH:mm", Locale.ROOT).format(new Date(Engine.tripStartedMs));
            text = "Recording a trip since " + since + ". Tap to open.";
        } else text = "Connected to " + (Engine.adapterName != null ? Engine.adapterName : "the adapter") + ".";
        return new Notification.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
                .setContentTitle("Ford Tool")
                .setContentText(text)
                .setContentIntent(pi)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .build();
    }

    void update() {
        if (!Engine.connected() && Engine.trip == null && !Engine.reconnecting) {
            stopSelf();
            return;
        }
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) nm.notify(ID, build());
        if (Engine.trip != null || Engine.reconnecting || Engine.longJob) {
            if (wake == null) {
                PowerManager pm = getSystemService(PowerManager.class);
                if (pm != null) wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "FordTool:trip");
            }
            if (wake != null && !wake.isHeld()) wake.acquire(12 * 60 * 60 * 1000L);
        } else releaseWake();
    }

    private void releaseWake() {
        if (wake != null && wake.isHeld()) wake.release();
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // The app was swiped away. Keep recording a trip; otherwise let go of the adapter.
        if (Engine.trip == null && !Engine.reconnecting) {
            Engine.cancelCurrent();
            Engine.worker.submit(() -> {
                if (Engine.elm != null) Engine.elm.close();
                Engine.elm = null;
                Engine.car = null;
                Engine.ui.post(() -> refresh(getApplicationContext()));
            });
        }
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        releaseWake();
        running = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
