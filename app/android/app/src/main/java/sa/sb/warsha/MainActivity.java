package sa.sb.warsha;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.InputStream;
import java.io.IOException;
import android.webkit.MimeTypeMap;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle state) {
        registerPlugin(RuntimeOrigin.class);
        registerPlugin(DocumentExport.class);
        super.onCreate(state);
    }

    @Override
    protected void load() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            // The legacy Android bridge is visible to student preview frames.
            // Wait for a WebView with main-frame-only native messaging.
            new androidx.appcompat.app.AlertDialog.Builder(this)
                .setMessage(R.string.update_webview)
                .setPositiveButton(android.R.string.ok, (dialog, button) -> {
                    Intent update = new Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=com.google.android.webview"));
                    if (update.resolveActivity(getPackageManager()) != null) startActivity(update);
                    finish();
                }).setOnCancelListener(dialog -> finish()).show();
            return;
        }
        super.load();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        setIntent(intent);
        super.onNewIntent(intent);
    }

    // Capacitor loads plugins before its first navigation, including on cold launch.
    @CapacitorPlugin(name = "RuntimeOrigin")
    public static class RuntimeOrigin extends Plugin {
        private static final Set<String> RANGE_JARS = new HashSet<>(Arrays.asList(
            "/ecj.jar", "/warsha-boot.jar", "/junit.jar", "/warsha-junit.jar"));

        @Override
        public void load() {
            // If listener registration failed, Capacitor installed an unrestricted
            // JavascriptInterface fallback. Only the origin-scoped listener may remain.
            bridge.getWebView().removeJavascriptInterface("androidBridge");
            String host = bridge.getConfig().getHostname();
            if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)
                && WebViewFeature.isFeatureSupported(WebViewFeature.CROSS_ORIGIN_ISOLATED_ALLOWLIST)) {
                WebViewCompat.getProfile(bridge.getWebView())
                    .setCrossOriginIsolatedAllowlist(Collections.singleton("https://" + host));
            }
            bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
                @Override
                public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                    Uri url = request.getUrl();
                    String path = url.getPath();
                    // Student workers can fetch URLs. Keep native file and HTTP adapters
                    // behind the main-frame bridge. Only the OS-selected import is readable.
                    if (path != null && path.startsWith("/_capacitor_") && !isIncomingDocument(url)) {
                        return new WebResourceResponse("text/plain", null, 403, "Forbidden", Collections.emptyMap(), null);
                    }
                    if (!host.equals(url.getAuthority())) return super.shouldInterceptRequest(view, request);
                    String range = request.getRequestHeaders().get("Range");
                    if (range == null) range = request.getRequestHeaders().get("range");
                    WebResourceResponse response;
                    // Every jar CheerpJ reads in byte ranges (runtimes/java: the compiler, the
                    // bootstrap, and JUnit + its runner for a project with tests).
                    if (range != null && RANGE_JARS.contains(path)) {
                        response = CompilerJar.readRange(getContext().getAssets(), path, range);
                    } else if (!"public".equals(bridge.getServerBasePath()) && isStoreAsset(path)) {
                        response = openStoreAsset(path);
                    } else {
                        response = super.shouldInterceptRequest(view, request);
                    }
                    if (response != null) {
                        Map<String, String> headers = new HashMap<>();
                        if (response.getResponseHeaders() != null) headers.putAll(response.getResponseHeaders());
                        headers.put("Document-Isolation-Policy", "isolate-and-require-corp");
                        headers.put("Cross-Origin-Embedder-Policy", "require-corp");
                        headers.put("Cross-Origin-Opener-Policy", "same-origin");
                        headers.put("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
                        response.setResponseHeaders(headers);
                    }
                    return response;
                }
            });
        }

        // OTA archives carry presentation assets only. Compilers, WASM, fonts and
        // native-release resources always come from the signed APK, including offline.
        private boolean isStoreAsset(String path) {
            if (path == null || path.startsWith("/_capacitor_") || path.contains("..")) return false;
            String name = path.substring(path.lastIndexOf('/') + 1);
            if (!name.contains(".") || path.equals("/index.html") || path.equals("/privacy.html")
                || path.equals("/mobile-build.json") || path.startsWith("/tutorials/")) return false;
            return !path.startsWith("/assets/") || path.endsWith(".wasm");
        }

        private WebResourceResponse openStoreAsset(String path) {
            String ext = path.substring(path.lastIndexOf('.') + 1);
            String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
            if ("js".equals(ext) || "mjs".equals(ext)) mime = "application/javascript";
            if ("wasm".equals(ext)) mime = "application/wasm";
            try {
                InputStream stream = getContext().getAssets().open("public" + path);
                return new WebResourceResponse(mime != null ? mime : "application/octet-stream", null, 200, "OK",
                    Collections.singletonMap("Content-Length", Integer.toString(stream.available())), stream);
            } catch (IOException e) {
                return new WebResourceResponse("text/plain", null, 404, "Not Found", Collections.emptyMap(), null);
            }
        }

        private boolean isIncomingDocument(Uri request) {
            Intent intent = getActivity().getIntent();
            Uri document = intent.getData();
            if (!Intent.ACTION_VIEW.equals(intent.getAction()) || document == null || !"content".equals(document.getScheme())
                || (intent.getFlags() & Intent.FLAG_GRANT_READ_URI_PERMISSION) == 0
                || (getContext().getPackageName() + ".fileprovider").equals(document.getAuthority())) return false;
            String allowed = "https://" + bridge.getConfig().getHostname() + Bridge.CAPACITOR_CONTENT_START
                + document.toString().substring("content:/".length());
            return allowed.equals(request.toString());
        }
    }
}
