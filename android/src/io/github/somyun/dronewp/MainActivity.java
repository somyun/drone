package io.github.somyun.dronewp;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.widget.EditText;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * 현장 웨이포인트 (조종기용 앱)
 *
 * 웹앱(현장 등록·지도·KMZ 생성)을 앱 안에 그대로 내장하고, 웹이 할 수 없는 일만 네이티브로 처리한다.
 *  - GPS: 조종기 GNSS(LocationManager)에서 직접 받아 웹 화면에 전달
 *  - DJI Fly 미션 폴더: 처음 한 번 시스템 화면에서 waypoint 폴더 접근을 허용(SAF 영구 권한)
 *  - 넣기: DJI Fly가 만든 기존 미션 파일을 지우지 않고 "wt"로 내용만 바꿔 씀
 *          → 파일 소유자(DJI Fly)·권한(rw-rw----)이 그대로 유지되어 DJI Fly가 정상적으로 읽음 (2026-12-04 실기 확인)
 *  - 파일 저장(백업 JSON·KMZ)은 Download 폴더에, 파일 선택은 시스템 선택 화면으로
 */
public class MainActivity extends Activity {
    static final String TAG = "FieldWP";
    static final String HOST = "appassets.androidplatform.net";
    static final String START_URL = "https://" + HOST + "/index.html";
    static final String AUTH = "com.android.externalstorage.documents";
    static final String WP_DOC = "primary:Android/data/dji.go.v5/files/waypoint";
    static final String DJI_PKG = "dji.go.v5";
    static final Pattern UUID_RE = Pattern.compile("[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}");
    static final int REQ_TREE = 11, REQ_FILE = 13, REQ_LOC = 14;
    static final int MAX_BYTES = 30 * 1024 * 1024;

    WebView web;
    SharedPreferences prefs;
    ValueCallback<Uri[]> fileCallback;
    LocationManager locationManager;
    LocationListener locationListener;
    boolean gpsWanted;
    long lastGpsFixAt;

