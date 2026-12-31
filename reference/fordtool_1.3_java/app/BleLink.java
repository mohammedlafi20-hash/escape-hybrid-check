package com.fordtool.escape.app;

import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothProfile;
import android.content.Context;
import android.os.Build;

import com.fordtool.escape.core.Link;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.Arrays;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * Bluetooth Low Energy link. ELM327 BLE adapters use a serial-like service; known ones are tried
 * first (FFF0, FFE0, 18F0, OBDLink), then any service with a notify and a write characteristic.
 */
@SuppressWarnings("deprecation")
public class BleLink extends BluetoothGattCallback implements Link {
    static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");
    static final String[] PREFERRED = {"0000fff0", "0000ffe0", "000018f0", "e7810a71"};
    static final String[] SKIP = {"00001800", "00001801", "0000180a", "0000180f"};

    private BluetoothGatt gatt;
    private BluetoothGattCharacteristic rx, tx;
    private final ByteArrayOutputStream incoming = new ByteArrayOutputStream();
    private final CountDownLatch ready = new CountDownLatch(1);
    private volatile CountDownLatch writeDone;
    private volatile String failure;
    private volatile int mtu = 23;
    private volatile boolean connected;
    private String name;
    private static volatile BleLink connecting;

    /** Stops a connection attempt that is in progress (the Stop button). */
    static void cancelConnect() {
        BleLink l = connecting;
        if (l != null) {
            l.failure = "stopped";
            l.ready.countDown();
        }
    }

    public static BleLink connect(Context ctx, BluetoothDevice dev) throws IOException {
        try {
            return connectOnce(ctx, dev);
        } catch (IOException e) {
            // status 133 is a common, passing Android Bluetooth LE failure: try once more
            if (e.getMessage() == null || !e.getMessage().contains("status 133")) throw e;
            try {
                Thread.sleep(800);
            } catch (InterruptedException ie) {
                throw new IOException("interrupted");
            }
            return connectOnce(ctx, dev);
        }
    }

    private static BleLink connectOnce(Context ctx, BluetoothDevice dev) throws IOException {
        BleLink l = new BleLink();
        connecting = l;
        try {
            l.name = dev.getName();
            // the application context, so the connection never holds on to a closed screen
            l.gatt = dev.connectGatt(ctx.getApplicationContext(), false, l, BluetoothDevice.TRANSPORT_LE);
        } catch (SecurityException e) {
            connecting = null;
            throw new IOException("Bluetooth permission is missing. Allow 'Nearby devices' for this app.");
        } finally {
            if (l.gatt == null) connecting = null;
        }
        try {
            if (!l.ready.await(20, TimeUnit.SECONDS)) {
                l.close();
                throw new IOException("The adapter did not answer over Bluetooth LE.");
            }
        } catch (InterruptedException e) {
            l.close();
            throw new IOException("interrupted");
        } finally {
            connecting = null;
        }
        if (l.failure != null) {
            l.close();
            throw new IOException(l.failure);
        }
        return l;
    }

