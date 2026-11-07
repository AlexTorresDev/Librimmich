package com.enthu.librimmich;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Base64;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Librimmich for Fire TV: the desktop app's own pages (the "www" assets) shown in a full-screen WebView.
 * Everything that Electron's main process does on the PC is done here instead:
 *  - https://librimmich.app/...           the bundled pages
 *  - https://librimmich.app/_immich/...   a proxy to the Immich server that adds the API key (pictures, video with
 *                                         range requests, and the JSON API) and keeps thumbnails on disk
 *  - window.Native                        saved settings
 */
public class MainActivity extends Activity {
    static final String HOST = "librimmich.app";
    private WebView web;
    private SharedPreferences sp;
    private File thumbDir;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        sp = getSharedPreferences("librimmich", Context.MODE_PRIVATE);
        thumbDir = new File(getCacheDir(), "thumbs");
        thumbDir.mkdirs();
        applyIntent(getIntent());
        new Thread(() -> evict(thumbDir, 600L * 1024 * 1024), "evict").start();

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#111113"));
        setContentView(web, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setAllowFileAccess(false);
        s.setSupportZoom(false);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setUserAgentString(s.getUserAgentString() + " LibrimmichTV/1");
        WebView.setWebContentsDebuggingEnabled(true);
        web.addJavascriptInterface(new Bridge(), "Native");
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                if (!HOST.equals(r.getUrl().getHost())) return null;
                try {
                    String path = r.getUrl().getPath();
                    if (path != null && path.startsWith("/_immich/")) return proxy(r);
                    return asset(path);
                } catch (Exception e) {
                    return text(500, "Internal error: " + e);
                }
            }
        });
        web.loadUrl("https://" + HOST + "/index.html" + routeFragment(getIntent()));
        web.requestFocus();
    }

    @Override
    protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        applyIntent(i);
        web.loadUrl("https://" + HOST + "/index.html" + routeFragment(i));
    }

    private static String routeFragment(Intent i) {
        String r = i == null ? null : i.getStringExtra("route");
        return r == null ? "" : "#" + r;
    }

    /** First sign-in without typing on the remote:
     *  adb shell am start -n com.enthu.librimmich/.MainActivity --es server http://host:2283 --es key API_KEY */
    private void applyIntent(Intent i) {
        if (i == null) return;
        String server = i.getStringExtra("server"), key = i.getStringExtra("key");
        if (server != null && key != null) sp.edit().putString("serverUrl", server).putString("apiKey", key).apply();
    }

    // ---------- keys ----------

    @Override
    public boolean onKeyDown(int code, KeyEvent e) {
        switch (code) {
            case KeyEvent.KEYCODE_BACK:
                if (e.getRepeatCount() == 0) js("window.__tvKey && window.__tvKey('back')", v -> {
                    if ("\"exit\"".equals(v)) finish();
                });
                return true;
            case KeyEvent.KEYCODE_MENU:
                if (e.getRepeatCount() == 0) js("window.__tvKey && window.__tvKey('menu')", null);
                return true;
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
            case KeyEvent.KEYCODE_MEDIA_PLAY:
            case KeyEvent.KEYCODE_MEDIA_PAUSE:
                if (e.getRepeatCount() == 0) js("window.__tvKey && window.__tvKey('playpause')", null);
                return true;
            case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD:
            case KeyEvent.KEYCODE_MEDIA_REWIND:
                js("window.__tvKey && window.__tvKey('" + (code == KeyEvent.KEYCODE_MEDIA_REWIND ? "rewind" : "ffwd") + "')", null);
                return true;
        }
        return super.onKeyDown(code, e);
    }

    @Override
    public boolean onKeyUp(int code, KeyEvent e) {
        if (code == KeyEvent.KEYCODE_BACK || code == KeyEvent.KEYCODE_MENU || code == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
                || code == KeyEvent.KEYCODE_MEDIA_PLAY || code == KeyEvent.KEYCODE_MEDIA_PAUSE
                || code == KeyEvent.KEYCODE_MEDIA_FAST_FORWARD || code == KeyEvent.KEYCODE_MEDIA_REWIND) return true;
        return super.onKeyUp(code, e);
    }

    private void js(String code, android.webkit.ValueCallback<String> cb) {
        runOnUiThread(() -> web.evaluateJavascript(code, cb));
    }

    @Override
    protected void onPause() { super.onPause(); web.onPause(); }

    @Override
    protected void onResume() { super.onResume(); web.onResume(); }

    @Override
    protected void onDestroy() { if (web != null) web.destroy(); super.onDestroy(); }

    // ---------- JS bridge ----------

    private class Bridge {
        @JavascriptInterface
        public String getSettings() {
            try {
                JSONObject o = new JSONObject();
                o.put("serverUrl", sp.getString("serverUrl", ""));
                o.put("hasKey", !sp.getString("apiKey", "").isEmpty());
                o.put("musicFolder", "");
                o.put("prefs", new JSONObject(sp.getString("prefs", "{}")));
                return o.toString();
            } catch (Exception e) { return "{\"serverUrl\":\"\",\"hasKey\":false,\"musicFolder\":\"\",\"prefs\":{}}"; }
        }

        @JavascriptInterface
        public void saveSettings(String json) {
            try {
                JSONObject in = new JSONObject(json);
                SharedPreferences.Editor ed = sp.edit();
                if (in.has("serverUrl")) ed.putString("serverUrl", in.getString("serverUrl"));
                if (in.has("apiKey") && !in.getString("apiKey").isEmpty()) ed.putString("apiKey", in.getString("apiKey"));
                if (in.has("prefs")) {
                    JSONObject cur = new JSONObject(sp.getString("prefs", "{}"));
                    JSONObject add = in.getJSONObject("prefs");
                    for (java.util.Iterator<String> it = add.keys(); it.hasNext(); ) { String k = it.next(); cur.put(k, add.get(k)); }
                    ed.putString("prefs", cur.toString());
                }
                ed.apply();
            } catch (Exception ignored) { }
        }

        @JavascriptInterface
        public String version() { return "0.3.15 (Fire TV)"; }

        @JavascriptInterface
        public long cacheSize() { return dirSize(thumbDir); }

        @JavascriptInterface
        public void clearCache() { File[] fs = thumbDir.listFiles(); if (fs != null) for (File f : fs) f.delete(); }

        @JavascriptInterface
        public void exit() { runOnUiThread(MainActivity.this::finish); }
    }

    // ---------- bundled pages ----------

    private WebResourceResponse asset(String path) throws IOException {
        if (path == null || path.equals("/")) path = "/index.html";
        String rel = path.substring(1);
        if (rel.contains("..")) return text(400, "bad path");
        InputStream in;
        try { in = getAssets().open("www/" + rel); } catch (IOException e) { return text(404, "not found: " + rel); }
        WebResourceResponse r = new WebResourceResponse(mime(rel), rel.endsWith(".png") || rel.endsWith(".svg") ? null : "utf-8", in);
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-cache");
        r.setResponseHeaders(h);
        return r;
    }

    private static String mime(String f) {
        f = f.toLowerCase();
        if (f.endsWith(".html")) return "text/html";
        if (f.endsWith(".js") || f.endsWith(".mjs")) return "text/javascript";
        if (f.endsWith(".css")) return "text/css";
        if (f.endsWith(".json")) return "application/json";
        if (f.endsWith(".png")) return "image/png";
        if (f.endsWith(".svg")) return "image/svg+xml";
        if (f.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }

    private static WebResourceResponse text(int code, String msg) {
        WebResourceResponse r = new WebResourceResponse("text/plain", "utf-8", code, reason(code),
                new HashMap<>(), new ByteArrayInputStream(msg.getBytes(StandardCharsets.UTF_8)));
        return r;
    }

    private static String reason(int code) {
        switch (code) {
            case 200: return "OK";
            case 206: return "Partial Content";
            case 304: return "Not Modified";
            case 400: return "Bad Request";
            case 401: return "Unauthorized";
            case 403: return "Forbidden";
            case 404: return "Not Found";
            case 416: return "Range Not Satisfiable";
            case 500: return "Internal Server Error";
            case 502: return "Bad Gateway";
            case 503: return "Service Unavailable";
            default: return code >= 400 ? "Error" : "OK";
        }
    }

    // ---------- Immich proxy ----------

    private String server() { return sp.getString("serverUrl", "").replaceAll("/+$", ""); }
    private String key() { return sp.getString("apiKey", ""); }

    private WebResourceResponse proxy(WebResourceRequest r) throws Exception {
        String path = r.getUrl().getPath().substring("/_immich".length()); // /asset/<id>/<kind> | /person/<id> | /api/... | /test
        String q = r.getUrl().getEncodedQuery();
        Map<String, String> params = parseQuery(q);

        if (r.getMethod().equals("OPTIONS")) return withCors(text(204, ""));
        if (path.equals("/test")) return test(params.get("server"), params.get("key"));
        if (server().isEmpty()) return text(503, "not configured");

        String target;
        boolean thumb = false;
        String method = "GET";
        byte[] body = null;
        if (path.startsWith("/asset/")) {
            String[] p = path.split("/"); // "", asset, id, kind
            if (p.length < 4) return text(400, "bad request");
            String id = p[2], kind = p[3];
            if (kind.equals("thumb")) { target = "/assets/" + id + "/thumbnail?size=" + enc(params.getOrDefault("size", "preview")); thumb = true; }
            else if (kind.equals("original")) target = "/assets/" + id + "/original";
            else if (kind.equals("video")) target = "/assets/" + id + "/video/playback";
            else return text(400, "bad request");
        } else if (path.startsWith("/person/")) {
            target = "/people/" + path.substring("/person/".length()) + "/thumbnail";
            thumb = true;
        } else if (path.startsWith("/api/")) {
            // the page can't send a request body through this proxy, so a POST arrives as ?_m=POST&_b=<base64 json>
            StringBuilder rest = new StringBuilder();
            for (String kv : q == null || q.isEmpty() ? new String[0] : q.split("&")) {
                if (kv.startsWith("_m=") || kv.startsWith("_b=")) continue;
                rest.append(rest.length() == 0 ? '?' : '&').append(kv);
            }
            target = path.substring("/api".length()) + rest;
            if (params.containsKey("_m")) method = params.get("_m");
            if (params.containsKey("_b")) body = Base64.getUrlDecoder().decode(params.get("_b"));
        } else return text(404, "not found");

        File cached = null;
        if (thumb) {
            cached = new File(thumbDir, sha1(server() + target));
            if (cached.length() > 0) {
                cached.setLastModified(System.currentTimeMillis());
                String type = mimeOfFile(cached);
                return withCors(new WebResourceResponse(type, null, 200, "OK", cacheHeaders(), new FileInputStream(cached)));
            }
        }

        HttpURLConnection c = (HttpURLConnection) new URL(server() + "/api" + target).openConnection();
        c.setConnectTimeout(15000);
        c.setReadTimeout(thumb ? 20000 : 45000);
        c.setRequestMethod(method);
        c.setRequestProperty("x-api-key", key());
        if (target.startsWith("/assets/") && !thumb) { /* binary */ } else c.setRequestProperty("Accept", "application/json");
        String range = r.getRequestHeaders().get("Range");
        if (range != null) c.setRequestProperty("Range", range);
        if (body != null) {
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            try (OutputStream o = c.getOutputStream()) { o.write(body); }
        }
        int code;
        try { code = c.getResponseCode(); } catch (IOException e) { c.disconnect(); return withCors(text(502, String.valueOf(e))); }
        InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
        if (in == null) in = new ByteArrayInputStream(new byte[0]);
        String type = c.getContentType();
        Map<String, String> h = new HashMap<>();
        for (String name : new String[]{"Content-Range", "Accept-Ranges", "Content-Length"}) {
            String v = c.getHeaderField(name);
            if (v != null) h.put(name, v);
        }
        if (thumb && code == 200 && type != null && type.startsWith("image/")) {
            // read it all (thumbnails are small), keep a copy, and answer from memory
            byte[] data = readAll(in);
            c.disconnect();
            if (data.length > 0) save(cached, data);
            h.putAll(cacheHeaders());
            return withCors(new WebResourceResponse(type.split(";")[0], null, 200, "OK", h, new ByteArrayInputStream(data)));
        }
        if (!thumb && !target.startsWith("/assets/")) h.put("Cache-Control", "no-store");
        final HttpURLConnection conn = c;
        InputStream stream = new java.io.FilterInputStream(in) {
            @Override public void close() throws IOException { try { super.close(); } finally { conn.disconnect(); } }
        };
        String mt = type == null ? "application/octet-stream" : type.split(";")[0].trim();
        return withCors(new WebResourceResponse(mt, null, code, reason(code), h, stream));
    }

    private WebResourceResponse test(String server, String keyArg) {
        try {
            if (server == null || keyArg == null) return withCors(text(400, "bad request"));
            HttpURLConnection c = (HttpURLConnection) new URL(server.replaceAll("/+$", "") + "/api/users/me").openConnection();
            c.setConnectTimeout(10000);
            c.setReadTimeout(15000);
            c.setRequestProperty("x-api-key", keyArg);
            c.setRequestProperty("Accept", "application/json");
            int code = c.getResponseCode();
            InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
            byte[] data = in == null ? new byte[0] : readAll(in);
            c.disconnect();
            return withCors(new WebResourceResponse("application/json", "utf-8", code, reason(code), new HashMap<>(), new ByteArrayInputStream(data)));
        } catch (Exception e) {
            return withCors(text(502, String.valueOf(e)));
        }
    }

    private static Map<String, String> cacheHeaders() {
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "max-age=31536000");
        return h;
    }

    private static WebResourceResponse withCors(WebResourceResponse r) {
        Map<String, String> h = r.getResponseHeaders() == null ? new HashMap<>() : new HashMap<>(r.getResponseHeaders());
        h.put("Access-Control-Allow-Origin", "*");
        h.put("Access-Control-Allow-Headers", "*");
        r.setResponseHeaders(h);
        return r;
    }

    private static String mimeOfFile(File f) {
        try (InputStream in = new FileInputStream(f)) {
            byte[] b = new byte[12];
            int n = in.read(b);
            if (n >= 12 && b[0] == 'R' && b[1] == 'I' && b[2] == 'F' && b[3] == 'F') return "image/webp";
            if (n >= 3 && (b[0] & 0xFF) == 0xFF && (b[1] & 0xFF) == 0xD8) return "image/jpeg";
            if (n >= 4 && (b[0] & 0xFF) == 0x89 && b[1] == 'P') return "image/png";
        } catch (IOException ignored) { }
        return "image/webp";
    }

    private static void save(File f, byte[] data) {
        try {
            File tmp = new File(f.getPath() + ".tmp" + Thread.currentThread().getId());
            try (FileOutputStream o = new FileOutputStream(tmp)) { o.write(data); }
            if (!tmp.renameTo(f)) tmp.delete();
        } catch (IOException ignored) { }
    }

    private static byte[] readAll(InputStream in) throws IOException {
        java.io.ByteArrayOutputStream o = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) o.write(buf, 0, n);
        in.close();
        return o.toByteArray();
    }

    private static Map<String, String> parseQuery(String q) {
        Map<String, String> m = new HashMap<>();
        if (q == null) return m;
        for (String kv : q.split("&")) {
            int i = kv.indexOf('=');
            if (i <= 0) continue;
            try { m.put(URLDecoder.decode(kv.substring(0, i), "UTF-8"), URLDecoder.decode(kv.substring(i + 1), "UTF-8")); } catch (Exception ignored) { }
        }
        return m;
    }

    private static String enc(String s) {
        try { return java.net.URLEncoder.encode(s, "UTF-8"); } catch (Exception e) { return s; }
    }

    private static String sha1(String s) throws Exception {
        byte[] d = MessageDigest.getInstance("SHA-1").digest(s.getBytes(StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        for (byte x : d) sb.append(String.format("%02x", x));
        return sb.toString();
    }

    private static long dirSize(File d) {
        long t = 0;
        File[] fs = d.listFiles();
        if (fs != null) for (File f : fs) t += f.length();
        return t;
    }

    /** Oldest-used thumbnails go first once the folder is over the limit. */
    private static void evict(File dir, long limit) {
        File[] fs = dir.listFiles();
        if (fs == null) return;
        long total = 0;
        for (File f : fs) total += f.length();
        if (total <= limit) return;
        Arrays.sort(fs, Comparator.comparingLong(File::lastModified));
        for (File f : fs) {
            if (total <= limit * 0.8) break;
            total -= f.length();
            f.delete();
        }
    }
}
