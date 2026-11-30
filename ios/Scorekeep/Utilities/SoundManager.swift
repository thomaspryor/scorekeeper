import AVFoundation

/// Synthesized sound effects. Every sound is generated from tones, so the app ships no audio files.
@MainActor
final class SoundManager {
    static let shared = SoundManager()

    struct Note {
        let frequency: Double
        let start: Double
        let duration: Double
        let volume: Float
        /// Glide to this pitch over the note (a "whoop").
        var endFrequency: Double?
        /// Wobble depth as a fraction of the pitch, at 6 Hz.
        var vibrato: Double = 0
        /// Hold the volume and release at the end, instead of fading from the start.
        var sustain = false
        /// Add overtones so it sounds like a horn rather than a whistle.
        var brassy = false
    }

    static let tickNotes = [Note(frequency: 880, start: 0, duration: 0.12, volume: 0.3)]

    // Rising arpeggio: C5, E5, G5, C6
    static let sortNotes = [
        Note(frequency: 523, start: 0.0, duration: 0.2, volume: 0.15),
        Note(frequency: 659, start: 0.08, duration: 0.2, volume: 0.15),
        Note(frequency: 784, start: 0.16, duration: 0.2, volume: 0.15),
        Note(frequency: 1047, start: 0.24, duration: 0.2, volume: 0.15),
    ]

    // Fanfare C5, E5, G5 (hold), C6, with a shimmer chord on the last note
    static let celebrationNotes = [
        Note(frequency: 523, start: 0, duration: 0.15, volume: 0.2),
        Note(frequency: 659, start: 0.12, duration: 0.15, volume: 0.2),
        Note(frequency: 784, start: 0.24, duration: 0.3, volume: 0.2),
        Note(frequency: 1047, start: 0.5, duration: 0.5, volume: 0.2),
        Note(frequency: 1047, start: 0.5, duration: 0.8, volume: 0.08),
        Note(frequency: 1319, start: 0.5, duration: 0.8, volume: 0.08),
        Note(frequency: 1568, start: 0.5, duration: 0.8, volume: 0.08),
    ]

    // Each place pops in with a quick upward whoop.
    static let revealNotes = [
        Note(frequency: 420, start: 0, duration: 0.16, volume: 0.22, endFrequency: 1100),
        Note(frequency: 1320, start: 0.12, duration: 0.12, volume: 0.12),
    ]

    // Sad trombone for last place: G4, F#4, F4, then a long wobbly E4.
    static let sadTromboneNotes = [
        Note(frequency: 392, start: 0, duration: 0.34, volume: 0.16, sustain: true, brassy: true),
        Note(frequency: 370, start: 0.36, duration: 0.34, volume: 0.16, sustain: true, brassy: true),
        Note(frequency: 349, start: 0.72, duration: 0.34, volume: 0.16, sustain: true, brassy: true),
        Note(frequency: 330, start: 1.08, duration: 1.0, volume: 0.16, vibrato: 0.025, sustain: true, brassy: true),
    ]

    /// Length of the snare roll before the winner is shown.
    static let drumrollDuration = 2.0

    private let sampleRate = 44100.0
    private var engine: AVAudioEngine?
    private var playerNode: AVAudioPlayerNode?
    /// Separate node for the announcer, so a sound effect never cuts a word off.
    private var voiceNode: AVAudioPlayerNode?
    /// Announcer clips by id, cut from Resources/announcer.mp3. Nil until first used;
    /// empty if the file couldn't be read.
    private var announcerClips: [String: AVAudioPCMBuffer]?
    private var format: AVAudioFormat?
    private var isSetUp = false
    private var consecutiveFailures = 0
    private var buffers: [String: AVAudioPCMBuffer] = [:]
    private var observers: [NSObjectProtocol] = []

