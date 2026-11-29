import SwiftUI

/// End of game: counts down from last place to the winner, reading each place aloud,
/// then shows the winner with the final standings and confetti.
struct CelebrationView: View {
    let celebration: Celebration
    let onBack: () -> Void
    let onRematch: () -> Void
    let onNewGame: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver

    /// Players whose place has been announced.
    @State private var revealed: Set<String> = []
    @State private var caption = Reveal.intro
    @State private var drumrolling = false
    @State private var finished: Bool
    @State private var revealTask: Task<Void, Never>?

    init(celebration: Celebration, onBack: @escaping () -> Void, onRematch: @escaping () -> Void, onNewGame: @escaping () -> Void) {
        self.celebration = celebration
        self.onBack = onBack
        self.onRematch = onRematch
        self.onNewGame = onNewGame
        _finished = State(initialValue: !celebration.reveal)
    }

    private var standings: GameLogic.Standings { celebration.standings }
    private var winnerColor: String { standings.winners[0].color }
    private var textColor: Color { finished ? ColorPalette.textColor(for: winnerColor) : .white }

    private var winnerName: String {
        standings.winners.map { name(for: $0) }.joined(separator: " & ")
    }

    private func name(for player: Player) -> String {
        celebration.names[player.id] ?? "Player"
    }

    /// Finishing place per player; tied players share one.
    private var places: [String: Int] {
        var places: [String: Int] = [:]
        for step in celebration.steps { for id in step.playerIds { places[id] = step.place } }
        return places
    }

    var body: some View {
        ZStack {
            (finished ? ColorPalette.color(from: winnerColor) : Color.black)
                .ignoresSafeArea()

            if finished && !reduceMotion {
                // Screenshot demo: keep it falling so a slow simulator still
                // captures confetti mid-air (screenshots.sh checks it moves).
                ConfettiView(loops: DemoScenario.current == .celebration)
                    .ignoresSafeArea()
                    .allowsHitTesting(false)
            }

            ScrollView {
                VStack(spacing: 8) {
                    if finished {
                        winnerHeader
                    } else {
                        countdownHeader
                    }

                    VStack(spacing: 6) {
                        let places = places
                        ForEach(standings.ranked) { player in
                            row(for: player, place: places[player.id] ?? 1)
                        }
                    }
                    .padding(.top, 16)

                    if finished {
                        HStack(spacing: 10) {
                            celebrationButton("Back", action: onBack)
                            celebrationButton("Rematch", action: onRematch)
                            celebrationButton("New Game", action: onNewGame)
                        }
                        .padding(.top, 24)
                        .padding(.bottom, 32)
                    } else {
                        celebrationButton("Skip", action: skip)
                            .frame(maxWidth: 160)
                            .padding(.top, 24)
                            .padding(.bottom, 32)
                            .accessibilityHint("Shows the winner now")
                    }
                }
                .padding(.horizontal, 24)
                .frame(maxWidth: 520)
                .frame(maxWidth: .infinity)
            }
        }
        .foregroundStyle(textColor)
        .onAppear {
            guard !finished, revealTask == nil else { return }
            revealTask = Task { await runCountdown() }
        }
        .onDisappear {
            revealTask?.cancel()
            Announcer.shared.stop()
        }
    }

    // MARK: - Headers

    private var winnerHeader: some View {
        VStack(spacing: 8) {
            Text("🏆")
                .font(.system(size: 80))
                .padding(.top, 40)
                .accessibilityHidden(true)

            Text(winnerName)
                .font(.system(size: 34, weight: .heavy))
                .textCase(.uppercase)
                .multilineTextAlignment(.center)
                .lineLimit(3)
                .minimumScaleFactor(0.5)

            Text(standings.winners.count > 1 ? "Tied!" : "Wins!")
                .font(.system(size: 22, weight: .bold))
                .opacity(0.8)

            Text("\(standings.winningScore)")
                .font(.system(size: 56, weight: .heavy, design: .rounded))
                .monospacedDigit()
                .accessibilityLabel("with \(standings.winningScore) points")
        }
        .transition(reduceMotion ? .opacity : .scale(scale: 0.6).combined(with: .opacity))
    }

    private var countdownHeader: some View {
        VStack(spacing: 12) {
            Text(drumrolling ? "🥁" : "🎤")
                .font(.system(size: 72))
                .scaleEffect(drumrolling && !reduceMotion ? 1.15 : 1)
                .animation(drumrolling && !reduceMotion ? .easeInOut(duration: 0.12).repeatForever() : .default, value: drumrolling)
                .padding(.top, 40)
                .accessibilityHidden(true)

            Text(caption)
                .id(caption)
                .font(.system(size: 26, weight: .heavy))
                .multilineTextAlignment(.center)
                .minimumScaleFactor(0.6)
                .frame(minHeight: 110)
                .transition(.opacity)
                .accessibilityAddTraits(.updatesFrequently)
        }
    }

    // MARK: - Standings

    @ViewBuilder
    private func row(for player: Player, place: Int) -> some View {
        let shown = finished || revealed.contains(player.id)
        let isWinnerRow = place == 1
        let background: Color = finished
            ? textColor.opacity(isWinnerRow ? 0.15 : 0.08)
            : shown ? ColorPalette.color(from: player.color) : Color.white.opacity(0.08)
        let foreground: Color = finished || !shown ? textColor : ColorPalette.textColor(for: player.color)

        HStack {
            Text("\(place).")
                .frame(width: 34, alignment: .leading)
                .opacity(0.7)
            Text(shown ? name(for: player) : "?")
                .textCase(.uppercase)
                .lineLimit(1)
                .opacity(shown ? 1 : 0.4)
            Spacer()
            Text(shown ? "\(player.score)" : "")
                .monospacedDigit()
        }
        .font(.system(size: finished ? 18 : 20, weight: .bold))
        .foregroundStyle(foreground)
        .padding(.horizontal, 16)
        .padding(.vertical, finished ? 10 : 14)
        .background(background)
        .clipShape(RoundedRectangle(cornerRadius: 10))
        .scaleEffect(shown || reduceMotion ? 1 : 0.94)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(shown ? "\(place). \(name(for: player)), \(player.score)" : "\(place). Not revealed yet")
    }

