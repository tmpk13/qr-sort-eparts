package qrsort.app;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/**
 * qr-sort in a WebView. Its files come from the APK under a reserved https origin (never
 * resolved, and a secure context, so the camera works), and its api requests are answered here
 * with the printer over Bluetooth instead of by the desktop bridge.
 */
public final class MainActivity extends Activity {
    static final String HOST = "appassets.androidplatform.net";
    private static final int PICK = 1, SAVE = 2, PERMISSIONS = 3;
    private static final int MAX_LABEL_PIXELS = 4 << 20;

    private WebView web;
    private Api api;
    private ValueCallback<Uri[]> picked; // waiting for a file chooser result
    private byte[] saving; // a file waiting for the user to choose where it goes
    private PermissionRequest camera; // the page's camera request, waiting for the permission
    private boolean asking; // a permission dialog is up

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        WebView.setWebContentsDebuggingEnabled(
                (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0);
        Bluetooth bt = new Bluetooth(this);
        api = new Api(() -> new Api.Bt(bt.connect()));
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true); // settings live in localStorage, records in IndexedDB
        s.setMediaPlaybackRequiresUserGesture(false); // the camera preview starts from code
        s.setAllowFileAccess(false);
        // Static nested classes only: javac 21 gives an inner class constructor a nameless
        // MethodParameters entry for the outer instance, and d8 8.2 crashes on it.
        web.setWebViewClient(new Client(this));
        web.setWebChromeClient(new Chrome(this));
        web.addJavascriptInterface(new Native(this), "QrSortNative");
        setContentView(web);
        web.loadUrl("https://" + HOST + "/index.html");
        requestMissing(permissions());
    }

    @Override
    protected void onPause() {
        web.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    @Override
    protected void onDestroy() {
        web.destroy();
        super.onDestroy();
    }

    /** Bluetooth for the printer, the camera for scanning; asked for together on first start. */
    private static String[] permissions() {
        List<String> all = new ArrayList<>(Arrays.asList(Bluetooth.permissions()));
        all.add(Manifest.permission.CAMERA);
        return all.toArray(new String[0]);
    }

    private void requestMissing(String[] perms) {
        List<String> missing = new ArrayList<>();
        for (String p : perms) {
            if (!granted(p)) {
                missing.add(p);
            }
        }
        if (!missing.isEmpty() && !asking) {
            asking = true;
            requestPermissions(missing.toArray(new String[0]), PERMISSIONS);
        }
    }

    private boolean granted(String perm) {
        return checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        asking = false;
        if (camera != null) {
            answerCamera();
        }
    }

    /** Grants the page's waiting camera request if the app may use the camera, else denies it. */
    private void answerCamera() {
        PermissionRequest req = camera;
        camera = null;
        if (granted(Manifest.permission.CAMERA)) {
            req.grant(new String[] {PermissionRequest.RESOURCE_VIDEO_CAPTURE});
        } else {
            req.deny();
        }
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        if (code == PICK && picked != null) {
            picked.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
            picked = null;
        } else if (code == SAVE && saving != null) {
            Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
            if (uri != null) {
                try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                    out.write(saving);
                    Toast.makeText(this, "Saved", Toast.LENGTH_SHORT).show();
                } catch (IOException | NullPointerException e) {
                    Toast.makeText(this, "Could not save the file", Toast.LENGTH_LONG).show();
                }
            }
            saving = null;
        }
    }

    private void save(String name, String mime, byte[] data) {
        saving = data;
        Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE).setType(mime)
                .putExtra(Intent.EXTRA_TITLE, name);
        try {
            startActivityForResult(i, SAVE);
        } catch (ActivityNotFoundException e) {
            saving = null;
            Toast.makeText(this, "No app here can save files", Toast.LENGTH_LONG).show();
        }
    }

    private WebResourceResponse serve(WebResourceRequest req) {
        Uri url = req.getUrl();
        if (!HOST.equals(url.getHost())) {
            return null; // another site (the Drive import): the WebView fetches it as usual
        }
        String path = url.getPath() == null || url.getPath().equals("/") ? "/index.html" : url.getPath();
        if (path.startsWith("/api/")) {
            Api.Reply r = api.request(req.getMethod(), path.substring(5), url::getQueryParameter);
            return text(r.status, "application/json", r.json);
        }
        return asset("web" + path);
    }

    private WebResourceResponse asset(String name) {
        try {
            InputStream in = getAssets().open(name);
            String type = mime(name);
            boolean text = type.startsWith("text/") || type.equals("application/json");
            WebResourceResponse r = new WebResourceResponse(type, text ? "utf-8" : null, in);
            r.setResponseHeaders(Collections.singletonMap("Cache-Control", "no-cache"));
            return r;
        } catch (IOException e) {
            return text(404, "text/plain", "not found");
        }
    }

    private static WebResourceResponse text(int status, String mime, String body) {
        return new WebResourceResponse(mime, "utf-8", status, status < 400 ? "OK" : "Error",
                Collections.singletonMap("Cache-Control", "no-cache"),
                new ByteArrayInputStream(body.getBytes(StandardCharsets.UTF_8)));
    }

    private static String mime(String name) {
        String ext = name.substring(name.lastIndexOf('.') + 1);
        switch (ext) {
            case "html": return "text/html";
            case "js": return "text/javascript";
            case "css": return "text/css";
            case "json": return "application/json";
            case "wasm": return "application/wasm"; // compiled while it streams in
            case "svg": return "image/svg+xml";
            case "png": return "image/png";
            default: return "application/octet-stream";
        }
    }

    static final class Client extends WebViewClient {
        private final MainActivity a;

        Client(MainActivity a) {
            this.a = a;
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
            String scheme = req.getUrl().getScheme();
            return "http".equals(scheme) || "https".equals(scheme) ? a.serve(req) : null;
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
            if (HOST.equals(req.getUrl().getHost())) {
                return false;
            }
            try { // links to other sites open in the browser
                a.startActivity(new Intent(Intent.ACTION_VIEW, req.getUrl()));
            } catch (ActivityNotFoundException ignored) {
                // nothing can open it
            }
            return true;
        }
    }

    static final class Chrome extends WebChromeClient {
        private final MainActivity a;

        Chrome(MainActivity a) {
            this.a = a;
        }

        @Override
        public void onPermissionRequest(PermissionRequest req) {
            boolean video = Arrays.asList(req.getResources())
                    .contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE);
            if (!video || !HOST.equals(req.getOrigin().getHost())) {
                req.deny();
                return;
            }
            if (a.camera != null) {
                a.camera.deny();
            }
            a.camera = req;
            if (a.granted(Manifest.permission.CAMERA)) {
                a.answerCamera();
            } else if (!a.asking) {
                a.requestMissing(new String[] {Manifest.permission.CAMERA});
            } // else answered when the dialog that is up closes
        }

        @Override
        public void onPermissionRequestCanceled(PermissionRequest req) {
            if (a.camera == req) {
                a.camera = null;
            }
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                         FileChooserParams params) {
            if (a.picked != null) {
                a.picked.onReceiveValue(null);
            }
            a.picked = callback;
            Intent i = params.createIntent();
            // Pickers grey out .json and .csv files typed by extension only.
            String[] accept = params.getAcceptTypes();
            boolean images = accept.length > 0 && accept[0].startsWith("image/");
            i.setType(images ? "image/*" : "*/*");
            try {
                a.startActivityForResult(i, PICK);
                return true;
            } catch (ActivityNotFoundException e) {
                a.picked = null;
                return false;
            }
        }
    }

    /** Calls from the page, on a thread of the WebView's own. */
    static final class Native {
        private final MainActivity a;

        Native(MainActivity a) {
            this.a = a;
        }

        /** Takes a label as a PNG data URL and returns the token its print request names; empty
         *  when it is not an image this can decode. */
        @JavascriptInterface
        public String stage(String dataUrl) {
            byte[] png;
            try {
                png = Base64.decode(dataUrl.substring(dataUrl.indexOf(',') + 1), Base64.DEFAULT);
            } catch (IllegalArgumentException e) {
                return "";
            }
            BitmapFactory.Options size = new BitmapFactory.Options();
            size.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(png, 0, png.length, size);
            if (size.outWidth <= 0 || (long) size.outWidth * size.outHeight > MAX_LABEL_PIXELS) {
                return "";
            }
            Bitmap bm = BitmapFactory.decodeByteArray(png, 0, png.length);
            if (bm == null) {
                return "";
            }
            int w = bm.getWidth(), h = bm.getHeight();
            int[] px = new int[w * h];
            bm.getPixels(px, 0, w, 0, 0, w, h);
            bm.recycle();
            return a.api.stage(px, w, h);
        }

        /** Hands a file (base64) to the system's save dialog; a WebView cannot download blobs. */
        @JavascriptInterface
        public void saveFile(String name, String mime, String base64) {
            byte[] data;
            try {
                data = Base64.decode(base64, Base64.DEFAULT);
            } catch (IllegalArgumentException e) {
                return;
            }
            a.runOnUiThread(() -> a.save(name, mime, data));
        }
    }
}