    private init() {
        // AVAudioSession posts these on a background thread. Deliver them on the main
        // queue: a selector-based observer on this main-actor class trips Swift 6's
        // runtime isolation check and crashes the app (e.g. when AirPods connect).
        let center = NotificationCenter.default
        observers.append(center.addObserver(
            forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
        ) { [weak self] notification in
            let rawType = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            guard rawType.flatMap(AVAudioSession.InterruptionType.init(rawValue:)) == .ended else { return }
            MainActor.assumeIsolated {
                try? AVAudioSession.sharedInstance().setActive(true)
                self?.startEngine()
            }
        })
        // Route changes (headphones, AirPods) and configuration changes stop the engine.
        for name in [AVAudioSession.routeChangeNotification, .AVAudioEngineConfigurationChange] {
            observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.startEngine()
                }
            })
        }
    }

    // MARK: - Setup

    /// .playback plays even with the ring/silent switch on silent: the in-app Sound
    /// button is the control. (.ambient obeyed the switch, so testers heard nothing.)
    /// .mixWithOthers keeps music from other apps playing underneath.
    static let sessionCategory: AVAudioSession.Category = .playback
    static let sessionOptions: AVAudioSession.CategoryOptions = [.mixWithOthers]

    func configureSession() throws {
        try AVAudioSession.sharedInstance().setCategory(Self.sessionCategory, options: Self.sessionOptions)
    }

    private func ensureSetup() {
        guard !isSetUp else { return }

        do {
            try configureSession()
            try AVAudioSession.sharedInstance().setActive(true)
        } catch {
            return
        }

        guard let format = AVAudioFormat(standardFormatWithSampleRate: sampleRate, channels: 1) else { return }
        let engine = AVAudioEngine()
        let playerNode = AVAudioPlayerNode()
        engine.attach(playerNode)
        engine.connect(playerNode, to: engine.mainMixerNode, format: format)
        let voiceNode = AVAudioPlayerNode()
        engine.attach(voiceNode)
        engine.connect(voiceNode, to: engine.mainMixerNode, format: format)
        self.voiceNode = voiceNode

        self.engine = engine
        self.playerNode = playerNode
        self.format = format
        self.isSetUp = true
        startEngine()
    }

    private func startEngine() {
        guard let engine, !engine.isRunning else { return }
        do {
            try engine.start()
            consecutiveFailures = 0
        } catch {
            consecutiveFailures += 1
        }
    }

    // MARK: - Playback

    func playTick() {
        play("tick", Self.tickNotes)
    }

    func playSortSound() {
        play("sort", Self.sortNotes)
    }

    func playCelebration() {
        play("celebration", Self.celebrationNotes)
    }

    func playReveal() {
        play("reveal", Self.revealNotes)
    }

    func playSadTrombone() {
        play("trombone", Self.sadTromboneNotes)
    }

    /// Snare roll that builds for `drumrollDuration` seconds.
    func playDrumroll() {
        play("drumroll") { buffer in
            Self.renderDrumroll(into: &buffer, sampleRate: sampleRate)
        }
    }

    /// The fanfare over a cymbal crash, for the winner reveal.
    func playWinnerFanfare() {
        play("winner") { buffer in
            Self.render(Self.celebrationNotes, into: &buffer, sampleRate: sampleRate)
            Self.renderCrash(into: &buffer, sampleRate: sampleRate, volume: 0.18)
        }
    }

    // MARK: - Announcer clips

    /// True when the recorded announcer can play (the file loaded and audio works).
    var hasAnnouncer: Bool {
        loadAnnouncer()
        return !(announcerClips ?? [:]).isEmpty && consecutiveFailures < 2
    }

    /// Plays one announcer clip and returns when it has finished (or at once if it can't play).
    func playClip(_ id: String) async {
        loadAnnouncer()
        guard consecutiveFailures < 2, let clip = announcerClips?[id] else { return }
        ensureSetup()
        guard let engine, let voiceNode else { return }
        // The phone's voice (reading a name) can leave the session inactive; wake it.
        try? AVAudioSession.sharedInstance().setActive(true)
        if !engine.isRunning {
            startEngine()
            guard engine.isRunning else { return }
        }
        // A stalled engine never reports the clip as played; don't let that freeze the countdown.
        let limit = Double(clip.frameLength) / clip.format.sampleRate + 1
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            let once = ResumeOnce(continuation)
            // Called once the clip has been heard, or when stopVoice() stops the node.
            voiceNode.scheduleBuffer(clip, completionCallbackType: .dataPlayedBack) { _ in
                once.resume()
            }
            if !voiceNode.isPlaying { voiceNode.play() }
            Task {
                try? await Task.sleep(for: .seconds(limit))
                once.resume()
            }
        }
    }

    func stopVoice() {
        voiceNode?.stop()
    }

    private func loadAnnouncer() {
        guard announcerClips == nil else { return }
        announcerClips = [:]
        guard let audioURL = Bundle.main.url(forResource: "announcer", withExtension: "mp3"),
              let indexURL = Bundle.main.url(forResource: "announcer", withExtension: "json"),
              let indexData = try? Data(contentsOf: indexURL),
              let index = try? JSONDecoder().decode([String: [Double]].self, from: indexData),
              let file = try? AVAudioFile(forReading: audioURL),
              let whole = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)),
              (try? file.read(into: whole)) != nil,
              let source = whole.floatChannelData?[0],
              let format = AVAudioFormat(standardFormatWithSampleRate: file.processingFormat.sampleRate, channels: 1)
        else { return }
        let rate = file.processingFormat.sampleRate
        let total = Int(whole.frameLength)
        var clips: [String: AVAudioPCMBuffer] = [:]
        for (id, span) in index where span.count == 2 {
            let start = max(0, Int(span[0] * rate))
            let count = min(total - start, Int((span[1] + 0.03) * rate))
            guard count > 0,
                  let clip = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)),
                  let data = clip.floatChannelData?[0] else { continue }
            clip.frameLength = AVAudioFrameCount(count)
            data.update(from: source + start, count: count)
            clips[id] = clip
        }
        // The engine runs at 44.1 kHz mono; a file in another format would need converting.
        announcerClips = rate == sampleRate ? clips : [:]
    }

    private func play(_ key: String, _ notes: [Note]) {
        play(key) { buffer in Self.render(notes, into: &buffer, sampleRate: sampleRate) }
    }

    /// `render` mixes samples into a zeroed buffer; its length is the longest of the
    /// known sounds, so each sound only fills the part it needs.
    private func play(_ key: String, render: (inout [Float]) -> Void) {
        guard consecutiveFailures < 2 else { return }
        ensureSetup()
        guard let engine, let playerNode else { return }
        if !engine.isRunning {
            startEngine()
            guard engine.isRunning else { return }
        }
        guard let buffer = buffers[key] ?? makeBuffer(render) else { return }
        buffers[key] = buffer
        // .interrupts: a new sound replaces the current one, so rapid ticks
        // during a long press never queue up and lag behind the finger.
        playerNode.scheduleBuffer(buffer, at: nil, options: .interrupts, completionHandler: nil)
        if !playerNode.isPlaying {
            playerNode.play()
        }
    }

    private func makeBuffer(_ render: (inout [Float]) -> Void) -> AVAudioPCMBuffer? {
        guard let format else { return nil }
        var samples: [Float] = []
        render(&samples)
        let frameCount = AVAudioFrameCount(samples.count)
        guard frameCount > 0,
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frameCount),
              let data = buffer.floatChannelData?[0] else { return nil }
        buffer.frameLength = frameCount
        for i in 0..<samples.count { data[i] = max(-1, min(1, samples[i])) }
        return buffer
    }

    /// Grows the buffer with silence so it holds `seconds` of audio.
    private static func ensureLength(_ buffer: inout [Float], _ seconds: Double, sampleRate: Double) {
        let needed = Int(seconds * sampleRate)
        if buffer.count < needed { buffer.append(contentsOf: repeatElement(0, count: needed - buffer.count)) }
    }

    /// Mixes the notes into one buffer so chords sound together.
    static func render(_ notes: [Note], into buffer: inout [Float], sampleRate: Double) {
        ensureLength(&buffer, notes.map { $0.start + $0.duration }.max() ?? 0, sampleRate: sampleRate)
        let total = buffer.count
        for note in notes {
            let startFrame = Int(note.start * sampleRate)
            let frames = Int(note.duration * sampleRate)
            var phase = 0.0
            for i in 0..<frames where startFrame + i < total {
                let t = Double(i) / sampleRate
                let progress = t / note.duration
                let attack = min(1, t / 0.005) // 5 ms fade-in avoids a click
                let shape = note.sustain ? min(1, (note.duration - t) / 0.06) : 1 - progress
                let envelope = Float(attack * shape) * note.volume

                var frequency = note.frequency
                if let end = note.endFrequency { frequency += (end - note.frequency) * progress }
                if note.vibrato > 0 { frequency *= 1 + note.vibrato * sin(2 * .pi * 6 * t) }
                phase += 2 * .pi * frequency / sampleRate

                var wave = sin(phase)
                if note.brassy { wave = (wave + 0.5 * sin(2 * phase) + 0.3 * sin(3 * phase) + 0.15 * sin(4 * phase)) / 1.6 }
                buffer[startFrame + i] += envelope * Float(wave)
            }
        }
    }

    /// Rapid snare strokes (decaying noise bursts) that get louder, ending on an accent.
    static func renderDrumroll(into buffer: inout [Float], sampleRate: Double) {
        let duration = drumrollDuration
        ensureLength(&buffer, duration, sampleRate: sampleRate)
        var generator = SystemRandomNumberGenerator()
        let strokeGap = 1.0 / 22 // strokes per second
        var strokeTime = 0.0
        while strokeTime < duration {
            let crescendo = Float(0.06 + 0.24 * (strokeTime / duration) * (strokeTime / duration))
            let jitter = Double.random(in: -0.004...0.004, using: &generator)
            let start = Int(max(0, strokeTime + jitter) * sampleRate)
            let length = Int(0.045 * sampleRate)
            for i in 0..<length where start + i < buffer.count {
                let t = Double(i) / sampleRate
                let decay = Float(exp(-t / 0.012))
                let noise = Float.random(in: -1...1, using: &generator)
                let body = Float(sin(2 * .pi * 190 * t)) * 0.4 // the drum's shell
                buffer[start + i] += crescendo * decay * (noise + body)
            }
            strokeTime += strokeGap
        }
    }

    /// A cymbal: bright noise with a long fade.
    static func renderCrash(into buffer: inout [Float], sampleRate: Double, volume: Float) {
        let duration = 1.6
        ensureLength(&buffer, duration, sampleRate: sampleRate)
        var generator = SystemRandomNumberGenerator()
        var previous: Float = 0
        for i in 0..<Int(duration * sampleRate) {
            let t = Double(i) / sampleRate
            let noise = Float.random(in: -1...1, using: &generator)
            let bright = noise - previous // differencing removes the low rumble
            previous = noise
            buffer[i] += volume * Float(exp(-t / 0.45)) * bright * 0.6
        }
    }
}


