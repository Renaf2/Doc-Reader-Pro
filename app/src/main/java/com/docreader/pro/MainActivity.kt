package com.docreader.pro

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.MimeTypeMap
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.IntentCompat
import androidx.core.view.WindowCompat
import androidx.documentfile.provider.DocumentFile
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors

/**
 * Coque native très fine : tout le lecteur (PDF, Word, Excel, PowerPoint…) est dans le moteur web
 * embarqué dans assets/www et tourne 100 % hors-ligne. Cette activité :
 *  - sert les fichiers du moteur via WebViewAssetLoader (https://appassets.androidplatform.net),
 *  - fournit le sélecteur de fichiers / dossiers du système (SAF),
 *  - reçoit les fichiers envoyés par d'autres applications (« Ouvrir avec »),
 *  - n'a AUCUNE permission réseau.
 */
class MainActivity : AppCompatActivity() {

    private lateinit var web: WebView
    private lateinit var incomingDir: File
    private val io = Executors.newSingleThreadExecutor()
    private val ui = Handler(Looper.getMainLooper())

    private var pageReady = false
    private var pendingIncoming: String? = null
    private var fileCallback: ValueCallback<Array<Uri>>? = null

    private val pickFiles =
        registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
            fileCallback?.onReceiveValue(uris.toTypedArray())
            fileCallback = null
        }

    private val pickTree =
        registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
            if (uri == null) callJs("window.__host && window.__host.folder('')") else listFolder(uri)
        }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, true)

        incomingDir = File(cacheDir, "incoming")
        clearDir(incomingDir)
        incomingDir.mkdirs()

        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/app/", WwwHandler(this))
            .addPathHandler("/incoming/", WebViewAssetLoader.InternalStoragePathHandler(this, incomingDir))
            .build()

        web = WebView(this)
        setContentView(web)
        web.setBackgroundColor(getColor(R.color.app_bg))

        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true          // IndexedDB / localStorage
            allowFileAccess = false
            allowContentAccess = false
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            textZoom = 100
            cacheMode = WebSettings.LOAD_DEFAULT
            mediaPlaybackRequiresUserGesture = true
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
            WebSettingsCompat.setAlgorithmicDarkeningAllowed(web.settings, false)
        }
        WebView.setWebContentsDebuggingEnabled(false)

        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                loader.shouldInterceptRequest(request.url)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                // Jamais de navigation hors de l'application.
                return request.url.host != WebViewAssetLoader.DEFAULT_DOMAIN
            }

            override fun onPageFinished(view: WebView, url: String) {
                pageReady = true
                pendingIncoming?.let { deliver(it) }
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView,
                filePathCallback: ValueCallback<Array<Uri>>,
                fileChooserParams: FileChooserParams,
            ): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = filePathCallback
                try {
                    pickFiles.launch(arrayOf("*/*"))
                } catch (e: ActivityNotFoundException) {
                    fileCallback = null
                    filePathCallback.onReceiveValue(null)
                }
                return true
            }
        }
        web.addJavascriptInterface(Host(), "AndroidHost")

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                web.evaluateJavascript("(window.__onBack ? window.__onBack() : false)") { result ->
                    if (result != "true") finish()
                }
            }
        })

        handleIntent(intent)
        web.loadUrl("https://appassets.androidplatform.net/app/index.html")
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent)
    }

    override fun onPause() {
        web.onPause()
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        web.onResume()
    }

    override fun onDestroy() {
        web.removeJavascriptInterface("AndroidHost")
        web.destroy()
        io.shutdown()
        super.onDestroy()
    }

    // ------------------------------------------------------------------ pont JavaScript

    private inner class Host {
        @JavascriptInterface
        fun pickFolder() {
            ui.post {
                try {
                    pickTree.launch(null)
                } catch (e: ActivityNotFoundException) {
                    callJs("window.__host && window.__host.folder('')")
                }
            }
        }

        @JavascriptInterface
        fun stage(uri: String, id: String) {
            io.execute {
                try {
                    val staged = stageUri(Uri.parse(uri), null)
                    callJs(
                        "window.__host.staged(${JSONObject.quote(id)}, ${JSONObject.quote(staged.url)}, ${JSONObject.quote(staged.name)})"
                    )
                } catch (e: Exception) {
                    callJs("window.__host.stageFailed(${JSONObject.quote(id)}, ${JSONObject.quote(e.message ?: "Erreur")})")
                }
            }
        }

        @JavascriptInterface
        fun openExternal(url: String) {
            ui.post {
                try {
                    val u = Uri.parse(url)
                    val scheme = u.scheme?.lowercase()
                    if (scheme == "http" || scheme == "https" || scheme == "mailto" || scheme == "tel") {
                        startActivity(Intent(Intent.ACTION_VIEW, u).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    }
                } catch (e: ActivityNotFoundException) {
                    // aucune application pour ouvrir ce lien
                }
            }
        }

        @JavascriptInterface
        fun keepScreenOn(on: Boolean) {
            ui.post {
                if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
        }

        @JavascriptInterface
        fun setBars(color: String, dark: Boolean) {
            ui.post {
                try {
                    val c = Color.parseColor(color)
                    window.statusBarColor = c
                    window.navigationBarColor = c
                    web.setBackgroundColor(c)
                    val controller = WindowCompat.getInsetsController(window, window.decorView)
                    controller.isAppearanceLightStatusBars = !dark
                    controller.isAppearanceLightNavigationBars = !dark
                } catch (e: IllegalArgumentException) {
                    // couleur invalide : on ignore
                }
            }
        }

        @JavascriptInterface
        fun takePending(): String {
            val p = pendingIncoming ?: ""
            pendingIncoming = null
            return p
        }

        @JavascriptInterface
        fun version(): String =
            try {
                packageManager.getPackageInfo(packageName, 0).versionName ?: "1.0.0"
            } catch (e: Exception) {
                "1.0.0"
            }
    }

    // ------------------------------------------------------------------ fichiers entrants

    private data class Staged(val url: String, val name: String)

    private fun handleIntent(incoming: Intent?) {
        val received = incoming ?: return
        val uri: Uri? = when (received.action) {
            Intent.ACTION_VIEW -> received.data
            Intent.ACTION_SEND -> IntentCompat.getParcelableExtra(received, Intent.EXTRA_STREAM, Uri::class.java)
            else -> null
        }
        if (uri == null) return
        val mime = received.type
        io.execute {
            try {
                val staged = stageUri(uri, mime)
                val json = JSONObject().put("url", staged.url).put("name", staged.name).toString()
                ui.post { deliver(json) }
            } catch (e: Exception) {
                // fichier illisible : rien à faire
            }
        }
    }

    private fun deliver(json: String) {
        if (pageReady) {
            pendingIncoming = null
            callJs("window.__host && window.__host.incoming(${JSONObject.quote(json)})")
        } else {
            pendingIncoming = json
        }
    }

    /** Copie le contenu d'un URI dans le cache privé et renvoie l'adresse servie au moteur web. */
    private fun stageUri(uri: Uri, mimeHint: String?): Staged {
        var name = queryName(uri) ?: uri.lastPathSegment?.substringAfterLast('/') ?: "document"
        name = name.replace(Regex("[\\\\/:*?\"<>|\\u0000-\\u001f]"), "_").ifBlank { "document" }
        if (!name.contains('.')) {
            val mime = mimeHint ?: contentResolver.getType(uri)
            val ext = mime?.let { MimeTypeMap.getSingleton().getExtensionFromMimeType(it) }
            if (ext != null) name = "$name.$ext"
        }
        val dir = File(incomingDir, UUID.randomUUID().toString())
        dir.mkdirs()
        val out = File(dir, name)
        contentResolver.openInputStream(uri)?.use { input ->
            out.outputStream().use { output -> input.copyTo(output, 64 * 1024) }
        } ?: throw IllegalStateException("Fichier illisible")
        val url = "https://appassets.androidplatform.net/incoming/${dir.name}/${Uri.encode(name)}"
        return Staged(url, name)
    }

    private fun queryName(uri: Uri): String? =
        try {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst()) c.getString(0) else null
            }
        } catch (e: Exception) {
            null
        }

    // ------------------------------------------------------------------ dossiers

    private val supported = setOf(
        "pdf", "docx", "doc", "xlsx", "xlsm", "xls", "csv", "tsv", "pptx", "txt", "md", "markdown", "log", "json",
    )

    private fun listFolder(tree: Uri) {
        io.execute {
            val result = JSONArray()
            try {
                val root = DocumentFile.fromTreeUri(this, tree)
                if (root != null) walk(root, "", 0, result)
            } catch (e: Exception) {
                // on renvoie ce qu'on a pu lire
            }
            callJs("window.__host && window.__host.folder(${JSONObject.quote(result.toString())})")
        }
    }

    private fun walk(dir: DocumentFile, prefix: String, depth: Int, out: JSONArray) {
        if (depth > 8 || out.length() >= 5000) return
        for (f in dir.listFiles()) {
            val name = f.name ?: continue
            if (f.isDirectory) {
                walk(f, "$prefix$name/", depth + 1, out)
            } else if (name.substringAfterLast('.', "").lowercase() in supported) {
                out.put(
                    JSONObject()
                        .put("path", "$prefix$name")
                        .put("name", name)
                        .put("size", f.length())
                        .put("mtime", f.lastModified())
                        .put("uri", f.uri.toString())
                )
            }
            if (out.length() >= 5000) return
        }
    }

    // ------------------------------------------------------------------ utilitaires

    private fun callJs(js: String) {
        ui.post { if (::web.isInitialized) web.evaluateJavascript(js, null) }
    }

    private fun clearDir(dir: File) {
        dir.listFiles()?.forEach { if (it.isDirectory) clearDir(it); it.delete() }
    }
}

