package com.fordtool.escape.core;

import java.io.IOException;

/** A byte connection to the OBD adapter (classic Bluetooth, Bluetooth LE, or a simulator). */
public interface Link {
    /** Sends bytes to the adapter. */
    void send(byte[] data) throws IOException;

    /** Copies any bytes received so far into buf without waiting; returns how many (0 if none). */
    int poll(byte[] buf) throws IOException;

    void close();

    String describe();
}
