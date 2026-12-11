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
import android.webkit.WebStorage;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashMap;
import java.util.Map;
import java.util.function.Consumer;

/**
 * Sign in on a network's own web page (LoginPrompt kind "web": Instagram, Mattermost, Discord): shows the page and, once the needed cookies (or
 * localStorage values, `storage`) exist, hands the named ones to the caller and closes. Only https pages of the given hosts load (any https page with
 * `anyHost`, for single sign-on). Cookies and web storage are removed from this app's WebView afterwards.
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

    private static boolean allowed(Uri u, JSONArray hosts) { return allowed(u, hosts, false); }
    private static boolean allowed(Uri u, JSONArray hosts, boolean anyHost) {
        if (u == null || !"https".equals(u.getScheme()) || u.getHost() == null || hosts == null) return false;
        if (anyHost) return true;
        for (int i = 0; i < hosts.length(); i++) { String h = hosts.optString(i); if (!h.isEmpty() && (u.getHost().equals(h) || u.getHost().endsWith("." + h))) return true; }
        return false;
    }

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        final JSONObject req = request;
        if (req == null || result == null) { finish(); return; } // the process was restarted meanwhile
        final JSONArray hosts = req.optJSONArray("hosts");
        final String url = req.optString("url"), cookieUrl = req.optString("cookieUrl");
        final boolean anyHost = req.optBoolean("anyHost", false);
        final JSONArray keys = req.optJSONArray("storage");
        if (!allowed(Uri.parse(url), hosts) || !allowed(Uri.parse(cookieUrl), hosts)) { answer(null); return; }
        setTitle(req.optString("title", "Sign in"));
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true); s.setDomStorageEnabled(true); s.setAllowFileAccess(false); s.setAllowContentAccess(false);
        s.setUserAgentString(s.getUserAgentString().replace("; wv)", ")").replace("Version/4.0 ", "")); // a normal browser name; the backend's requests carry the same one
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) { return r.isForMainFrame() && !allowed(r.getUrl(), hosts, anyHost); }
        });
        setContentView(web);
        CookieManager.getInstance().removeAllCookies(x -> { WebStorage.getInstance().deleteAllData(); if (!done && web != null) web.loadUrl(url); });
        main.postDelayed(new Runnable() {
            @Override public void run() {
                if (done || isFinishing() || web == null) return;
                final Runnable again = this;
                storage(web, cookieUrl, keys, st -> {
                    if (done || isFinishing() || web == null) return;
                    JSONObject got = cookies(cookieUrl, req, st);
                    if (got == null) { main.postDelayed(again, 1000); return; }
                    try {
                        JSONObject r = new JSONObject().put("cookies", got).put("ua", web.getSettings().getUserAgentString());
                        if (keys != null && keys.length() > 0) r.put("storage", st);
                        answer(r);
                    } catch (Exception e) { answer(null); }
                });
            }
        }, 1000);
    }

    /** Some pages (Discord) hide `window.localStorage`; a fresh same-origin frame still has it. */
    private static String storageScript(JSONArray keys) {
        return "(function(){try{var f=document.createElement('iframe');f.style.display='none';document.documentElement.appendChild(f);var ls=f.contentWindow.localStorage,o={},k="
            + keys.toString() + ";for(var i=0;i<k.length;i++){var v=ls.getItem(k[i]);if(v)o[k[i]]=v;}f.remove();return o;}catch(e){return {};}})()";
    }
    /** The named localStorage values of the page, read only while the page shown is `url`'s origin (another site's page is never read). */
    private static void storage(WebView web, String url, JSONArray keys, Consumer<JSONObject> cb) {
        if (keys == null || keys.length() == 0) { cb.accept(new JSONObject()); return; }
        Uri here = Uri.parse(web.getUrl() == null ? "" : web.getUrl()), want = Uri.parse(url);
        if (!"https".equals(here.getScheme()) || here.getHost() == null || !here.getHost().equals(want.getHost())) { cb.accept(new JSONObject()); return; }
        web.evaluateJavascript(storageScript(keys), v -> { JSONObject o; try { o = new JSONObject(v == null ? "{}" : v); } catch (Exception e) { o = new JSONObject(); } cb.accept(o); });
    }

    /** The named cookies, once all needed ones (cookies or storage values) exist. */
    private static JSONObject cookies(String url, JSONObject req, JSONObject st) {
        String all = CookieManager.getInstance().getCookie(url);
        Map<String, String> m = new HashMap<>();
        if (all != null) for (String p : all.split(";\\s*")) { int i = p.indexOf('='); if (i > 0) m.put(p.substring(0, i).trim(), p.substring(i + 1).trim()); }
        JSONArray need = req.optJSONArray("needed"), want = req.optJSONArray("cookies");
        if (need == null || want == null || need.length() == 0) return null;
        for (int i = 0; i < need.length(); i++) { String n = need.optString(i), v = m.get(n); if ((v == null || v.isEmpty()) && st.optString(n, "").isEmpty()) return null; }
        try { JSONObject o = new JSONObject(); for (int i = 0; i < want.length(); i++) { String v = m.get(want.optString(i)); if (v != null && !v.isEmpty()) o.put(want.optString(i), v); } return o; }
        catch (Exception e) { return null; }
    }

    private void answer(JSONObject o) {
        if (done) return;
        done = true;
        Consumer<JSONObject> cb = result; result = null; request = null;
        CookieManager.getInstance().removeAllCookies(null); CookieManager.getInstance().flush(); WebStorage.getInstance().deleteAllData();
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
