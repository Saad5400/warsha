import Capacitor
import GCDWebServer
import WebKit

// A real loopback origin gives WebKit secure storage, module workers and the
// HTTP isolation headers needed by stdin and the debugger. Keep the port stable
// across launches and updates because OPFS and IndexedDB are origin-scoped.
final class WarshaServer {
    static let shared = WarshaServer()
    static let port = 18473
    static let origin = "http://localhost:\(port)"
    private let server = GCDWebServer()

    // The updater records the selected, verified bundle here on install and rollback.
    // Read it per request so the loopback server follows reloads without changing the OPFS origin.
    private static var assetRoot: URL {
        let builtin = Bundle.main.bundleURL.appendingPathComponent("public", isDirectory: true)
        guard let path = UserDefaults.standard.string(forKey: "serverBasePath"), !path.isEmpty,
              let library = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask).first else { return builtin }
        let snapshots = library.appendingPathComponent("NoCloud/ionic_built_snapshots").resolvingSymlinksInPath()
        let candidate = URL(fileURLWithPath: path, isDirectory: true).standardizedFileURL.resolvingSymlinksInPath()
        guard candidate.deletingLastPathComponent().path == snapshots.path,
              FileManager.default.fileExists(atPath: candidate.appendingPathComponent("index.html").path) else { return builtin }
        return candidate
    }

    private init() {
        server.addDefaultHandler(forMethod: "GET", request: GCDWebServerRequest.self) { request in
            let host = request.headers.first { $0.key.lowercased() == "host" }?.value.lowercased()
            guard host == "localhost:\(Self.port)" else {
                return GCDWebServerResponse(statusCode: 403)
            }
            let path = request.path
            guard !path.components(separatedBy: "/").contains("..") else {
                return GCDWebServerResponse(statusCode: 404)
            }
            let ext = (path as NSString).pathExtension
            let webAsset = ext.isEmpty || path == "/index.html" || path == "/privacy.html" || path == "/mobile-build.json"
                || path.hasPrefix("/tutorials/") || (path.hasPrefix("/assets/") && ext != "wasm")
            let root = webAsset ? Self.assetRoot : Bundle.main.bundleURL.appendingPathComponent("public", isDirectory: true)
            var file = root.appendingPathComponent(path).standardizedFileURL.resolvingSymlinksInPath()
            if file.pathExtension.isEmpty { file = root.appendingPathComponent("index.html") }
            guard file.path.hasPrefix(root.path + "/"), FileManager.default.fileExists(atPath: file.path) else {
                return GCDWebServerResponse(statusCode: 404)
            }
            guard let response = GCDWebServerFileResponse(file: file.path, byteRange: request.byteRange) else {
                return GCDWebServerResponse(statusCode: 416)
            }
            let mime = ["js": "application/javascript", "mjs": "application/javascript", "wasm": "application/wasm",
                        "dll": "application/octet-stream", "jar": "application/java-archive"]
            if let type = mime[file.pathExtension] { response.contentType = type }
            response.setValue("same-origin", forAdditionalHeader: "Cross-Origin-Opener-Policy")
            response.setValue("require-corp", forAdditionalHeader: "Cross-Origin-Embedder-Policy")
            response.setValue("camera=(), microphone=(), geolocation=()", forAdditionalHeader: "Permissions-Policy")
            response.setValue("no-store", forAdditionalHeader: "Cache-Control")
            return response
        }
    }

    func start() throws {
        if server.isRunning { return }
        try server.start(options: [GCDWebServerOption_Port: Self.port,
                                   GCDWebServerOption_BindToLocalhost: true,
                                   GCDWebServerOption_AutomaticallySuspendInBackground: false])
    }
}

// WebKit exposes registered message handlers in subframes. Student web previews
// are sandboxed frames and must never invoke a native file or networking plugin.
private final class EditorMessages: NSObject, WKScriptMessageHandler {
    weak var delegate: WKScriptMessageHandler?

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, origin.protocol == "http", origin.host == "localhost",
              origin.port == WarshaServer.port else { return }
        delegate?.userContentController(controller, didReceive: message)
    }
}

final class WarshaViewController: CAPBridgeViewController {
    override func instanceDescriptor() -> InstanceDescriptor {
        let descriptor = super.instanceDescriptor()
        descriptor.serverURL = WarshaServer.origin + "/"
        return descriptor
    }

    override func webView(with frame: CGRect, configuration: WKWebViewConfiguration) -> WKWebView {
        // Loopback serves the bundle. Student code has no need for Capacitor's
        // additional custom-scheme file and network adapters.
        let local = WKWebViewConfiguration()
        local.websiteDataStore = configuration.websiteDataStore
        local.userContentController = configuration.userContentController
        local.preferences = configuration.preferences
        local.defaultWebpagePreferences = configuration.defaultWebpagePreferences
        local.allowsInlineMediaPlayback = configuration.allowsInlineMediaPlayback
        return super.webView(with: frame, configuration: local)
    }

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(DocumentExport())
        guard let view = webView else { return }
        let handler = EditorMessages()
        handler.delegate = view.navigationDelegate as? WKScriptMessageHandler
        let controller = view.configuration.userContentController
        controller.removeScriptMessageHandler(forName: "bridge")
        controller.add(handler, name: "bridge")
    }
}

@objc(DocumentExport)
final class DocumentExport: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate {
    let identifier = "DocumentExport"
    let jsName = "DocumentExport"
    let pluginMethods = [CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise)]
    private var pending: CAPPluginCall?

    @objc func save(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.pending == nil, let presenter = self.bridge?.viewController,
                  presenter.presentedViewController == nil, let path = call.getString("path"),
                  let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else {
                call.reject("File picker unavailable")
                return
            }
            let root = cache.appendingPathComponent("exports", isDirectory: true)
            let file = root.appendingPathComponent(path).standardizedFileURL
            guard file.path.hasPrefix(root.path + "/"), FileManager.default.fileExists(atPath: file.path) else {
                call.reject("Export file is missing")
                return
            }
            self.pending = call
            let picker = UIDocumentPickerViewController(forExporting: [file], asCopy: true)
            picker.delegate = self
            presenter.present(picker, animated: true)
        }
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        pending?.reject("Save canceled", "CANCELED")
        pending = nil
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        pending?.resolve()
        pending = nil
    }
}