/** Sert les fichiers du dossier assets/www avec des types MIME explicites (indispensable pour les modules JS). */
private class WwwHandler(private val context: Context) : WebViewAssetLoader.PathHandler {
    override fun handle(path: String): WebResourceResponse? {
        val rel = path.trimStart('/').ifEmpty { "index.html" }
        if (rel.contains("..")) return null
        return try {
            val stream = context.assets.open("www/$rel")
            val ext = rel.substringAfterLast('.', "").lowercase()
            val mime = MIME[ext] ?: "application/octet-stream"
            val textual = mime.startsWith("text/") || mime == "application/javascript" || mime == "application/json" ||
                mime == "image/svg+xml" || mime == "application/manifest+json"
            WebResourceResponse(
                mime,
                if (textual) "utf-8" else null,
                200,
                "OK",
                mapOf("Cache-Control" to "no-cache"),
                stream,
            )
        } catch (e: java.io.IOException) {
            null
        }
    }

    private companion object {
        val MIME = mapOf(
            "html" to "text/html",
            "js" to "application/javascript",
            "mjs" to "application/javascript",
            "css" to "text/css",
            "json" to "application/json",
            "webmanifest" to "application/manifest+json",
            "svg" to "image/svg+xml",
            "png" to "image/png",
            "jpg" to "image/jpeg",
            "wasm" to "application/wasm",
            "ttf" to "font/ttf",
            "woff2" to "font/woff2",
            "pfb" to "application/octet-stream",
            "bcmap" to "application/octet-stream",
            "icc" to "application/octet-stream",
        )
    }
}
