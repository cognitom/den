package io.github.cognitom.den;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * Claude のサインインで、承認の後に戻ってくる先（このスマホの localhost の、承認の画面のアドレスの redirect_uri のポート）で待つ（#1410）。
 * 届いた `/callback?code=…&state=…` は、den のアプリへのリンク（den-signin://callback?…）へ回し、アプリが den の受け口へ渡す。
 * 受けるか、時間切れ（`WAIT_MS`）で止まる。
 */
public class SigninCallbackService extends Service {
    static final String EXTRA_PORT = "port";
    private static final String CHANNEL = "signin";
    private static final int ID = 4201;
    /** 待つ上限。den の claude auth login の時間切れ（src/claude/signin.ts の SIGNIN_TIMEOUT_MS）と同じ。 */
    private static final long WAIT_MS = 15 * 60 * 1000;

    private final List<ServerSocket> sockets = new ArrayList<>();
    private Thread timer;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        int port = intent == null ? -1 : intent.getIntExtra(EXTRA_PORT, -1);
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Claude のサインイン", NotificationManager.IMPORTANCE_LOW));
        Notification note = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle("Claude のサインイン")
                .setContentText("承認を待っています")
                .build();
        if (Build.VERSION.SDK_INT >= 34) startForeground(ID, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(ID, note);
        closeAll();
        if (port <= 0 || port > 65535) {
            stopSelf();
            return START_NOT_STICKY;
        }
        for (String host : new String[] {"127.0.0.1", "::1"}) {
            try {
                ServerSocket s = new ServerSocket();
                s.setReuseAddress(true);
                s.bind(new InetSocketAddress(InetAddress.getByName(host), port));
                sockets.add(s);
                new Thread(() -> serve(s), "signin-" + host).start();
            } catch (Exception ignored) {
                // IPv6 のないスマホでは ::1 で待てない。127.0.0.1 で待てれば足りる
            }
        }
        if (sockets.isEmpty()) {
            nm.notify(ID + 1, new Notification.Builder(this, CHANNEL)
                    .setSmallIcon(R.drawable.ic_notification)
                    .setContentTitle("Claude のサインイン")
                    .setContentText("ポート " + port + " で待ち受けられませんでした。den の画面から開き直してください")
                    .build());
            stopSelf();
            return START_NOT_STICKY;
        }
        if (timer != null) timer.interrupt();
        timer = new Thread(() -> {
            try {
                Thread.sleep(WAIT_MS);
            } catch (InterruptedException ignored) {
                return;
            }
            stopSelf();
        }, "signin-timer");
        timer.start();
        return START_NOT_STICKY;
    }

    /** 接続ごとに別のスレッドで答える（何も送らない先読みの接続で、ほかの接続を待たせない）。 */
    private void serve(ServerSocket server) {
        while (!server.isClosed()) {
            try {
                Socket client = server.accept();
                new Thread(() -> answer(client), "signin-answer").start();
            } catch (Exception e) {
                if (server.isClosed()) return;
            }
        }
    }

    private void answer(Socket socket) {
        try (Socket client = socket) {
            client.setSoTimeout(10_000);
            BufferedReader in = new BufferedReader(new InputStreamReader(client.getInputStream(), StandardCharsets.UTF_8));
            String line = in.readLine();
            String[] parts = line == null ? new String[0] : line.split(" ");
            String path = parts.length > 1 ? parts[1] : "";
            // 答える前にヘッダーを読み切る（読み残して閉じると、答えが届く前に接続が切れることがある）
            for (String header = in.readLine(); header != null && !header.isEmpty(); header = in.readLine()) {
                // 読み捨てる
            }
            OutputStream out = client.getOutputStream();
            if (!path.startsWith("/callback?")) {
                out.write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".getBytes(StandardCharsets.UTF_8));
                out.flush();
                return;
            }
            // 承認の画面から戻った先を、den のアプリへのリンクへ回す（Chrome は、承認のタップから続く移動なら、アプリを開く）
            String query = path.substring("/callback?".length());
            String to = "intent://callback?" + query + "#Intent;scheme=" + MainActivity.SIGNIN_SCHEME + ";package=" + getPackageName() + ";end";
            out.write(("HTTP/1.1 302 Found\r\nLocation: " + to + "\r\nCache-Control: no-store\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.UTF_8));
            out.flush();
            stopSelf();
        } catch (Exception ignored) {
            // 途中で切れた接続や、時間切れの先読みの接続は捨てる
        }
    }

    private void closeAll() {
        for (ServerSocket s : sockets) {
            try {
                s.close();
            } catch (Exception ignored) {
            }
        }
        sockets.clear();
    }

    @Override
    public void onDestroy() {
        if (timer != null) timer.interrupt();
        closeAll();
        super.onDestroy();
    }
}
