package io.github.cognitom.den;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.browser.customtabs.CustomTabColorSchemeParams;
import androidx.browser.customtabs.CustomTabsIntent;
import androidx.browser.trusted.TrustedWebActivityIntentBuilder;

import com.google.androidbrowserhelper.trusted.TwaLauncher;

/** 覚えたサーバの den か、リンクの URL を TWA で開く。サーバがまだないか、ショートカットから来たら、サーバ名を入れる画面を出す。 */
public class MainActivity extends Activity {
    static final String ACTION_SETUP = "io.github.cognitom.den.SETUP";
    /** Claude のサインイン（#1410）で、den のページとこのアプリの間を行き来するリンクの scheme（den-signin://open?url=…・den-signin://callback?code=…&state=…）。 */
    static final String SIGNIN_SCHEME = "den-signin";
    private static final String PREFS = "den";
    private static final String KEY_ORIGIN = "origin";
    /** リンクを、den のタスクで開き直した印。 */
    private static final String EXTRA_REOPENED = "io.github.cognitom.den.REOPENED";
    /** ログインや「つながりません」などの単独のページの地と、PWA のテーマの色（src/web/site-page.ts の GROUND）。 */
    private static final int BG_LIGHT = Color.parseColor("#efefef");
    private static final int BG_DARK = Color.parseColor("#0b0b0b");

    /** den の HTTP サーバーのポート（tailscale serve の 7443）。 */
    private static final int DEN_PORT = 7443;

