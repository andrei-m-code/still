import CryptoKit
import Foundation
import Network

/// Signing in to Still Cloud through the browser, where a password manager, Google and the way to a new account are.
///
/// Still opens Still Cloud's page with a state and the hash of a secret of its own, and listens on a port only this
/// Mac reaches. Once the person agrees there, the browser brings back a code, good once and for a minute, which
/// Still Cloud takes only together with the secret. `desktop/browser.go` does the same.
final class BrowserSignIn {
  /// How long the browser may take.
  private static let patience: TimeInterval = 600

  private let state = BrowserSignIn.random(), verifier = BrowserSignIn.random()
  private let cloud: URL, device: String
  private var listener: NWListener?
  private var over = false
  /// Takes the code to Still Cloud, and says whether it was taken.
  private let trade: (_ code: String, _ verifier: String, _ done: @escaping (Bool) -> Void) -> Void
  private let fail: (String) -> Void

  init(cloud: URL, device: String, trade: @escaping (String, String, @escaping (Bool) -> Void) -> Void, fail: @escaping (String) -> Void) {
    (self.cloud, self.device, self.trade, self.fail) = (cloud, device, trade, fail)
  }

  /// Listens, and gives the page to open.
  func start(open: @escaping (URL) -> Void) {
    let p = NWParameters.tcp
    p.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
    guard let l = try? NWListener(using: p) else { stop("Still can’t listen for the browser’s answer."); return }
    listener = l
    l.stateUpdateHandler = { [weak self, weak l] s in
      guard let self, !self.over else { return }
      switch s {
      case .ready:
        guard let port = l?.port?.rawValue, let page = self.page(port) else { self.stop("Still can’t listen for the browser’s answer."); return }
        open(page)
      case .failed: self.stop("Still can’t listen for the browser’s answer.")
      default: break
      }
    }
    l.newConnectionHandler = { [weak self] c in
      c.start(queue: .main)
      self?.read(c, Data())
    }
    l.start(queue: .main)
    DispatchQueue.main.asyncAfter(deadline: .now() + BrowserSignIn.patience) { [weak self] in self?.stop("The browser didn’t answer. Try again.") }
  }

  /// Ends the wait. An empty reason says that the person called it off.
  func stop(_ why: String) {
    guard !over else { return }
    end()
    fail(why)
  }

  private func end() {
    over = true
    listener?.cancel()
    listener = nil
  }

  private func page(_ port: UInt16) -> URL? {
    var u = URLComponents(url: cloud.appendingPathComponent("signin/app"), resolvingAgainstBaseURL: false)
    let proof = BrowserSignIn.text(Data(SHA256.hash(data: Data(verifier.utf8))))
    let ask = [("challenge", proof), ("state", state), ("device", device), ("port", String(port))]
    // A plus sign means a space to the other side, and URLComponents leaves it as it is.
    u?.percentEncodedQuery = ask.map { "\($0)=\($1.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "")" }.joined(separator: "&")
    return u?.url
  }

  /// Reads a request's first line. Whatever isn't the answer to this very sign-in is turned away, and the wait goes on.
  private func read(_ c: NWConnection, _ had: Data) {
    c.receive(minimumIncompleteLength: 1, maximumLength: 8192) { [weak self] more, _, ended, err in
      guard let self, !self.over else { c.cancel(); return }
      let d = had + (more ?? Data())
      guard let eol = d.range(of: Data("\r\n".utf8)) else {
        if ended || err != nil || d.count > 8192 { c.cancel() } else { self.read(c, d) }
        return
      }
      let line = String(decoding: d[..<eol.lowerBound], as: UTF8.self).split(separator: " ")
      let u = line.count == 3 && line[0] == "GET" ? URLComponents(string: String(line[1])) : nil
      let said = { (name: String) in u?.queryItems?.first { $0.name == name }?.value ?? "" }
      guard u?.path == "/signin", said("state") == self.state, !said("code").isEmpty else { self.answer(c, "404 Not Found", "Not found."); return }
      self.end()  // one answer
      self.trade(said("code"), self.verifier) { ok in
        if ok { self.answer(c, "303 See Other", "", to: self.cloud.absoluteString + "/done?what=signin") }
        else { self.answer(c, "200 OK", "That didn’t work. Go back to Still and press Sign In again.") }
      }
    }
  }

  private func answer(_ c: NWConnection, _ status: String, _ text: String, to: String? = nil) {
    let head = ["HTTP/1.1 \(status)", "Content-Type: text/plain; charset=utf-8", "Content-Length: \(text.utf8.count)", "Cache-Control: no-store", "Connection: close"]
      + (to.map { ["Location: \($0)"] } ?? [])
    c.send(content: Data((head.joined(separator: "\r\n") + "\r\n\r\n" + text).utf8), completion: .contentProcessed { _ in c.cancel() })
  }

  private static func random() -> String { text(SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }) }
  private static func text(_ d: Data) -> String {
    d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
  }
}
