package com.fordtool.escape.core;

import java.util.Locale;

/** Where command output goes (the screen, a saved file, or both). */
public interface Out {
    int NORMAL = 0, HEADING = 1, URGENT = 2, GOOD = 3, DIM = 4, WARN = 5;

    void line(int style, String text);

    default void line(String text) {
        line(NORMAL, text);
    }

    default void f(String fmt, Object... args) {
        line(NORMAL, String.format(Locale.ROOT, fmt, args));
    }

    /** Copies every line to two outputs. */
    static Out both(Out a, Out b) {
        return (style, text) -> {
            a.line(style, text);
            b.line(style, text);
        };
    }
}