    // MARK: - Countdown

    private func runCountdown() async {
        await say(Reveal.intro, minimum: 1.5)
        for step in celebration.steps {
            guard !Task.isCancelled else { return }
            switch step.kind {
            case .place:
                withAnimation(reduceMotion ? .default : .spring(response: 0.45, dampingFraction: 0.55)) {
                    revealed.formUnion(step.playerIds)
                    caption = step.caption
                }
                if celebration.haptics { HapticManager.medium() }
                if celebration.sound { SoundManager.shared.playReveal() }
                await pause(0.35)
                await say(step.speech, minimum: 1.6)
                if step.isLast && celebration.sound {
                    SoundManager.shared.playSadTrombone()
                    await pause(2.1)
                }
                await pause(0.5)
            case .drumroll:
                withAnimation { caption = step.caption }
                drumrolling = true
                await say(step.speech, minimum: 1.0)
                if celebration.sound { SoundManager.shared.playDrumroll() }
                await pause(celebration.sound ? SoundManager.drumrollDuration : 1.2)
            case .winner:
                guard !Task.isCancelled else { return }
                finish(announcing: step)
            }
        }
    }

    /// Reads a line aloud (or hands it to VoiceOver), taking at least `minimum` seconds.
    private func say(_ text: String, minimum: Double, excited: Bool = false) async {
        let start = ContinuousClock.now
        if voiceOver {
            // The countdown voice would talk over VoiceOver; let VoiceOver read it.
            AccessibilityNotification.Announcement(text).post()
            await pause(1.0 + Double(text.split(separator: " ").count) * 0.35)
        } else if celebration.sound {
            await Announcer.shared.speak(text, excited: excited)
        }
        let remaining = Duration.seconds(minimum) - (ContinuousClock.now - start)
        if remaining > .zero { try? await Task.sleep(for: remaining) }
    }

    private func pause(_ seconds: Double) async {
        try? await Task.sleep(for: .seconds(seconds))
    }

    private func skip() {
        revealTask?.cancel()
        Announcer.shared.stop()
        finish(announcing: nil)
    }

    private func finish(announcing winner: Reveal.Step?) {
        guard !finished else { return }
        withAnimation(reduceMotion ? .easeInOut(duration: 0.3) : .spring(response: 0.6, dampingFraction: 0.7)) {
            finished = true
            drumrolling = false
        }
        if celebration.haptics { HapticManager.success() }
        if celebration.sound { SoundManager.shared.playWinnerFanfare() }
        guard let winner, celebration.sound || voiceOver else { return }
        revealTask = Task {
            await pause(1.1) // let the fanfare land first
            guard !Task.isCancelled else { return }
            await say(winner.speech, minimum: 0, excited: true)
        }
    }

    private func celebrationButton(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.system(size: 16, weight: .bold))
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                .frame(maxWidth: .infinity, minHeight: 50)
                .background(textColor.opacity(0.15))
                .clipShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(.plain)
    }
}

/// Three seconds of falling confetti, driven by SwiftUI animations.
private struct ConfettiView: View {
    var loops = false

    private struct Piece: Identifiable {
        let id: Int
        let x: Double       // 0...1 across the width
        let startY: Double  // fraction of the height; negative starts above the screen
        let endY: Double    // fraction of the height; past 1 ends below the screen
        let drift: Double   // sideways travel in points
        let width: Double
        let height: Double
        let color: Color
        let rotation: Double
        let spin: Double    // degrees turned while falling
    }

    private static let colors = ["#FF4136", "#FF851B", "#FFDC00", "#2ECC40", "#0074D9", "#F012BE", "#B10DC9", "#01FF70"]
        .map { ColorPalette.color(from: $0) }
    private static let duration = 3.0

    @State private var pieces: [Piece] = (0..<80).map { i in
        Piece(
            id: i,
            x: .random(in: 0...1),
            startY: .random(in: -0.4...0.35),
            endY: .random(in: 1.05...1.6),
            drift: .random(in: -120...120),
            width: .random(in: 4...12),
            height: .random(in: 3...9),
            color: ConfettiView.colors.randomElement()!,
            rotation: .random(in: 0...360),
            spin: .random(in: -900...900)
        )
    }
    @State private var falling = false
    @State private var faded = false

    var body: some View {
        GeometryReader { geo in
            ZStack {
                ForEach(pieces) { piece in
                    Rectangle()
                        .fill(piece.color)
                        .frame(width: piece.width, height: piece.height)
                        .rotationEffect(.degrees(piece.rotation + (falling ? piece.spin : 0)))
                        .position(
                            x: piece.x * geo.size.width + (falling ? piece.drift : 0),
                            y: (falling ? piece.endY : piece.startY) * geo.size.height
                        )
                }
            }
            .opacity(faded ? 0 : 1)
        }
        .onAppear {
            // easeIn reads as gravity: slow at the top, faster as pieces fall.
            if loops {
                withAnimation(.easeIn(duration: Self.duration).repeatForever(autoreverses: false)) { falling = true }
                return
            }
            withAnimation(.easeIn(duration: Self.duration)) { falling = true }
            withAnimation(.linear(duration: 0.6).delay(Self.duration - 0.6)) { faded = true }
        }
    }
}
