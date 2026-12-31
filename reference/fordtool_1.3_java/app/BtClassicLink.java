package com.fordtool.escape.app;

import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothSocket;

import com.fordtool.escape.core.Link;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.reflect.Method;
import java.util.UUID;

/**
 * Classic Bluetooth serial (SPP) link, used by most ELM327 adapters including the KW906 on Android.
 * A reader thread collects incoming bytes, so a dropped connection is noticed at once.
 */
public class BtClassicLink implements Link {
    static final UUID SPP = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");

    private static volatile BluetoothSocket connectingSocket;
    private static volatile boolean cancelRequested;

    private final BluetoothSocket sock;
    private final OutputStream out;
    private final String name;
    private final ByteArrayOutputStream incoming = new ByteArrayOutputStream();
    private volatile boolean closed;

    private BtClassicLink(BluetoothSocket sock, String name) throws IOException {
        this.sock = sock;
        this.out = sock.getOutputStream();
        this.name = name;
        final InputStream in = sock.getInputStream();
        Thread reader = new Thread(() -> {
            byte[] b = new byte[512];
            try {
                int n;
                while ((n = in.read(b)) > 0)
                    synchronized (incoming) {
                        incoming.write(b, 0, n);
                    }
            } catch (IOException ignored) {
                // connection closed or lost
            }
            closed = true;
        }, "bt-reader");
        reader.setDaemon(true);
        reader.start();
    }

    /** Stops a connection attempt that is in progress (the Stop button). */
    static void cancelConnect() {
        cancelRequested = true;
        BluetoothSocket s = connectingSocket;
        if (s != null) try {
            s.close();
        } catch (IOException ignored) {
        }
    }

    public static BtClassicLink connect(BluetoothAdapter adapter, BluetoothDevice dev) throws IOException {
        cancelRequested = false;
        try {
            // Only a speed-up (a running device search slows connecting). On Android 12+ it needs the
            // scan permission, which is optional for connecting, so it must never stop the connection.
            adapter.cancelDiscovery();
        } catch (SecurityException ignored) {
        }
        String name;
        try {
            name = dev.getName();
        } catch (SecurityException e) {
            throw new IOException("Bluetooth permission is missing. Allow 'Nearby devices' for this app.");
        }
        IOException last = null;
        for (int attempt = 0; attempt < 3; attempt++) {
            if (cancelRequested) throw new IOException("stopped");
            BluetoothSocket s = null;
            try {
                if (attempt == 0) s = dev.createRfcommSocketToServiceRecord(SPP);
                else if (attempt == 1) s = dev.createInsecureRfcommSocketToServiceRecord(SPP);
                else {   // some cheap adapters only answer on channel 1
                    Method m = dev.getClass().getMethod("createRfcommSocket", int.class);
                    s = (BluetoothSocket) m.invoke(dev, 1);
                }
                connectingSocket = s;
                s.connect();
                connectingSocket = null;
                if (cancelRequested) {
                    s.close();
                    throw new IOException("stopped");
                }
                return new BtClassicLink(s, name);
            } catch (SecurityException e) {
                throw new IOException("Bluetooth permission is missing. Allow 'Nearby devices' for this app.");
            } catch (IOException e) {
                connectingSocket = null;
                if (cancelRequested) throw new IOException("stopped");
                last = e;
                if (s != null) try {
                    s.close();
                } catch (IOException ignored) {
                }
            } catch (ReflectiveOperationException e) {
                last = new IOException(e.toString());
            }
        }
        throw new IOException("Could not connect to " + name + ". Check the adapter is plugged in, the car "
                + "is ON, and no other app is connected to it. (" + (last != null ? last.getMessage() : "") + ")");
    }

    @Override
    public void send(byte[] data) throws IOException {
        if (closed) throw new IOException("Bluetooth connection lost");
        out.write(data);
        out.flush();
    }

    @Override
    public int poll(byte[] buf) throws IOException {
        synchronized (incoming) {
            if (incoming.size() == 0) {
                if (closed) throw new IOException("Bluetooth connection lost");
                return 0;
            }
            byte[] all = incoming.toByteArray();
            int n = Math.min(buf.length, all.length);
            System.arraycopy(all, 0, buf, 0, n);
            incoming.reset();
            if (n < all.length) incoming.write(all, n, all.length - n);
            return n;
        }
    }

    @Override
    public void close() {
        closed = true;
        try {
            sock.close();
        } catch (IOException ignored) {
        }
    }

    @Override
    public String describe() {
        return name + " (classic Bluetooth)";
    }
}
