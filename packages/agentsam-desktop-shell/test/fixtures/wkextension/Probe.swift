import AppKit
import WebKit
@main struct Probe {
  @MainActor static func main() async {
    do {
      _ = NSApplication.shared
      let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
      let ext = try await WKWebExtension(resourceBaseURL: directory)
      let context = WKWebExtensionContext(for: ext)
      let controller = WKWebExtensionController(configuration: .nonPersistent())
      try controller.load(context)
      print("EXTENSION_LOADED errors=\(ext.errors.count) contextErrors=\(context.errors.count)")
      guard let configuration = context.webViewConfiguration else { print("NO_EXTENSION_CONFIGURATION"); exit(2) }
      let view = WKWebView(frame: NSRect(x: 0,y: 0,width: 320,height: 240), configuration: configuration)
      view.load(URLRequest(url: context.baseURL.appendingPathComponent("popup.html")))
      for _ in 0..<30 {
        try await Task.sleep(for: .milliseconds(300))
        if let marker = try? await view.evaluateJavaScript("document.body?.dataset.probe") as? String, marker == "executed" {
          print("EXTENSION_PAGE_SCRIPT_EXECUTED")
          exit(0)
        }
      }
      print("EXTENSION_PAGE_SCRIPT_NOT_OBSERVED")
      exit(3)
    } catch { print("FAILED: \(error)"); exit(1) }
  }
}