    @Override
    public void onConnectionStateChange(BluetoothGatt g, int status, int newState) {
        try {
            if (status != BluetoothGatt.GATT_SUCCESS && ready.getCount() > 0) {
                connected = false;
                failure = "Bluetooth LE connection failed (status " + status + ").";
                ready.countDown();
                return;
            }
            if (newState == BluetoothProfile.STATE_CONNECTED) {
                connected = true;
                if (!g.requestMtu(185)) g.discoverServices();
            } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                connected = false;
                if (ready.getCount() > 0) {
                    failure = "Bluetooth LE connection failed (status " + status + ").";
                    ready.countDown();
                }
            }
        } catch (SecurityException e) {
            failure = "Bluetooth permission is missing.";
            ready.countDown();
        }
    }

    @Override
    public void onMtuChanged(BluetoothGatt g, int newMtu, int status) {
        if (status == BluetoothGatt.GATT_SUCCESS) mtu = newMtu;
        try {
            g.discoverServices();
        } catch (SecurityException e) {
            failure = "Bluetooth permission is missing.";
            ready.countDown();
        }
    }

    private static boolean has(BluetoothGattCharacteristic c, int props) {
        return (c.getProperties() & props) != 0;
    }

    private boolean pick(BluetoothGattService s) {
        BluetoothGattCharacteristic n = null, w = null;
        for (BluetoothGattCharacteristic c : s.getCharacteristics()) {
            if (n == null && has(c, BluetoothGattCharacteristic.PROPERTY_NOTIFY | BluetoothGattCharacteristic.PROPERTY_INDICATE)) n = c;
            if (w == null && has(c, BluetoothGattCharacteristic.PROPERTY_WRITE | BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE)) w = c;
        }
        if (n == null || w == null) return false;
        rx = n;
        tx = w;
        return true;
    }

    @Override
    public void onServicesDiscovered(BluetoothGatt g, int status) {
        if (status != BluetoothGatt.GATT_SUCCESS) {
            failure = "Could not read the adapter's Bluetooth LE services (status " + status + ").";
            ready.countDown();
            return;
        }
        boolean found = false;
        for (String pref : PREFERRED)
            for (BluetoothGattService s : g.getServices())
                if (!found && s.getUuid().toString().startsWith(pref)) found = pick(s);
        if (!found)
            for (BluetoothGattService s : g.getServices()) {
                String u = s.getUuid().toString();
                boolean skip = false;
                for (String k : SKIP) if (u.startsWith(k)) skip = true;
                if (!skip && !found) found = pick(s);
            }
        if (!found) {
            failure = "This Bluetooth LE device has no serial (OBD) service. Pick the classic Bluetooth entry instead.";
            ready.countDown();
            return;
        }
        try {
            g.setCharacteristicNotification(rx, true);
            BluetoothGattDescriptor d = rx.getDescriptor(CCCD);
            if (d == null) {
                ready.countDown();
                return;
            }
            byte[] v = has(rx, BluetoothGattCharacteristic.PROPERTY_NOTIFY)
                    ? BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE : BluetoothGattDescriptor.ENABLE_INDICATION_VALUE;
            if (Build.VERSION.SDK_INT >= 33) g.writeDescriptor(d, v);
            else {
                d.setValue(v);
                g.writeDescriptor(d);
            }
        } catch (SecurityException e) {
            failure = "Bluetooth permission is missing.";
            ready.countDown();
        }
    }

    @Override
    public void onDescriptorWrite(BluetoothGatt g, BluetoothGattDescriptor d, int status) {
        if (status != BluetoothGatt.GATT_SUCCESS)
            failure = "The adapter refused to send data over Bluetooth LE (status " + status + ").";
        ready.countDown();
    }

    private void received(byte[] v) {
        if (v == null) return;
        synchronized (incoming) {
            incoming.write(v, 0, v.length);
        }
    }

    @Override
    public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c) {
        received(c.getValue());   // Android 12 and older
    }

    @Override
    public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c, byte[] value) {
        received(value);          // Android 13 and newer
    }

    @Override
    public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
        CountDownLatch l = writeDone;
        if (l != null) l.countDown();
    }

    @Override
    public synchronized void send(byte[] data) throws IOException {
        if (!connected) throw new IOException("Bluetooth LE connection lost");
        int chunk = Math.max(20, mtu - 3);
        int type = has(tx, BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE)
                ? BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE : BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT;
        for (int i = 0; i < data.length; i += chunk) {
            byte[] part = Arrays.copyOfRange(data, i, Math.min(data.length, i + chunk));
            writeDone = new CountDownLatch(1);
            try {
                boolean ok;
                if (Build.VERSION.SDK_INT >= 33) ok = gatt.writeCharacteristic(tx, part, type) == 0;
                else {
                    tx.setWriteType(type);
                    tx.setValue(part);
                    ok = gatt.writeCharacteristic(tx);
                }
                if (!ok) throw new IOException("Bluetooth LE write failed");
                if (!writeDone.await(3, TimeUnit.SECONDS)) throw new IOException("Bluetooth LE write timed out");
            } catch (SecurityException e) {
                throw new IOException("Bluetooth permission is missing.");
            } catch (InterruptedException e) {
                throw new IOException("interrupted");
            }
        }
    }

    @Override
    public int poll(byte[] buf) throws IOException {
        synchronized (incoming) {
            if (incoming.size() == 0) {
                if (!connected) throw new IOException("Bluetooth LE connection lost");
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
        try {
            if (gatt != null) {
                gatt.disconnect();
                gatt.close();
            }
        } catch (SecurityException ignored) {
        }
    }

    @Override
    public String describe() {
        return name + " (Bluetooth LE)";
    }
}
