import ExpoModulesCore
import Network
import UIKit

/**
 * The `Adto` Expo module (iOS). Every device read lives in the
 * framework-free files under Shared/ (AdtoDevice, AdtoKeychain,
 * AdtoInstallDates, AdtoPasteTargetView), copied byte for byte from the
 * Flutter SDK (tool/sync_shared.sh); this class maps the module's functions
 * onto them and adds what the Flutter SDK takes from its own plugins (app and
 * device info, connectivity) and the SDK's state files. Android-only reads
 * answer nil. UIKit reads run on the main queue, except the pasteboard read,
 * which waits for the user's answer to the paste alert.
 */
public class AdtoModule: Module {
  public func definition() -> ModuleDefinition {
    Name("Adto")

    AsyncFunction("getDeviceId") { (persist: Bool) -> String? in
      AdtoDevice.deviceId(persist: persist)
    }.runOnQueue(.main)
    AsyncFunction("getInstallDates") { () -> [String: Any] in AdtoDevice.installDates() }
    AsyncFunction("getAttributionToken") { (promise: Promise) in
      AdtoDevice.attributionToken { promise.resolve($0) }
    }
    AsyncFunction("pasteboardHasUrl") { () -> Bool in AdtoDevice.pasteboardHasUrl() }.runOnQueue(.main)
    // On iOS 16+ the read waits for the user to answer the paste alert and
    // blocks its thread: on a background queue, so the app keeps drawing.
    AsyncFunction("readPasteboardUrl") { (promise: Promise) in
      AdtoDevice.readPasteboardUrl { promise.resolve($0) }
    }
    AsyncFunction("clearPasteboard") { () -> Bool in AdtoDevice.clearPasteboard() }.runOnQueue(.main)
    AsyncFunction("pasteboardChangeCount") { () -> Int in AdtoDevice.pasteboardChangeCount() }.runOnQueue(.main)
    AsyncFunction("getUrlSchemes") { () -> [String] in AdtoDevice.urlSchemes() }
    AsyncFunction("getAdReportEndpoints") { () -> [String: String]? in AdtoDevice.adReportEndpoints() }

    // Android only.
    AsyncFunction("getCarrierInfo") { () -> [String: Any]? in nil }
    AsyncFunction("getWebViewUserAgent") { () -> String? in nil }
    AsyncFunction("getMetaReferrer") { (_: String) -> [String: Any]? in nil }
    AsyncFunction("getInstallReferrers") { (_: Double, _: [String]) -> [String: Any]? in nil }
    AsyncFunction("getPackageInstallInfo") { () -> [String: Any]? in nil }
    AsyncFunction("getLaunchInfo") { () -> [String: Any]? in nil }
    AsyncFunction("getDomainVerification") { () -> [String: String]? in nil }

    AsyncFunction("getAppInfo") { () -> [String: Any] in Self.appInfo() }
    AsyncFunction("getDeviceInfo") { () -> [String: Any] in Self.deviceInfo() }.runOnQueue(.main)
    AsyncFunction("getConnectivityType") { (promise: Promise) in Self.connectivityType { promise.resolve($0) } }

    // nil only when there is no such file. One that cannot be read (before the
    // first unlock, an I/O error) rejects: it may hold an opt-out.
    AsyncFunction("readState") { (name: String) throws -> String? in
      guard let url = Self.stateURL(name) else { throw CocoaError(.fileReadUnknown) }
      do {
        // Decoded leniently: a write cut short inside a character still shows
        // the choice it kept.
        return String(decoding: try Data(contentsOf: url), as: UTF8.self)
      } catch CocoaError.fileReadNoSuchFile {
        return nil
      }
    }
    AsyncFunction("writeState") { (name: String, contents: String) -> Bool in
      guard let url = Self.stateURL(name) else { return false }
      do {
        try contents.write(to: url, atomically: true, encoding: .utf8)
        return true
      } catch {
        return false
      }
    }
    AsyncFunction("deleteState") { (name: String) -> Bool in
      guard let url = Self.stateURL(name) else { return false }
      return (try? FileManager.default.removeItem(at: url)) != nil
    }

    Function("randomUUID") { () -> String in UUID().uuidString.lowercased() }

    View(AdtoPasteControlView.self) {
      Events("onPaste")
      Prop("displayMode") { (view: AdtoPasteControlView, value: String?) in view.options["displayMode"] = value }
      Prop("cornerStyle") { (view: AdtoPasteControlView, value: String?) in view.options["cornerStyle"] = value }
      Prop("backgroundColor") { (view: AdtoPasteControlView, value: Double?) in view.options["backgroundColor"] = value.map { Int(Int64($0)) } }
      Prop("foregroundColor") { (view: AdtoPasteControlView, value: Double?) in view.options["foregroundColor"] = value.map { Int(Int64($0)) } }
      OnViewDidUpdateProps { (view: AdtoPasteControlView) in view.rebuild() }
    }
  }

