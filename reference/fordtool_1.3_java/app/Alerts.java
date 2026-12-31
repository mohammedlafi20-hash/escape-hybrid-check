package com.fordtool.escape.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioManager;
import android.media.ToneGenerator;
import android.os.VibrationEffect;
import android.os.Vibrator;

/**
 * Trip alerts that reach the driver even with the screen off or another app open:
 * a beep, a vibration and a notification. Used for new fault codes, a lost connection,
 * and the car stopping to answer.
 */
final class Alerts {
    private Alerts() {
    }

    private static final String CHANNEL = "alerts";
    private static int nextId = 100;

    /** UI thread. urgent: longer vibration and two beeps. */
    static void alert(Context ctx, String title, String text, boolean urgent) {
        Context app = ctx.getApplicationContext();
        beep(urgent);
        buzz(app, urgent ? 900 : 400);
        NotificationManager nm = app.getSystemService(NotificationManager.class);
        if (nm == null) return;
        try {
            if (nm.getNotificationChannel(CHANNEL) == null) {
                NotificationChannel ch = new NotificationChannel(CHANNEL, "Trip alerts", NotificationManager.IMPORTANCE_HIGH);
                ch.setDescription("New fault codes, a lost adapter connection, or the car switched off during a trip");
                nm.createNotificationChannel(ch);
            }
            Intent open = new Intent(app, MainActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            PendingIntent pi = PendingIntent.getActivity(app, 1, open,
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            Notification n = new Notification.Builder(app, CHANNEL)
                    .setSmallIcon(android.R.drawable.stat_sys_warning)
                    .setContentTitle(title)
                    .setContentText(text)
                    .setStyle(new Notification.BigTextStyle().bigText(text))
                    .setContentIntent(pi)
                    .setAutoCancel(true)
                    .build();
            nm.notify(nextId++, n);
        } catch (RuntimeException ignored) {
            // notifications switched off or not allowed: the beep, vibration and screen text remain
        }
    }

    static void beep(boolean twice) {
        try {
            ToneGenerator tg = new ToneGenerator(AudioManager.STREAM_NOTIFICATION, 90);
            tg.startTone(twice ? ToneGenerator.TONE_PROP_BEEP2 : ToneGenerator.TONE_PROP_BEEP, 400);
            Engine.ui.postDelayed(tg::release, 800);
        } catch (RuntimeException ignored) {
        }
    }

    @SuppressWarnings("deprecation")
    static void buzz(Context app, long ms) {
        Vibrator v = (Vibrator) app.getSystemService(Context.VIBRATOR_SERVICE);
        if (v == null) return;
        try {
            v.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE));
        } catch (RuntimeException ignored) {
        }
    }
}
