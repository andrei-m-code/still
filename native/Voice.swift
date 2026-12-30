@preconcurrency import AVFoundation
import Speech

/// What is said into the message box, as text: `voice.start`, `voice.stop` and `voice.cancel`, and between them
/// `__still.voice` with all that has been said so far.
///
/// The Mac does it by itself (SpeechAnalyzer, new in macOS 26): no sound leaves it, and only the microphone needs to be
/// allowed. Each language has a model of the system's own, which is there already or fetched once (`voice.fetch`).
/// A hidden copy never opens the microphone: it hears the sound file in STILL_VOICE, or nothing.
@available(macOS 26, *)
@MainActor
final class Voice: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate {
  private static var now: Voice?

  static func answer(_ what: String, lang: String, heard: @escaping (String?) -> Void) async throws -> Any {
    switch what {
    case "voice.start":
      await now?.cancel()
      let asks = !hidden && AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined
      if !hidden, await !AVCaptureDevice.requestAccess(for: .audio) { throw Fail("Still may not use the microphone. Allow it in System Settings › Privacy & Security › Microphone.") }
      let ear = try await Ear(lang)
      guard await ear.here else { return ["fetch": true] }
      // The question took the press that started this: nobody is speaking now.
      if asks { return ["asked": true] }
      try await ear.claim()
      let v = try await Voice(ear, heard)
      now = v
      do { try await v.begin() } catch { await v.cancel(); throw error }
      return [:] as [String: Any]
    case "voice.fetch":
      do { try await Ear(lang).claim() } catch { throw Fail("The language for dictation couldn’t be downloaded.") }
      return true
    case "voice.stop": return ["text": try await now?.stop() ?? ""]
    default: await now?.cancel(); return true
    }
  }

  private let session = AVCaptureSession()
  private let analyzer: SpeechAnalyzer
  private nonisolated let queue = DispatchQueue(label: "app.still.voice")
  private nonisolated let format: AVAudioFormat
  private nonisolated let sound: AsyncStream<AnalyzerInput>.Continuation
  private let input: AsyncStream<AnalyzerInput>
  private nonisolated(unsafe) var converter: AVAudioConverter?  // the queue's alone
  private let ear: Ear
  private let heard: (String?) -> Void
  private var reading: Task<String, Error>?
  private var playing: Task<Void, Error>?
  private var watches: [NSObjectProtocol] = []

  private init(_ ear: Ear, _ heard: @escaping (String?) -> Void) async throws {
    guard let f = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [ear.module]) else { throw Fail("Dictation stopped working. Try again.") }
    (self.ear, self.heard, format) = (ear, heard, f)
    (input, sound) = AsyncStream<AnalyzerInput>.makeStream()
    // The model stays a while, so the next message is heard at once.
    analyzer = SpeechAnalyzer(modules: [ear.module], options: .init(priority: .userInitiated, modelRetention: .lingering))
  }

  /// The microphone opens first: what is said while the model gets ready waits in the stream.
  private func begin() async throws {
    if hidden { try play() } else { try await listen() }
    reading = Task { [ear, heard] in try await ear.read { heard($0) } }
    try await analyzer.start(inputSequence: input)
  }

  private func listen() async throws {
    guard let mic = AVCaptureDevice.default(for: .audio), let from = try? AVCaptureDeviceInput(device: mic), session.canAddInput(from) else { throw Fail("No microphone was found.") }
    let out = AVCaptureAudioDataOutput()
    out.setSampleBufferDelegate(self, queue: queue)
    session.addInput(from)
    session.addOutput(out)
    let ended: @Sendable (Notification) -> Void = { [weak self] _ in Task { @MainActor in self?.lost() } }
    watches = [NotificationCenter.default.addObserver(forName: AVCaptureSession.runtimeErrorNotification, object: session, queue: nil, using: ended),
               NotificationCenter.default.addObserver(forName: AVCaptureDevice.wasDisconnectedNotification, object: mic, queue: nil, using: ended)]
    let s = session
    await withCheckedContinuation { done in queue.async { s.startRunning(); done.resume() } }
    guard s.isRunning else { throw Fail("No microphone was found.") }
  }

  /// Ends it, and gives all that was said.
  private func stop() async throws -> String {
    // The button is let go with the last word still on its way.
    if !hidden { try? await Task.sleep(for: .milliseconds(250)) }
    await close()
    if Voice.now === self { Voice.now = nil }
    try await analyzer.finalizeAndFinishThroughEndOfInput()
    return try await reading?.value ?? ""
  }

  private func cancel() async {
    await close()
    if Voice.now === self { Voice.now = nil }
    reading?.cancel()
    await analyzer.cancelAndFinishNow()
  }

  /// The microphone went away. The page keeps the words it has.
  private func lost() {
    guard Voice.now === self else { return }
    heard(nil)
    Task { await cancel() }
  }

  private func close() async {
    watches.forEach(NotificationCenter.default.removeObserver)
    watches = []
    playing?.cancel()
    let s = session
    await withCheckedContinuation { done in queue.async { if s.isRunning { s.stopRunning() }; done.resume() } }
    sound.finish()
  }

  nonisolated func captureOutput(_ o: AVCaptureOutput, didOutput s: CMSampleBuffer, from c: AVCaptureConnection) {
    let n = CMSampleBufferGetNumSamples(s)
    guard n > 0, let d = CMSampleBufferGetFormatDescription(s), let b = AVAudioPCMBuffer(pcmFormat: AVAudioFormat(cmAudioFormatDescription: d), frameCapacity: AVAudioFrameCount(n)) else { return }
    b.frameLength = AVAudioFrameCount(n)
    if CMSampleBufferCopyPCMDataIntoAudioBufferList(s, at: 0, frameCount: Int32(n), into: b.mutableAudioBufferList) == noErr { take(b) }
  }

  /// Every microphone has a format of its own, and the model wants one.
  private nonisolated func take(_ b: AVAudioPCMBuffer) {
    if converter?.inputFormat != b.format { converter = AVAudioConverter(from: b.format, to: format) }
    let room = AVAudioFrameCount(Double(b.frameLength) * format.sampleRate / b.format.sampleRate) + 64
    guard let converter, let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: room) else { return }
    var given = false
    converter.convert(to: out, error: nil) { _, state in
      state.pointee = given ? .noDataNow : .haveData
      defer { given = true }
      return given ? nil : b
    }
    if out.frameLength > 0 { sound.yield(AnalyzerInput(buffer: out)) }
  }

  private func play() throws {
    guard let path = ProcessInfo.processInfo.environment["STILL_VOICE"] else { throw Fail("No microphone was found.") }
    let f = try AVAudioFile(forReading: URL(fileURLWithPath: path))
    playing = Task {
      while f.framePosition < f.length, let b = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: 2048) {
        try f.read(into: b)
        queue.async { self.take(b) }
        try await Task.sleep(for: .seconds(Double(b.frameLength) / f.processingFormat.sampleRate))
      }
    }
  }
}