    private TwaLauncher launcher;
    private boolean launched;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        String origin = prefs().getString(KEY_ORIGIN, null);
        Uri signin = signinOf(getIntent());
        Uri link = linkOf(getIntent());
        if (signin != null) {
            signin(signin, origin);
        } else if (link != null) {
            if (getIntent().getBooleanExtra(EXTRA_REOPENED, false)) launch(link);
            else reopen(link);
        } else if (ACTION_SETUP.equals(getIntent().getAction())) {
            showSetup(origin);
        } else if (!isTaskRoot()) {
            // den を開いたままアイコンを押したら、開いているページに戻る
            finish();
        } else if (origin == null) {
            showSetup(null);
        } else {
            launch(Uri.parse(origin + "/"));
        }
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (launcher != null) launcher.destroy();
    }

    private SharedPreferences prefs() {
        return getSharedPreferences(PREFS, MODE_PRIVATE);
    }

    /** リンクから開かれたときの URL。ほかの開き方なら null。 */
    private static Uri linkOf(Intent intent) {
        Uri uri = intent.getData();
        return Intent.ACTION_VIEW.equals(intent.getAction()) && uri != null && "https".equals(uri.getScheme()) ? uri : null;
    }

    /** den-signin のリンクから開かれたときの URL。ほかの開き方なら null。 */
    private static Uri signinOf(Intent intent) {
        Uri uri = intent.getData();
        return Intent.ACTION_VIEW.equals(intent.getAction()) && uri != null && SIGNIN_SCHEME.equals(uri.getScheme()) ? uri : null;
    }

    /**
     * Claude のサインイン（#1410）。
     * - open?url=<承認の画面のアドレス>: そのアドレスの redirect_uri（このスマホの localhost）のポートで待ち始め、承認の画面を Chrome のカスタムタブで開く。
     * - callback?code=…&state=…: 承認の画面から戻ってきた。den の受け口（/signin/callback）を den のタスクで開き、den が claude に渡す。
     */
    private void signin(Uri uri, String origin) {
        if ("open".equals(uri.getHost())) {
            String url = uri.getQueryParameter("url");
            int port = localPortOf(url);
            if (port > 0) {
                startForegroundService(new Intent(this, SigninCallbackService.class).putExtra(SigninCallbackService.EXTRA_PORT, port));
                new CustomTabsIntent.Builder().build().launchUrl(this, Uri.parse(url));
            } else {
                Toast.makeText(this, "Claude の承認の画面を開けませんでした", Toast.LENGTH_LONG).show();
            }
        } else if ("callback".equals(uri.getHost()) && origin != null && uri.getEncodedQuery() != null) {
            // 承認の画面で断ると code がない。den の通知の画面に戻り、サインインの画面からやり直してもらう
            reopen(Uri.parse(uri.getQueryParameter("code") == null ? origin + "/?inbox" : origin + "/signin/callback?" + uri.getEncodedQuery()));
            return;
        }
        finish();
    }

    /** 承認の画面を出すホスト。ほかのサイトからのリンクでは待ち受けない。 */
    private static final String[] SIGNIN_HOSTS = {"claude.ai", "claude.com"};

    /** 承認の画面のアドレス（Claude の https）の redirect_uri が http://localhost:<ポート>/callback なら、そのポート。ほかは -1。 */
    static int localPortOf(String url) {
        if (url == null) return -1;
        Uri uri = Uri.parse(url);
        if (!"https".equals(uri.getScheme()) || !java.util.Arrays.asList(SIGNIN_HOSTS).contains(uri.getHost())) return -1;
        String redirect = uri.getQueryParameter("redirect_uri");
        if (redirect == null) return -1;
        Uri back = Uri.parse(redirect);
        if (!"http".equals(back.getScheme()) || !"localhost".equals(back.getHost()) || !"/callback".equals(back.getPath())) return -1;
        return back.getPort();
    }

    /** リンクを den のタスクで開き直す。開いていた den は閉じ、コンソールを 1 枚に保つ。 */
    private void reopen(Uri link) {
        startActivity(new Intent(Intent.ACTION_VIEW, link, this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK)
                .putExtra(EXTRA_REOPENED, true));
        finish();
    }

    private void launch(Uri url) {
        CustomTabColorSchemeParams light = colors(BG_LIGHT);
        CustomTabColorSchemeParams dark = colors(BG_DARK);
        TrustedWebActivityIntentBuilder builder = new TrustedWebActivityIntentBuilder(url)
                .setColorScheme(CustomTabsIntent.COLOR_SCHEME_SYSTEM)
                .setColorSchemeParams(CustomTabsIntent.COLOR_SCHEME_LIGHT, light)
                .setColorSchemeParams(CustomTabsIntent.COLOR_SCHEME_DARK, dark);
        launcher = new TwaLauncher(this);
        launcher.launch(builder, null, null, () -> launched = true);
    }

    /** TWA から戻ってきたら閉じる。開いた直後に閉じると、Chrome とのセッションが切れる。 */
    @Override
    protected void onRestart() {
        super.onRestart();
        if (launched) finish();
    }

    private static CustomTabColorSchemeParams colors(int color) {
        return new CustomTabColorSchemeParams.Builder()
                .setToolbarColor(color)
                .setNavigationBarColor(color)
                .setNavigationBarDividerColor(color)
                .build();
    }

    /** 入れた文字から origin（https://host[:port]。ポートを書かなければ 7443）を作る。読めなければ null。 */
    static String originOf(String input) {
        String text = input.trim();
        if (text.isEmpty()) return null;
        if (!text.contains("://")) text = "https://" + text;
        Uri uri = Uri.parse(text);
        if (!"https".equals(uri.getScheme()) || uri.getHost() == null || uri.getHost().isEmpty()) return null;
        int port = uri.getPort() == -1 ? DEN_PORT : uri.getPort();
        return port == 443 ? "https://" + uri.getHost() : "https://" + uri.getHost() + ":" + port;
    }

    private void showSetup(String current) {
        int pad = (int) (24 * getResources().getDisplayMetrics().density);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_VERTICAL);
        root.setPadding(pad, pad, pad, pad);
        root.setFitsSystemWindows(true);

        TextView label = new TextView(this);
        label.setText("den のサーバ");
        root.addView(label);

        EditText input = new EditText(this);
        input.setHint("machine.tailnet.ts.net");
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setImeOptions(EditorInfo.IME_ACTION_GO);
        if (current != null) input.setText(current.replaceFirst("^https://", "").replaceFirst(":" + DEN_PORT + "$", ""));
        root.addView(input);

        Button open = new Button(this);
        open.setText("開く");
        root.addView(open);

        Runnable submit = () -> {
            String origin = originOf(input.getText().toString());
            if (origin == null) {
                input.setError("ホスト名を入れてください");
                return;
            }
            prefs().edit().putString(KEY_ORIGIN, origin).apply();
            launch(Uri.parse(origin + "/"));
        };
        open.setOnClickListener(v -> submit.run());
        input.setOnEditorActionListener((v, actionId, event) -> {
            submit.run();
            return true;
        });
        setContentView(root);
    }
}
