package app.unimsg.android.node;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.Log;

import androidx.core.content.pm.ShortcutInfoCompat;
import androidx.core.content.pm.ShortcutManagerCompat;
import androidx.core.app.Person;
import androidx.core.graphics.drawable.IconCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

import app.unimsg.android.MainActivity;
import app.unimsg.android.R;

/**
 * "Share" INTO UniChat from another app, and the chats Android offers as quick options for it (sharing shortcuts).
 * Nothing is ever sent from here: the content is put into the composer of the chat the user picks, and the user sends it.
 */
public final class ShareIn {
    private static final String TAG = "UnimsgShare";
    /** Must equal the category in res/xml/shortcuts.xml. */
    private static final String CATEGORY = "app.unimsg.android.category.SHARE_TARGET";
    private static final int MAX_FILES = 20, MAX_BYTES = 32 * 1024 * 1024, MAX_TEXT = 100_000; // bytes of all files: they cross the bridge as base64 in one frame
    private static JSONObject pending;

    private ShareIn() {}

    /** An ACTION_SEND / ACTION_SEND_MULTIPLE intent: read it right away (the permission to read the files ends with the activity), off the main thread. */
    public static void accept(Context c, Intent i) {
        final Context app = c.getApplicationContext();
        final String subject = str(i.getCharSequenceExtra(Intent.EXTRA_SUBJECT)), body = str(i.getCharSequenceExtra(Intent.EXTRA_TEXT));
        final String text = cut(body.isEmpty() ? subject : !subject.isEmpty() && body.startsWith("http") && !body.contains(subject) ? subject + "\n" + body : body);
        final String chatId = i.getStringExtra(Intent.EXTRA_SHORTCUT_ID);
        final List<Uri> uris = new ArrayList<>();
        try {
            if (Intent.ACTION_SEND_MULTIPLE.equals(i.getAction())) { ArrayList<Uri> l = i.getParcelableArrayListExtra(Intent.EXTRA_STREAM); if (l != null) uris.addAll(l); }
            else { Uri u = i.getParcelableExtra(Intent.EXTRA_STREAM); if (u != null) uris.add(u); }
        } catch (RuntimeException e) { Log.w(TAG, "unreadable share extras"); }
        uris.removeAll(Collections.singleton(null));
        final String type = i.getType();
        new Thread(() -> {
            JSONObject r = read(app, text, chatId, uris, type);
            if (r == null) return;
            synchronized (ShareIn.class) { pending = r; }
            NodeBridge.get().announceShare();
        }, "share-in").start();
    }

    /** The UI takes what was shared, once. */
    static Object take() { synchronized (ShareIn.class) { JSONObject r = pending; pending = null; return r == null ? JSONObject.NULL : r; } }
    static boolean waiting() { synchronized (ShareIn.class) { return pending != null; } }

    private static JSONObject read(Context c, String text, String chatId, List<Uri> uris, String type) {
        try {
            JSONArray files = new JSONArray(); String error = null; int total = 0;
            for (Uri u : uris) {
                if (files.length() >= MAX_FILES) { error = "Only the first " + MAX_FILES + " files were taken over."; break; }
                // Only other apps' content: a file:// path or our own provider would make UniChat read ITS private files on another app's behalf.
                if (!ContentResolver.SCHEME_CONTENT.equals(u.getScheme()) || u.getAuthority() == null || u.getAuthority().contains(c.getPackageName())) { error = "A file could not be taken over."; continue; }
                try (InputStream in = c.getContentResolver().openInputStream(u)) {
                    if (in == null) throw new java.io.IOException("no stream");
                    ByteArrayOutputStream out = new ByteArrayOutputStream();
                    byte[] b = new byte[64 * 1024]; int n; boolean big = false;
                    while ((n = in.read(b)) > 0) { if (total + out.size() + n > MAX_BYTES) { big = true; break; } out.write(b, 0, n); }
                    if (big) { error = "Too large: at most " + (MAX_BYTES >> 20) + " MB can be shared at once."; continue; }
                    total += out.size();
                    String mime = c.getContentResolver().getType(u); if (mime == null) mime = type;
                    files.put(new JSONObject().put("name", name(c, u, mime)).put("mime", mime == null || mime.contains("*") ? "application/octet-stream" : mime)
                        .put("dataBase64", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)));
                } catch (Exception | OutOfMemoryError e) { Log.w(TAG, "shared file not readable: " + e.getClass().getSimpleName()); error = "A file could not be read."; }
            }
            if (text.isEmpty() && files.length() == 0 && error == null) return null;
            JSONObject r = new JSONObject().put("files", files);
            if (!text.isEmpty()) r.put("text", text);
            if (chatId != null && !chatId.isEmpty()) r.put("chatId", chatId);
            if (error != null) r.put("error", error);
            return r;
        } catch (Exception | OutOfMemoryError e) { Log.w(TAG, "share failed: " + e.getClass().getSimpleName()); return null; }
    }

    private static String name(Context c, Uri u, String mime) {
        String n = null;
        try (Cursor q = c.getContentResolver().query(u, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) { if (q != null && q.moveToFirst()) n = q.getString(0); }
        catch (RuntimeException e) { /* a provider without names */ }
        if (n == null || n.trim().isEmpty()) {
            String ext = mime == null ? null : android.webkit.MimeTypeMap.getSingleton().getExtensionFromMimeType(mime);
            n = "shared" + (ext == null ? "" : "." + ext);
        }
        n = n.replace('\\', '/'); n = n.substring(n.lastIndexOf('/') + 1);
        return n.length() > 120 ? n.substring(n.length() - 120) : n;
    }
    private static String str(CharSequence s) { return s == null ? "" : s.toString().trim(); }
    private static String cut(String s) { return s.length() > MAX_TEXT ? s.substring(0, MAX_TEXT) : s; }

    /** Replaces the shortcuts: the launcher's search finds them all, the share sheet offers the ones with "share". An empty list (nothing recent, or notification content "hidden") removes them all. */
    static void publish(Context c, JSONArray list) {
        try {
            int max = Math.min(list == null ? 0 : list.length(), ShortcutManagerCompat.getMaxShortcutCountPerActivity(c));
            List<ShortcutInfoCompat> out = new ArrayList<>();
            for (int i = 0; i < max; i++) {
                JSONObject o = list.getJSONObject(i);
                String id = o.optString("chatId"), name = o.optString("name").trim();
                if (id.isEmpty() || name.isEmpty()) continue;
                Bitmap av = Notifier.avatarBitmap(o.optString("avatar", null));
                IconCompat icon = av != null ? IconCompat.createWithBitmap(av) : IconCompat.createWithResource(c, R.mipmap.ic_launcher);
                ShortcutInfoCompat.Builder b = new ShortcutInfoCompat.Builder(c, id).setShortLabel(name).setLongLabel(name).setRank(i).setIcon(icon)
                    .setIntent(MainActivity.openChatIntent(c, id).setAction(Intent.ACTION_MAIN));
                if (o.optBoolean("share", false)) b.setCategories(Collections.singleton(CATEGORY)); // only then the share sheet lists it
                if (!o.optBoolean("group", false)) b.setPerson(new Person.Builder().setName(name).setIcon(icon).build());
                out.add(b.build());
            }
            ShortcutManagerCompat.setDynamicShortcuts(c, out);
        } catch (Exception e) { Log.w(TAG, "quick options not set: " + e.getClass().getSimpleName()); }
    }
}