/// The recognizer of a language. SpeechTranscriber is the better one, and knows fewer: Russian is DictationTranscriber's.
@available(macOS 26, *)
private enum Ear {
  case speech(SpeechTranscriber), dictation(DictationTranscriber)

  init(_ lang: String) async throws {
    let want = Locale(identifier: lang)
    if let l = await SpeechTranscriber.supportedLocale(equivalentTo: want) {
      self = .speech(SpeechTranscriber(locale: l, transcriptionOptions: [], reportingOptions: [.volatileResults, .fastResults], attributeOptions: []))
    } else if let l = await DictationTranscriber.supportedLocale(equivalentTo: want) {
      self = .dictation(DictationTranscriber(locale: l, preset: .progressiveLongDictation))
    } else { throw Fail("Dictation doesn’t know this language yet.") }
  }

  var module: any LocaleDependentSpeechModule {
    switch self { case .speech(let t): return t; case .dictation(let t): return t }
  }

  /// Whether this Mac has the language, whichever app it was fetched for.
  var here: Bool {
    get async {
      let mine = module.selectedLocales.map { $0.identifier(.bcp47) }
      let all: [Locale]
      switch self { case .speech: all = await SpeechTranscriber.installedLocales; case .dictation: all = await DictationTranscriber.installedLocales }
      return all.contains { mine.contains($0.identifier(.bcp47)) }
    }
  }

  /// An app says which languages it uses, a few at most, before it may: at once for one that is here, else by fetching it.
  func claim() async throws {
    guard await AssetInventory.status(forModules: [module]) != .installed else { return }
    for l in await AssetInventory.reservedLocales where !module.selectedLocales.contains(l) { await AssetInventory.release(reservedLocale: l) }
    try await AssetInventory.assetInstallationRequest(supporting: [module])?.downloadAndInstall()
  }

  /// Passes on what has been said so far each time there is more, and gives all of it at the end. What is certain comes
  /// piece by piece; the words after it may still change.
  @MainActor func read(_ heard: (String) -> Void) async throws -> String {
    var said = ""
    func add(_ text: AttributedString, _ certain: Bool, _ gap: String) {
      let all = said + (said.isEmpty ? "" : gap) + String(text.characters)
      if certain { said = all }
      heard(all.trimmingCharacters(in: .whitespacesAndNewlines))
    }
    switch self {
    case .speech(let t): for try await r in t.results { add(r.text, r.isFinal, "") }
    case .dictation(let t): for try await r in t.results { add(r.text, r.isFinal, String(r.text.characters).first?.isWhitespace == false ? " " : "") }
    }
    return said.trimmingCharacters(in: .whitespacesAndNewlines)
  }
}
