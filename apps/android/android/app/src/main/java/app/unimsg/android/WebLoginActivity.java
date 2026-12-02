package app.unimsg.android;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashMap;
import java.util.Map;
import java.util.function.Consumer;

/**
 * Sign in on a network's own web page (LoginPrompt kind "web", Instagram): shows the page and, once the needed cookies exist, hands the
 * named ones to the caller and closes. Only https pages of the given hosts load. The cookies are removed from this app's WebView afterwards.
 */
public class WebLoginActivity extends Activity {
    private static Consumer<JSONObject> result;
    private static JSONObject request;
    private final Handler main = new Handler(Looper.getMainLooper());
    private WebView web;
    private boolean done;

    /** False when a sign-in is already open. `cb` gets {cookies,ua} or {canceled:true}. */
    public static boolean open(Activity from, JSONObject req, Consumer<JSONObject> cb) {
        if (result != null) return false;
        request = req; result = cb;
        from.startActivity(new Intent(from, WebLoginActivity.class));
        return true;
    }

    private static boolean allowed(Uri u, JSONArray hosts) {
        if (u == null || !"https".equals(u.getScheme()) || u.getHost() == null || hosts == null) return false;
        for (int i = 0; i < hosts.length(); i++) { String h = hosts.optString(i); if (!h.isEmpty() && (u.getHost().equals(h) || u.getHost().endsWith("." + h))) return true; }
        return false;
    }

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        final JSONObject req = request;
        if (req == null || result == null) { finish(); return; } // the process was restarted meanwhile
        final JSONArray hosts = req.optJSONArray("hosts");
        final String url = req.optString("url"), cookieUrl = req.optString("cookieUrl");
        if (!allowed(Uri.parse(url), hosts) || !allowed(Uri.parse(cookieUrl), hosts)) { answer(null); return; }
        setTitle(req.optString("title", "Sign in"));
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true); s.setDomStorageEnabled(true); s.setAllowFileAccess(false); s.setAllowContentAccess(false);
        s.setUserAgentString(s.getUserAgentString().replace("; wv)", ")").replace("Version/4.0 ", "")); // a normal browser name; the backend's requests carry the same one
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) { return r.isForMainFrame() && !allowed(r.getUrl(), hosts); }
        });
        setContentView(web);
        CookieManager.getInstance().removeAllCookies(x -> { if (!done && web != null) web.loadUrl(url); });
        main.postDelayed(new Runnable() {
            @Override public void run() {
                if (done || isFinishing()) return;
                JSONObject got = cookies(cookieUrl, req);
                if (got != null) { try { answer(new JSONObject().put("cookies", got).put("ua", web.getSettings().getUserAgentString())); } catch (Exception e) { answer(null); } }
                else main.postDelayed(this, 1000);
            }
        }, 1000);
    }

    /** The named cookies, once all needed ones exist. */
    private static JSONObject cookies(String url, JSONObject req) {
        String all = CookieManager.getInstance().getCookie(url);
        if (all == null) return null;
        Map<String, String> m = new HashMap<>();
        for (String p : all.split(";\\s*")) { int i = p.indexOf('='); if (i > 0) m.put(p.substring(0, i).trim(), p.substring(i + 1).trim()); }
        JSONArray need = req.optJSONArray("needed"), want = req.optJSONArray("cookies");
        if (need == null || want == null || need.length() == 0) return null;
        for (int i = 0; i < need.length(); i++) { String v = m.get(need.optString(i)); if (v == null || v.isEmpty()) return null; }
        try { JSONObject o = new JSONObject(); for (int i = 0; i < want.length(); i++) { String v = m.get(want.optString(i)); if (v != null && !v.isEmpty()) o.put(want.optString(i), v); } return o; }
        catch (Exception e) { return null; }
    }

    private void answer(JSONObject o) {
        if (done) return;
        done = true;
        Consumer<JSONObject> cb = result; result = null; request = null;
        CookieManager.getInstance().removeAllCookies(null); CookieManager.getInstance().flush();
        try { if (cb != null) cb.accept(o != null ? o : new JSONObject().put("canceled", true)); } catch (Exception ignored) { }
        finish();
    }

    @Override public void onBackPressed() { if (web != null && web.canGoBack()) web.goBack(); else answer(null); }
    @Override protected void onDestroy() {
        super.onDestroy();
        main.removeCallbacksAndMessages(null);
        if (isFinishing()) answer(null);
        if (web != null) { web.destroy(); web = null; }
    }
}