  // MARK: - State files: Application Support/adto, excluded from backup

  private static let stateName = try! NSRegularExpression(pattern: "^\\.adto_[a-z_]+\\.jsonl?$")
  private static var stateDirectory: URL?

  private static func stateURL(_ name: String) -> URL? {
    let range = NSRange(name.startIndex..., in: name)
    guard stateName.firstMatch(in: name, range: range) != nil else { return nil }
    if stateDirectory == nil {
      guard let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { return nil }
      let dir = base.appendingPathComponent("adto", isDirectory: true)
      // Creates the directory and marks it NSURLIsExcludedFromBackupKey.
      _ = AdtoDevice.excludeFromBackup(dir.path)
      stateDirectory = dir
    }
    return stateDirectory?.appendingPathComponent(name)
  }

  // MARK: - What the Flutter SDK reads through package_info_plus and device_info_plus

  private static func appInfo() -> [String: Any] {
    let info = Bundle.main.infoDictionary ?? [:]
    var out: [String: Any] = [:]
    if let id = Bundle.main.bundleIdentifier { out["packageName"] = id }
    if let name = (info["CFBundleDisplayName"] ?? info["CFBundleName"]) as? String { out["appName"] = name }
    if let version = info["CFBundleShortVersionString"] as? String { out["version"] = version }
    if let build = info["CFBundleVersion"] as? String { out["buildNumber"] = build }
    let dates = AdtoDevice.installDates()
    if let installed = dates["documentsCtime"] { out["installTime"] = installed }
    if let updated = dates["executableCtime"] { out["updateTime"] = updated }
    return out
  }

  private static func deviceInfo() -> [String: Any] {
    var system = utsname()
    uname(&system)
    var machine = withUnsafeBytes(of: &system.machine) { raw in
      String(decoding: raw.prefix { $0 != 0 }, as: UTF8.self)
    }
    var physical = true
    #if targetEnvironment(simulator)
    physical = false
    if let simulated = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] { machine = simulated }
    #endif
    return [
      // The hardware identifier (iPhone17,1); the server names it.
      "model": machine,
      "manufacturer": "Apple",
      "kind": UIDevice.current.userInterfaceIdiom == .pad ? "tablet" : "phone",
      "cpuType": "arm64",
      "osVersion": UIDevice.current.systemVersion,
      "isPhysicalDevice": physical,
      // The phone's first language (the app's own, when one is chosen in
      // Settings), which is what a browser sends and the Flutter SDK reads.
      "locale": Locale.preferredLanguages.first ?? "",
    ]
  }

  /// 'wifi' | 'cellular' | 'ethernet' | 'none', from the first path update.
  private static func connectivityType(_ completion: @escaping (String?) -> Void) {
    let monitor = NWPathMonitor()
    let queue = DispatchQueue(label: "app.adto.connectivity")
    var done = false
    monitor.pathUpdateHandler = { path in
      guard !done else { return }
      done = true
      monitor.cancel()
      if path.status != .satisfied {
        completion("none")
      } else if path.usesInterfaceType(.wifi) {
        completion("wifi")
      } else if path.usesInterfaceType(.cellular) {
        completion("cellular")
      } else if path.usesInterfaceType(.wiredEthernet) {
        completion("ethernet")
      } else {
        completion(nil)
      }
    }
    monitor.start(queue: queue)
    queue.asyncAfter(deadline: .now() + 1) {
      guard !done else { return }
      done = true
      monitor.cancel()
      completion(nil)
    }
  }
}

/**
 * The paste button's host view: AdtoPasteTargetView (Shared/) on iOS 16+,
 * nothing below. Props are collected and applied once per update.
 */
final class AdtoPasteControlView: ExpoView {
  let onPaste = EventDispatcher()
  var options: [String: Any] = [:]
  private var target: UIView?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = true
  }

  func rebuild() {
    guard #available(iOS 16.0, *) else { return }
    if let existing = target as? AdtoPasteTargetView {
      existing.apply(options: options)
      return
    }
    let view = AdtoPasteTargetView(frame: bounds, options: options) { [weak self] url in
      self?.onPaste(["url": url])
    }
    view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    addSubview(view)
    target = view
  }
}