    // ================= 생명주기 =================
    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); // 현장에서 화면 꺼짐 방지
        prefs = getSharedPreferences("p", MODE_PRIVATE);

        web = new WebView(this);
        setContentView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);   // 미션 저장(localStorage)
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setGeolocationEnabled(true);
        WebView.setWebContentsDebuggingEnabled(true);
        web.addJavascriptInterface(new Bridge(), "NativeApp");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (HOST.equals(u.getHost())) return assetResponse(u.getPath());
                return null; // 지도 타일·Leaflet 등 외부 리소스는 그대로 인터넷에서
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (HOST.equals(u.getHost())) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, u)); // 외부 링크는 브라우저로
                } catch (Exception ignored) {
                }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = cb;
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("*/*");
                try {
                    startActivityForResult(i, REQ_FILE);
                } catch (Exception e) {
                    fileCallback = null;
                    return false;
                }
                return true;
            }

            // 웹 화면의 alert / confirm / prompt 를 앱 대화상자로 표시
            @Override
            public boolean onJsAlert(WebView v, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this).setMessage(message)
                        .setPositiveButton("확인", new DialogInterface.OnClickListener() {
                            public void onClick(DialogInterface d, int w) { result.confirm(); }
                        })
                        .setOnCancelListener(new DialogInterface.OnCancelListener() {
                            public void onCancel(DialogInterface d) { result.confirm(); }
                        }).show();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView v, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this).setMessage(message)
                        .setPositiveButton("확인", new DialogInterface.OnClickListener() {
                            public void onClick(DialogInterface d, int w) { result.confirm(); }
                        })
                        .setNegativeButton("취소", new DialogInterface.OnClickListener() {
                            public void onClick(DialogInterface d, int w) { result.cancel(); }
                        })
                        .setOnCancelListener(new DialogInterface.OnCancelListener() {
                            public void onCancel(DialogInterface d) { result.cancel(); }
                        }).show();
                return true;
            }

            @Override
            public boolean onJsPrompt(WebView v, String url, String message, String def, final JsPromptResult result) {
                final EditText input = new EditText(MainActivity.this);
                input.setSingleLine(true);
                if (def != null) { input.setText(def); input.setSelection(def.length()); }
                new AlertDialog.Builder(MainActivity.this).setMessage(message).setView(input)
                        .setPositiveButton("확인", new DialogInterface.OnClickListener() {
                            public void onClick(DialogInterface d, int w) { result.confirm(input.getText().toString()); }
                        })
                        .setNegativeButton("취소", new DialogInterface.OnClickListener() {
                            public void onClick(DialogInterface d, int w) { result.cancel(); }
                        })
                        .setOnCancelListener(new DialogInterface.OnCancelListener() {
                            public void onCancel(DialogInterface d) { result.cancel(); }
                        }).show();
                return true;
            }

            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback cb) {
                cb.invoke(origin, true, false);
            }

            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                Log.d(TAG, "js: " + m.message() + " @" + m.sourceId() + ":" + m.lineNumber());
                return true;
            }
        });

        if (saved != null) web.restoreState(saved);
        else web.loadUrl(START_URL);
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onStart() {
        super.onStart();
        if (gpsWanted) startGpsInternal();
    }

    @Override
    protected void onStop() {
        super.onStop();
        stopGps(); // 화면을 떠나면 배터리 절약
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    // ================= 내장 웹앱(assets/www) 제공 =================
    WebResourceResponse assetResponse(String path) {
        if (path == null || path.equals("/") || path.isEmpty()) path = "/index.html";
        String p = "www" + path;
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-cache");
        try {
            InputStream in = getAssets().open(p);
            String mime = mimeOf(p);
            boolean text = mime.startsWith("text/") || mime.contains("json") || mime.contains("svg") || mime.contains("javascript");
            WebResourceResponse r = new WebResourceResponse(mime, text ? "utf-8" : null, in);
            r.setResponseHeaders(headers);
            return r;
        } catch (IOException e) {
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", headers, new ByteArrayInputStream(new byte[0]));
        }
    }

    static String mimeOf(String p) {
        String l = p.toLowerCase(Locale.ROOT);
        if (l.endsWith(".html")) return "text/html";
        if (l.endsWith(".js")) return "text/javascript";
        if (l.endsWith(".css")) return "text/css";
        if (l.endsWith(".svg")) return "image/svg+xml";
        if (l.endsWith(".json")) return "application/json";
        if (l.endsWith(".webmanifest")) return "application/manifest+json";
        if (l.endsWith(".png")) return "image/png";
        return "application/octet-stream";
    }

    // ================= 웹으로 이벤트 전달 =================
    void emit(final String type, final JSONObject data) {
        final String js = "window.__nativeEvent&&window.__nativeEvent(" + JSONObject.quote(type) + "," + data.toString() + ")";
        runOnUiThread(new Runnable() {
            public void run() {
                web.evaluateJavascript(js, null);
            }
        });
    }

    static JSONObject obj(Object... kv) {
        JSONObject o = new JSONObject();
        try {
            for (int i = 0; i + 1 < kv.length; i += 2) o.put((String) kv[i], kv[i + 1] == null ? JSONObject.NULL : kv[i + 1]);
        } catch (Exception ignored) {
        }
        return o;
    }

    void toast(final String msg) {
        runOnUiThread(new Runnable() {
            public void run() {
                Toast.makeText(MainActivity.this, msg, Toast.LENGTH_LONG).show();
            }
        });
    }

    // ================= GPS (조종기 GNSS) =================
    void startGpsInternal() {
        gpsWanted = true;
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_LOC);
            return;
        }
        locationManager = (LocationManager) getSystemService(LOCATION_SERVICE);
        if (locationManager == null) {
            emit("gpsError", obj("code", "unavailable"));
            return;
        }
        if (locationListener == null) {
            locationListener = new LocationListener() {
                public void onLocationChanged(Location l) {
                    boolean isGps = LocationManager.GPS_PROVIDER.equals(l.getProvider());
                    long now = System.currentTimeMillis();
                    if (isGps) lastGpsFixAt = now;
                    else if (now - lastGpsFixAt < 10000) return; // GPS가 잡히면 네트워크 위치는 무시
                    emitFix(l);
                }

                public void onStatusChanged(String p, int status, Bundle extras) {
                }

                public void onProviderEnabled(String p) {
                }

                public void onProviderDisabled(String p) {
                    if (LocationManager.GPS_PROVIDER.equals(p)) emit("gpsError", obj("code", "off"));
                }
            };
        }
        stopGps();
        boolean any = false;
        List<String> all = locationManager.getAllProviders();
        for (String p : new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER}) {
            if (!all.contains(p)) continue;
            try {
                locationManager.requestLocationUpdates(p, 1000, 0, locationListener, getMainLooper());
                any = true;
            } catch (Exception e) {
                Log.w(TAG, "provider " + p + ": " + e);
            }
        }
        if (!any) {
            emit("gpsError", obj("code", "unavailable"));
            return;
        }
        if (!locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER)) emit("gpsError", obj("code", "off"));
        try {
            Location last = locationManager.getLastKnownLocation(LocationManager.GPS_PROVIDER);
            if (last != null && System.currentTimeMillis() - last.getTime() < 15000) emitFix(last);
        } catch (Exception ignored) {
        }
    }

    void stopGps() {
        if (locationManager != null && locationListener != null) {
            try {
                locationManager.removeUpdates(locationListener);
            } catch (Exception ignored) {
            }
        }
    }

    void emitFix(Location l) {
        Object vAcc = null;
        if (Build.VERSION.SDK_INT >= 26 && l.hasVerticalAccuracy()) vAcc = (double) l.getVerticalAccuracyMeters();
        emit("fix", obj(
                "lat", l.getLatitude(), "lng", l.getLongitude(),
                "acc", l.hasAccuracy() ? (double) l.getAccuracy() : 50.0,
                "alt", l.hasAltitude() ? l.getAltitude() : null,
                "altAcc", vAcc,
                "speed", l.hasSpeed() ? (double) l.getSpeed() : null,
                "heading", l.hasBearing() ? (double) l.getBearing() : null,
                "provider", l.getProvider(),
                "time", System.currentTimeMillis()));
    }

    @Override
    public void onRequestPermissionsResult(int req, String[] perms, int[] results) {
        super.onRequestPermissionsResult(req, perms, results);
        if (req != REQ_LOC) return;
        boolean ok = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
        if (ok) startGpsInternal();
        else emit("gpsError", obj("code", "denied"));
    }

    // ================= DJI Fly 미션 폴더 (SAF) =================
    Uri grantedTree() {
        String s = prefs.getString("tree", null);
        if (s == null) return null;
        Uri u = Uri.parse(s);
        for (UriPermission perm : getContentResolver().getPersistedUriPermissions()) {
            if (perm.getUri().equals(u) && perm.isWritePermission()) return u;
        }
        return null;
    }

    void requestGrantInternal() {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        i.putExtra(DocumentsContract.EXTRA_INITIAL_URI, DocumentsContract.buildDocumentUri(AUTH, WP_DOC));
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
        try {
            startActivityForResult(i, REQ_TREE);
        } catch (Exception e) {
            emit("grant", obj("ok", false, "message", "폴더 선택 화면을 열 수 없습니다: " + e.getMessage()));
        }
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req == REQ_FILE) {
            if (fileCallback != null) {
                Uri u = (res == RESULT_OK && data != null) ? data.getData() : null;
                fileCallback.onReceiveValue(u != null ? new Uri[]{u} : null);
                fileCallback = null;
            }
            return;
        }
        if (req == REQ_TREE) {
            if (res != RESULT_OK || data == null || data.getData() == null) {
                emit("grant", obj("ok", false, "message", "취소했습니다."));
                return;
            }
            Uri u = data.getData();
            String id = DocumentsContract.getTreeDocumentId(u);
            if (!AUTH.equals(u.getAuthority()) || !(WP_DOC.equals(id) || WP_DOC.startsWith(id + "/"))) {
                emit("grant", obj("ok", false, "message", "선택한 폴더가 DJI Fly 미션 폴더가 아닙니다 (" + id + "). 위쪽 경로가 …/dji.go.v5/files/waypoint 인 상태에서 허용하세요."));
                return;
            }
            getContentResolver().takePersistableUriPermission(u, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            prefs.edit().putString("tree", u.toString()).apply();
            emit("grant", obj("ok", true, "missions", listMissionIds(u).size()));
        }
    }

    Uri missionUri(Uri tree, String id) {
        return DocumentsContract.buildDocumentUriUsingTree(tree, WP_DOC + "/" + id + "/" + id + ".kmz");
    }

    boolean exists(Uri doc) {
        try (Cursor c = getContentResolver().query(doc, new String[]{DocumentsContract.Document.COLUMN_DISPLAY_NAME}, null, null, null)) {
            return c != null && c.moveToFirst();
        } catch (Exception e) {
            return false;
        }
    }

    List<String> listMissionIds(Uri tree) {
        List<String> out = new ArrayList<>();
        for (String[] m : listMissions(tree)) out.add(m[0]);
        return out;
    }

    /** [id, lastModified] 목록, 최근 순 */
    List<String[]> listMissions(Uri tree) {
        List<String[]> out = new ArrayList<>();
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, WP_DOC);
        try (Cursor c = getContentResolver().query(children, new String[]{
                DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_LAST_MODIFIED}, null, null, null)) {
            while (c != null && c.moveToNext()) {
                String n = c.getString(0);
                if (n != null && UUID_RE.matcher(n).matches()) out.add(new String[]{n.toUpperCase(Locale.ROOT), String.valueOf(c.getLong(1))});
            }
        } catch (Exception e) {
            Log.w(TAG, "listMissions: " + e);
        }
        Collections.sort(out, new Comparator<String[]>() {
            public int compare(String[] a, String[] b) {
                return Long.compare(Long.parseLong(b[1]), Long.parseLong(a[1]));
            }
        });
        return out;
    }

    static byte[] readAll(InputStream in) throws IOException {
        if (in == null) throw new IOException("열 수 없음");
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) {
            bo.write(buf, 0, n);
            if (bo.size() > MAX_BYTES) throw new IOException("파일이 너무 큽니다");
        }
        return bo.toByteArray();
    }

    /** zip을 같은 내용의 무압축(STORED) zip으로 다시 묶기 */
    static byte[] toStoredZip(byte[] zip) throws IOException {
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        try (ZipInputStream zin = new ZipInputStream(new ByteArrayInputStream(zip));
             java.util.zip.ZipOutputStream zout = new java.util.zip.ZipOutputStream(bo)) {
            ZipEntry e;
            while ((e = zin.getNextEntry()) != null) {
                byte[] data = e.isDirectory() ? new byte[0] : readAll(zin);
                ZipEntry o = new ZipEntry(e.getName());
                o.setMethod(ZipEntry.STORED);
                o.setSize(data.length);
                o.setCompressedSize(data.length);
                java.util.zip.CRC32 crc = new java.util.zip.CRC32();
                crc.update(data);
                o.setCrc(crc.getValue());
                zout.putNextEntry(o);
                zout.write(data);
                zout.closeEntry();
            }
        }
        return bo.toByteArray();
    }

    /** KMZ 검사: waylines.wpml 안 웨이포인트 수 (-1 = DJI 웨이포인트 KMZ 아님) */
    static int countWaypoints(byte[] bytes) {
        if (bytes == null || bytes.length < 4 || bytes[0] != 'P' || bytes[1] != 'K') return -1;
        try (ZipInputStream zin = new ZipInputStream(new ByteArrayInputStream(bytes))) {
            ZipEntry e;
            while ((e = zin.getNextEntry()) != null) {
                if (e.getName().endsWith("waylines.wpml")) {
                    String xml = new String(readAll(zin), StandardCharsets.UTF_8);
                    int n = 0;
                    Matcher m = Pattern.compile("<Placemark[\\s>]").matcher(xml);
                    while (m.find()) n++;
                    return n;
                }
            }
        } catch (Exception ignored) {
        }
        return -1;
    }

    void confirmAndWrite(final String id, final byte[] bytes) {
        final Uri tree = grantedTree();
        if (tree == null) {
            emit("write", obj("ok", false, "message", "먼저 DJI Fly 미션 폴더 접근을 허용하세요."));
            return;
        }
        final int wps = countWaypoints(bytes);
        if (wps < 0) {
            emit("write", obj("ok", false, "message", "DJI 웨이포인트 KMZ가 아닙니다."));
            return;
        }
        final Uri doc = missionUri(tree, id);
        if (!exists(doc)) {
            emit("write", obj("ok", false, "message", "DJI Fly에 이 미션이 없습니다: " + id + "\n(새 파일은 DJI Fly가 읽지 못하므로 기존 미션에만 덮어씁니다.)"));
            return;
        }
        String msg = "미션 " + id.substring(0, 8) + "…\n웨이포인트 " + wps + "개 · " + Math.max(1, bytes.length / 1024) + "KB"
                + "\n\n기존 미션 파일은 백업한 뒤 내용을 바꿉니다.\n넣은 뒤 DJI Fly를 완전히 종료하고 다시 여세요.";
        new AlertDialog.Builder(this)
                .setTitle("DJI Fly 미션에 넣을까요?")
                .setMessage(msg)
                .setPositiveButton("넣기", new DialogInterface.OnClickListener() {
                    public void onClick(DialogInterface d, int w) {
                        writeInPlace(doc, id, bytes, wps);
                    }
                })
                .setNegativeButton("취소", new DialogInterface.OnClickListener() {
                    public void onClick(DialogInterface d, int w) {
                        emit("write", obj("ok", false, "cancelled", true, "message", "취소했습니다."));
                    }
                })
                .setCancelable(false)
                .show();
    }

    void writeInPlace(Uri doc, String id, byte[] bytes, int wps) {
        ContentResolver cr = getContentResolver();
        String backup = null;
        // 1) 백업 (앱 폴더: Android/data/io.github.somyun.dronewp/files/backup)
        try (InputStream in = cr.openInputStream(doc)) {
            byte[] old = readAll(in);
            File dir = new File(getExternalFilesDir(null), "backup");
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
            File f = new File(dir, id + "-" + new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.ROOT).format(new Date()) + ".kmz");
            try (FileOutputStream fo = new FileOutputStream(f)) {
                fo.write(old);
            }
            backup = f.getName();
        } catch (Exception e) {
            Log.w(TAG, "backup: " + e);
        }
        // 2) 제자리 덮어쓰기: "wt" = 기존 파일을 비우고 다시 씀 → 소유자·권한 유지
        try (OutputStream os = cr.openOutputStream(doc, "wt")) {
            if (os == null) throw new IOException("쓰기 스트림을 열 수 없음");
            os.write(bytes);
            os.flush();
        } catch (Exception e) {
            emit("write", obj("ok", false, "message", "쓰기 실패: " + e.getMessage()));
            return;
        }
        // 3) 다시 읽어 확인
        try (InputStream in = cr.openInputStream(doc)) {
            byte[] back = readAll(in);
            if (!Arrays.equals(back, bytes)) {
                emit("write", obj("ok", false, "message", "쓴 뒤 확인한 내용이 다릅니다. 다시 시도하세요."));
                return;
            }
        } catch (Exception e) {
            emit("write", obj("ok", false, "message", "쓴 뒤 확인 중 오류: " + e.getMessage()));
            return;
        }
        emit("write", obj("ok", true, "id", id, "waypoints", wps, "bytes", bytes.length, "backup", backup));
    }

    // ================= 웹 화면에서 부르는 기능 =================
    class Bridge {
        @JavascriptInterface
        public boolean isNative() {
            return true;
        }

        @JavascriptInterface
        public String version() {
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            } catch (Exception e) {
                return "?";
            }
        }

        @JavascriptInterface
        public void startGps() {
            runOnUiThread(new Runnable() {
                public void run() {
                    startGpsInternal();
                }
            });
        }

        @JavascriptInterface
        public boolean hasGrant() {
            return grantedTree() != null;
        }

        @JavascriptInterface
        public void requestGrant() {
            runOnUiThread(new Runnable() {
                public void run() {
                    requestGrantInternal();
                }
            });
        }

        @JavascriptInterface
        public String listMissions() {
            JSONArray arr = new JSONArray();
            Uri tree = grantedTree();
            if (tree != null) {
                for (String[] m : MainActivity.this.listMissions(tree)) {
                    arr.put(obj("id", m[0], "modified", Long.parseLong(m[1])));
                }
            }
            return arr.toString();
        }

        /** 미션 KMZ(템플릿)를 base64로. 조종기 WebView(Chrome 95)는 deflate-raw 압축 해제를 못 하므로 무압축 zip으로 바꿔서 전달 */
        @JavascriptInterface
        public String readMission(String id) {
            Uri tree = grantedTree();
            if (tree == null || id == null || !UUID_RE.matcher(id).matches()) return "";
            try (InputStream in = getContentResolver().openInputStream(missionUri(tree, id.toUpperCase(Locale.ROOT)))) {
                return Base64.encodeToString(toStoredZip(readAll(in)), Base64.NO_WRAP);
            } catch (Exception e) {
                Log.w(TAG, "readMission: " + e);
                return "";
            }
        }

        /** 확인 창을 띄운 뒤 미션에 제자리 덮어쓰기. 결과는 'write' 이벤트로 */
        @JavascriptInterface
        public void writeMission(final String id, String b64) {
            if (id == null || !UUID_RE.matcher(id).matches()) {
                emit("write", obj("ok", false, "message", "미션 번호가 올바르지 않습니다."));
                return;
            }
            final byte[] bytes;
            try {
                bytes = Base64.decode(b64, Base64.DEFAULT);
            } catch (Exception e) {
                emit("write", obj("ok", false, "message", "데이터 해석 실패"));
                return;
            }
            runOnUiThread(new Runnable() {
                public void run() {
                    confirmAndWrite(id.toUpperCase(Locale.ROOT), bytes);
                }
            });
        }

        @JavascriptInterface
        public void openDjiFly() {
            Intent li = getPackageManager().getLaunchIntentForPackage(DJI_PKG);
            if (li == null) toast("DJI Fly를 찾을 수 없습니다");
            else startActivity(li);
        }

        /** Download 폴더에 저장 (백업 JSON, KMZ 파일). 결과 메시지를 돌려줌 */
        @JavascriptInterface
        public String saveFile(String name, String b64, String mime) {
            if (Build.VERSION.SDK_INT < 29) return "이 기기에서는 파일 저장을 지원하지 않습니다.";
            try {
                byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
                ContentValues v = new ContentValues();
                v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
                v.put(MediaStore.MediaColumns.MIME_TYPE, mime == null || mime.isEmpty() ? "application/octet-stream" : mime);
                v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                Uri u = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (u == null) return "저장 실패";
                try (OutputStream os = getContentResolver().openOutputStream(u)) {
                    if (os == null) return "저장 실패";
                    os.write(bytes);
                }
                return "Download 폴더에 저장했습니다: " + name;
            } catch (Exception e) {
                return "저장 실패: " + e.getMessage();
            }
        }

        @JavascriptInterface
        public void toast(String msg) {
            MainActivity.this.toast(msg);
        }
    }
}