/// Reads the end-of-game countdown aloud with the system voice.
@MainActor
final class Announcer: NSObject {
    static let shared = Announcer()

    private let synthesizer = AVSpeechSynthesizer()
    private var current: ObjectIdentifier?
    private var continuation: CheckedContinuation<Void, Never>?

    private override init() {
        super.init()
        // Speak through the app's .playback session, so the silent switch doesn't mute it
        // (same rule as the sound effects).
        synthesizer.usesApplicationAudioSession = true
        synthesizer.delegate = self
    }

    /// Plays a countdown line: recorded clips, with names in the phone's voice. Without
    /// the recording, the phone's voice reads the whole line.
    func announce(_ parts: [Reveal.VoicePart], fallback: String, excited: Bool = false) async {
        guard SoundManager.shared.hasAnnouncer else {
            await speak(fallback, excited: excited)
            return
        }
        for part in parts {
            if Task.isCancelled { return }
            switch part {
            case .clip(let id): await SoundManager.shared.playClip(id)
            case .speech(let text): await speak(text, excited: excited)
            }
        }
    }

    /// Premium or Enhanced voice if one is installed, else the system default.
    /// Chosen once, so it never changes partway through a game (see VoicePick).
    private lazy var voice: AVSpeechSynthesisVoice? = {
        let installed = AVSpeechSynthesisVoice.speechVoices()
        let candidates = installed.map { voice -> VoicePick.Voice in
            let quality: VoicePick.Voice.Quality = switch voice.quality {
            case .premium: .premium
            case .enhanced: .enhanced
            default: .standard
            }
            return VoicePick.Voice(
                identifier: voice.identifier,
                language: voice.language,
                quality: quality,
                isNovelty: voice.voiceTraits.contains(.isNoveltyVoice) || voice.voiceTraits.contains(.isPersonalVoice)
            )
        }
        let language = AVSpeechSynthesisVoice.currentLanguageCode()
        if let id = VoicePick.choose(candidates, language: language), let chosen = AVSpeechSynthesisVoice(identifier: id) {
            return chosen
        }
        return AVSpeechSynthesisVoice(language: language)
    }()

