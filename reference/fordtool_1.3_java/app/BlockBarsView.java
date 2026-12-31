package com.fordtool.escape.app;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.RectF;
import android.view.View;

import java.util.Locale;

/** Bar chart of the 14 hybrid battery block voltages; the lowest block is highlighted. */
public class BlockBarsView extends View {
    private int screenH;
    private Double[] volts = new Double[14];
    private Double[] res = new Double[14];
    private final Paint bar = new Paint(Paint.ANTI_ALIAS_FLAG), text = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final float dp;

    public BlockBarsView(Context ctx) {
        super(ctx);
        dp = ctx.getResources().getDisplayMetrics().density;
        screenH = ctx.getResources().getDisplayMetrics().heightPixels;
        text.setTextAlign(Paint.Align.CENTER);
    }

    public void set(Double[] volts, Double[] res) {
        this.volts = volts;
        this.res = res;
        invalidate();
    }

    @Override
    protected void onMeasure(int w, int h) {
        // at most 230 dp, and at most 40 % of the screen height so that landscape still has room for the text below
        int cap = (int) (screenH * 0.4f);
        setMeasuredDimension(MeasureSpec.getSize(w), Math.min((int) (230 * dp), cap));
    }

    @Override
    protected void onDraw(Canvas c) {
        float w = getWidth(), h = getHeight();
        double lo = 1e9, hi = -1e9;
        int low = -1;
        for (int i = 0; i < 14; i++) {
            if (volts[i] == null) continue;
            if (volts[i] < lo) {
                lo = volts[i];
                low = i;
            }
            hi = Math.max(hi, volts[i]);
        }
        text.setColor(Ui.TEXT);
        text.setTextSize(14 * dp);
        if (low < 0) {
            c.drawText("No block voltages yet", w / 2, h / 2, text);
            return;
        }
        double gap = hi - lo;
        text.setTextAlign(Paint.Align.LEFT);
        text.setColor(gap >= 0.3 ? Ui.ORANGE : Ui.GREEN);
        c.drawText(String.format(Locale.ROOT, "Block voltages   gap %.2f V   lowest: block %d", gap, low + 1),
                4 * dp, 16 * dp, text);
        text.setTextAlign(Paint.Align.CENTER);
        double min = lo - Math.max(0.15, gap * 0.6), max = hi + 0.05;
        float top = 28 * dp, bottom = h - 46 * dp, slot = w / 14f;
        for (int i = 0; i < 14; i++) {
            if (volts[i] == null) continue;
            float bh = (float) ((volts[i] - min) / (max - min)) * (bottom - top);
            bar.setColor(i == low && gap >= 0.1 ? Ui.ORANGE : Ui.GREEN);
            if (res[i] != null && res[i] > 0.1) bar.setColor(Ui.RED);
            RectF r = new RectF(i * slot + slot * 0.15f, bottom - bh, (i + 1) * slot - slot * 0.15f, bottom);
            c.drawRoundRect(r, 3 * dp, 3 * dp, bar);
            text.setColor(Ui.TEXT);
            text.setTextSize(11 * dp);
            c.drawText(String.valueOf(i + 1), i * slot + slot / 2, bottom + 14 * dp, text);
            text.setColor(Ui.DIM);
            text.setTextSize(9 * dp);
            c.drawText(String.format(Locale.ROOT, "%.2f", volts[i]), i * slot + slot / 2, bottom + 27 * dp, text);
            if (res[i] != null)
                c.drawText(String.format(Locale.ROOT, "%.0fm", res[i] * 1000), i * slot + slot / 2, bottom + 39 * dp, text);
        }
    }
}
