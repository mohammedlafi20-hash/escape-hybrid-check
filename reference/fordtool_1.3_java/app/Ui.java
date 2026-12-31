package com.fordtool.escape.app;

import android.content.Context;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.text.SpannableStringBuilder;
import android.text.Spanned;
import android.text.style.ForegroundColorSpan;
import android.text.style.StyleSpan;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import com.fordtool.escape.core.Out;

/** Colours and small helpers for building the screens in code. */
final class Ui {
    private Ui() {
    }

    static final int BG = Color.rgb(16, 18, 20), CARD = Color.rgb(32, 36, 40), TEXT = Color.rgb(232, 234, 236),
            DIM = Color.rgb(150, 156, 162), GREEN = Color.rgb(72, 190, 120), RED = Color.rgb(235, 87, 87),
            ORANGE = Color.rgb(242, 153, 74), BLUE = Color.rgb(86, 156, 230), YELLOW = Color.rgb(242, 201, 76);

    /** 2.0 palette: dark card surfaces and tinted verdict fills. */
    static final int SURFACE = Color.rgb(24, 27, 30), STROKE = Color.rgb(52, 58, 64),
            GREEN_BG = Color.rgb(20, 44, 32), AMBER_BG = Color.rgb(50, 40, 18), RED_BG = Color.rgb(56, 24, 26);

    static int dp(Context c, float v) {
        return Math.round(v * c.getResources().getDisplayMetrics().density);
    }

    static GradientDrawable round(int color, Context c) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(color);
        g.setCornerRadius(dp(c, 10));
        return g;
    }

    /** Fills a view with a rounded box with a thin outline. */
    static void box(Context c, View v, int fill, int stroke, int radiusDp) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(fill);
        g.setCornerRadius(dp(c, radiusDp));
        g.setStroke(dp(c, 1), stroke);
        v.setBackground(g);
    }

    /** A padded rounded container (children go inside). */
    static LinearLayout card(Context c, int fill, int stroke) {
        LinearLayout l = column(c);
        box(c, l, fill, stroke, 14);
        int p = dp(c, 14);
        l.setPadding(p, p, p, p);
        return l;
    }

    static TextView bold(Context c, String s, float size, int color) {
        TextView t = text(c, s, size, color);
        t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }

    /** A tappable tile: a title and one dim line. */
    static LinearLayout tile(Context c, String title, String sub, View.OnClickListener l) {
        LinearLayout t = card(c, SURFACE, STROKE);
        t.addView(bold(c, title, 15, TEXT));
        t.addView(text(c, sub, 12, DIM));
        t.setOnClickListener(l);
        return t;
    }

    /** A full-width list row: title, one dim line, optional accent colour for the title. */
    static LinearLayout listRow(Context c, String title, String sub, int titleColor, View.OnClickListener l) {
        LinearLayout t = card(c, SURFACE, STROKE);
        t.addView(bold(c, title, 16, titleColor));
        if (sub != null && !sub.isEmpty()) t.addView(text(c, sub, 12, DIM));
        t.setOnClickListener(l);
        return t;
    }

    /** A row of step bars: steps before 'active' are done (green), 'active' is blue, the rest dim. active is 1-based. */
    static LinearLayout steps(Context c, String[] labels, int active) {
        LinearLayout r = row(c);
        for (int i = 0; i < labels.length; i++) {
            LinearLayout one = column(c);
            View bar = new View(c);
            bar.setBackgroundColor(i + 1 < active ? GREEN : i + 1 == active ? BLUE : STROKE);
            one.addView(bar, new LinearLayout.LayoutParams(MATCH, dp(c, 4), 0));
            one.addView(text(c, (i + 1) + " " + labels[i], 11, i + 1 < active ? GREEN : i + 1 == active ? BLUE : DIM));
            r.addView(one, lp(c, 0, WRAP, 1, 3));
        }
        return r;
    }

    /** Readable text on a fill: dark on the bright fills (green, orange, blue, red, yellow), light on the dark ones. */
    static int onColor(int fill) {
        double r = Color.red(fill) / 255.0, g = Color.green(fill) / 255.0, b = Color.blue(fill) / 255.0;
        double lum = 0.2126 * r * r + 0.7152 * g * g + 0.0722 * b * b;   // close enough to relative luminance for a threshold
        return lum > 0.12 ? BG : TEXT;
    }

    static Button button(Context c, String text, int color, View.OnClickListener l) {
        Button b = new Button(c);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextColor(onColor(color));
        b.setTextSize(16);
        b.setBackground(round(color, c));
        b.setMinHeight(dp(c, 56));
        b.setPadding(dp(c, 12), dp(c, 8), dp(c, 12), dp(c, 8));
        b.setOnClickListener(l);
        return b;
    }

    static TextView text(Context c, String s, float size, int color) {
        TextView t = new TextView(c);
        t.setText(s);
        t.setTextSize(size);
        t.setTextColor(color);
        return t;
    }

    static LinearLayout.LayoutParams lp(Context c, int width, int height, float weight, int margin) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(width, height, weight);
        int m = dp(c, margin);
        p.setMargins(m, m, m, m);
        return p;
    }

    static LinearLayout row(Context c) {
        LinearLayout l = new LinearLayout(c);
        l.setOrientation(LinearLayout.HORIZONTAL);
        l.setGravity(Gravity.CENTER_VERTICAL);
        return l;
    }

    static LinearLayout column(Context c) {
        LinearLayout l = new LinearLayout(c);
        l.setOrientation(LinearLayout.VERTICAL);
        return l;
    }

    static final int MATCH = ViewGroup.LayoutParams.MATCH_PARENT, WRAP = ViewGroup.LayoutParams.WRAP_CONTENT;

    static int colorFor(int style) {
        switch (style) {
            case Out.HEADING: return BLUE;
            case Out.URGENT: return RED;
            case Out.GOOD: return GREEN;
            case Out.DIM: return DIM;
            case Out.WARN: return ORANGE;
            default: return TEXT;
        }
    }

    static void append(SpannableStringBuilder sb, int style, String line) {
        int start = sb.length();
        sb.append(line).append('\n');
        sb.setSpan(new ForegroundColorSpan(colorFor(style)), start, sb.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        if (style == Out.HEADING || style == Out.URGENT)
            sb.setSpan(new StyleSpan(Typeface.BOLD), start, sb.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
    }
}