    /// Returns when the line has been spoken, or after a timeout if the voice never
    /// reports back, so the countdown can't get stuck.
    func speak(_ text: String, excited: Bool = false) async {
        stop()
        try? SoundManager.shared.configureSession()
        try? AVAudioSession.sharedInstance().setActive(true)

        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = voice
        utterance.rate = AVSpeechUtteranceDefaultSpeechRate * (excited ? 1.05 : 1.0)
        utterance.pitchMultiplier = excited ? 1.1 : 1.0
        let id = ObjectIdentifier(utterance)
        current = id

        let words = Double(text.split(separator: " ").count)
        let timeout = 2.5 + words * 0.6
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(timeout))
            self?.finished(id)
        }

        await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                self.continuation = continuation
                synthesizer.speak(utterance)
            }
        } onCancel: {
            Task { @MainActor in Announcer.shared.stop() }
        }
    }

    func stop() {
        SoundManager.shared.stopVoice()
        if synthesizer.isSpeaking { synthesizer.stopSpeaking(at: .immediate) }
        if let current { finished(current) }
    }

    private func finished(_ id: ObjectIdentifier) {
        guard id == current else { return }
        current = nil
        continuation?.resume()
        continuation = nil
    }
}

extension Announcer: AVSpeechSynthesizerDelegate {
    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        let id = ObjectIdentifier(utterance)
        Task { @MainActor in self.finished(id) }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        let id = ObjectIdentifier(utterance)
        Task { @MainActor in self.finished(id) }
    }
}

/// Resumes a continuation exactly once, whichever caller gets there first (the audio
/// thread's completion handler or a timeout).
private final class ResumeOnce: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<Void, Never>?

    init(_ continuation: CheckedContinuation<Void, Never>) {
        self.continuation = continuation
    }

    func resume() {
        lock.lock()
        let pending = continuation
        continuation = nil
        lock.unlock()
        pending?.resume()
    }
}
