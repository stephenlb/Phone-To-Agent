// "Phone to Agent Screen": takes pictures of the screen for the Phone to Agent service, and for nothing else.
//
// It is an app of its own so that macOS gives the permission to it, and not to Node.js with every script that runs there.
// The bridge compiles it on this Mac (see ../src/screen-helper.ts) and starts it once for each picture:
//
//   <socket> capture <display>   sends a picture to the socket, if the service is at the other end
//   <socket> allow               asks the user for the permission, and answers only whether it works
import AppKit
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

/// Longest side in pixels, and quality. The first that fits is used. The same limits as in screenshot.ts.
let sizes: [(side: Int, quality: Double)] = [(1920, 0.6), (1600, 0.5), (1280, 0.45), (1024, 0.35), (800, 0.25)]
let maxImageBytes = 300 * 1024

struct Failure: Error { let code: String }

func connectTo(_ path: String) -> Int32? {
  var address = sockaddr_un()
  address.sun_family = sa_family_t(AF_UNIX)
  let bytes = Array(path.utf8CString)
  guard bytes.count <= MemoryLayout.size(ofValue: address.sun_path) else { return nil }
  withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: bytes.map { UInt8(bitPattern: $0) }) }
  let socket = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
  let result = withUnsafePointer(to: &address) {
    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(socket, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
  }
  return result == 0 ? socket : nil
}

/// The process that launchd runs as the service. The label is part of the signed app.
func servicePid() -> pid_t? {
  guard let label = Bundle.main.object(forInfoDictionaryKey: "P2AService") as? String else { return nil }
  let launchctl = Process()
  launchctl.executableURL = URL(fileURLWithPath: "/bin/launchctl")
  launchctl.arguments = ["print", "gui/\(getuid())/\(label)"]
  let pipe = Pipe()
  launchctl.standardOutput = pipe
  launchctl.standardError = FileHandle.nullDevice
  guard (try? launchctl.run()) != nil else { return nil }
  let output = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
  // One tab: the service itself, and not something nested in it.
  return output.split(separator: "\n").first { $0.hasPrefix("\tpid = ") }.flatMap { pid_t($0.dropFirst(7)) }
}

func isService(_ socket: Int32) -> Bool {
  var user = uid_t(), group = gid_t()
  guard getpeereid(socket, &user, &group) == 0, user == getuid() else { return false }
  var pid = pid_t()
  var size = socklen_t(MemoryLayout<pid_t>.size)
  guard getsockopt(socket, SOL_LOCAL, LOCAL_PEERPID, &pid, &size) == 0, pid > 0 else { return false }
  return pid == servicePid()
}

func picture(of wanted: Int) async throws -> [String: Any] {
  let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
  let main = CGMainDisplayID()
  let displays = content.displays.sorted { ($0.displayID == main ? 0 : 1, $0.displayID) < ($1.displayID == main ? 0 : 1, $1.displayID) }
  guard !displays.isEmpty else { throw Failure(code: "no-display") }
  let index = displays.indices.contains(wanted) ? wanted : 0 // it may have been unplugged since
  let filter = SCContentFilter(display: displays[index], excludingWindows: [])
  let configuration = SCStreamConfiguration()
  configuration.width = Int(filter.contentRect.width * CGFloat(filter.pointPixelScale))
  configuration.height = Int(filter.contentRect.height * CGFloat(filter.pointPixelScale))
  let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
  for (side, quality) in sizes {
    let scale = min(1, Double(side) / Double(max(image.width, image.height)))
    let data = NSMutableData()
    guard let output = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { break }
    let options: [CFString: Any] = [
      kCGImageDestinationLossyCompressionQuality: quality,
      kCGImageDestinationImageMaxPixelSize: Int(Double(max(image.width, image.height)) * scale),
    ]
    CGImageDestinationAddImage(output, image, options as CFDictionary)
    guard CGImageDestinationFinalize(output) else { break }
    if data.length <= maxImageBytes {
      return ["image": (data as Data).base64EncodedString(), "display": index, "displays": displays.count]
    }
  }
  throw Failure(code: "failed")
}

func answer(_ socket: Int32, _ arguments: [String]) async -> [String: Any] {
  do {
    if arguments[2] == "allow" {
      guard CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() else { throw Failure(code: "not-allowed") }
      _ = try await picture(of: 0) // whether it works, and nothing about what is on it
      return ["allowed": true]
    }
    guard arguments[2] == "capture", arguments.count == 4, let display = Int(arguments[3]) else { throw Failure(code: "failed") }
    guard isService(socket) else { throw Failure(code: "not-the-service") }
    guard CGPreflightScreenCaptureAccess() else { throw Failure(code: "not-allowed") }
    return try await picture(of: display)
  } catch let failure as Failure {
    return ["error": failure.code]
  } catch {
    return ["error": "failed"]
  }
}

@main
struct ScreenHelper {
  @MainActor static func main() async {
    alarm(30) // never stays behind
    signal(SIGPIPE, SIG_IGN)
    _ = NSApplication.shared // connects to the screen
    let arguments = CommandLine.arguments
    guard arguments.count >= 3, let socket = connectTo(arguments[1]) else { exit(1) }
    let reply = await answer(socket, arguments)
    guard let data = try? JSONSerialization.data(withJSONObject: reply) else { exit(1) }
    try? FileHandle(fileDescriptor: socket, closeOnDealloc: true).write(contentsOf: data)
    exit(0)
  }
}
