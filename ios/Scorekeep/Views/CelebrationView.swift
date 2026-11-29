import SwiftUI

/// End of game: counts down from last place to the winner, with an announcer reading each
/// place, then the winner's color floods the screen with confetti. Both phases share one
/// layout (header slot, rows, buttons) so the reveal reads as one screen changing.
struct CelebrationView: View {
    let celebration: Celebration
    let onBack: () -> Void
    let onRematch: () -> Void
    let onNewGame: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver

    /// Players whose place has been announced.
    @State private var revealed: Set<String> = []
    /// Rows briefly lit in their player's color as they're revealed.
    @State private var flashing: Set<String> = []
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

    private static let countdownBackground = ColorPalette.color(from: "#111111")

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
            Self.countdownBackground.ignoresSafeArea()
            flood.ignoresSafeArea()

            if finished && !reduceMotion {
                // Screenshot demo: keep it falling so a slow simulator still
                // captures confetti mid-air (screenshots.sh checks it moves).
                ConfettiView(loops: DemoScenario.current == .celebration)
                    .ignoresSafeArea()
                    .allowsHitTesting(false)
            }

            ScrollView {
                VStack(spacing: 8) {
                    // Both headers take the same space, so nothing below moves at the reveal.
                    ZStack(alignment: .top) {
                        winnerHeader
                            .opacity(finished ? 1 : 0)
                            .scaleEffect(finished || reduceMotion ? 1 : 0.6)
                            .accessibilityHidden(!finished)
                        // Removed (not hidden) once finished: the drum's endless shake
                        // must stop, or the app never goes idle (the UI test waits on that).
                        if !finished {
                            countdownHeader
                                .transition(.opacity)
                        }
                    }

                    VStack(spacing: 6) {
                        let places = places
                        ForEach(standings.ranked) { player in
                            row(for: player, place: places[player.id] ?? 1)
                        }
                    }
                    .padding(.top, 16)

                    ZStack {
                        HStack(spacing: 10) {
                            celebrationButton("Back", action: onBack)
                            celebrationButton("Rematch", action: onRematch)
                            celebrationButton("New Game", action: onNewGame)
                        }
                        .opacity(finished ? 1 : 0)
                        .allowsHitTesting(finished)
                        .accessibilityHidden(!finished)

                        if !finished {
                            celebrationButton("Skip", action: skip)
                                .accessibilityHint("Shows the winner now")
                        }
                    }
                    .padding(.top, 24)
                    .padding(.bottom, 32)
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

    /// The winner's color, growing from the drum (where the trophy appears) to fill the screen.
    private var flood: some View {
        GeometryReader { geo in
            let diameter = 2.5 * max(geo.size.width, geo.size.height)
            Circle()
                .fill(ColorPalette.color(from: winnerColor))
                .frame(width: diameter, height: diameter)
                .scaleEffect(finished ? 1 : 0.001)
                .position(x: geo.size.width / 2, y: geo.size.height * 0.2)
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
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
    }

    /// Mic where the trophy will be, caption where the winner's name and score will be.
    private var countdownHeader: some View {
        VStack(spacing: 8) {
            Text(drumrolling ? "🥁" : "🎤")
                .font(.system(size: 80))
                .scaleEffect(drumrolling && !reduceMotion ? 1.15 : 1)
                .animation(drumrolling && !reduceMotion ? .easeInOut(duration: 0.12).repeatForever() : .default, value: drumrolling)
                .padding(.top, 40)
                .accessibilityHidden(true)

            Text(caption)
                .id(caption)
                .font(.system(size: 26, weight: .heavy))
                .textCase(.uppercase)
                .multilineTextAlignment(.center)
                .minimumScaleFactor(0.5)
                .frame(maxHeight: .infinity)
                .transition(.opacity)
                .accessibilityAddTraits(.updatesFrequently)
        }
    }

    // MARK: - Standings

    @ViewBuilder
    private func row(for player: Player, place: Int) -> some View {
        let shown = finished || revealed.contains(player.id)
        let lit = !finished && flashing.contains(player.id)
        let background: Color = lit
            ? ColorPalette.color(from: player.color)
            : textColor.opacity(place == 1 && finished ? 0.15 : 0.08)

        HStack(spacing: 0) {
            Text("\(place).")
                .frame(width: 34, alignment: .leading)
                .opacity(0.7)
            Circle()
                .fill(ColorPalette.color(from: player.color))
                .overlay(Circle().strokeBorder(Color.gray.opacity(0.5), lineWidth: 1.5))
                .frame(width: 12, height: 12)
                .padding(.trailing, 10)
                .opacity(shown ? 1 : 0)
            Text(shown ? name(for: player) : "?")
                .textCase(.uppercase)
                .lineLimit(1)
                .opacity(shown ? 1 : 0.4)
            Spacer(minLength: 12)
            Text(shown ? "\(player.score)" : "")
                .monospacedDigit()
        }
        .font(.system(size: 18, weight: .bold))
        .foregroundStyle(lit ? ColorPalette.textColor(for: player.color) : textColor)
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(background)
        .clipShape(RoundedRectangle(cornerRadius: 10))
        .scaleEffect(lit && !reduceMotion ? 1.04 : 1)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(shown ? "\(place). \(name(for: player)), \(player.score)" : "\(place). Not revealed yet")
    }

    // MARK: - Countdown

    private func runCountdown() async {
        await say([.clip("intro")], fallback: Reveal.intro, minimum: 1.5)
        for step in celebration.steps {
            guard !Task.isCancelled else { return }
            switch step.kind {
            case .place:
                withAnimation(reduceMotion ? .default : .spring(response: 0.35, dampingFraction: 0.5)) {
                    revealed.formUnion(step.playerIds)
                    flashing.formUnion(step.playerIds)
                    caption = step.caption
                }
                if celebration.haptics { HapticManager.medium() }
                if celebration.sound { SoundManager.shared.playReveal() }
                let ids = step.playerIds
                Task {
                    await pause(0.8)
                    withAnimation(.easeOut(duration: 0.5)) { flashing.subtract(ids) }
                }
                await pause(0.35)
                await say(step.voice, fallback: step.speech, caption: step.caption, minimum: 1.6)
                if step.isLast && celebration.sound {
                    SoundManager.shared.playSadTrombone()
                    await pause(2.1)
                }
                await pause(0.5)
            case .drumroll:
                withAnimation { caption = step.caption }
                drumrolling = true
                await say(step.voice, fallback: step.speech, minimum: 1.0)
                if celebration.sound { SoundManager.shared.playDrumroll() }
                await pause(celebration.sound ? SoundManager.drumrollDuration : 1.2)
            case .winner:
                guard !Task.isCancelled else { return }
                finish(announcing: step)
            }
        }
    }

    /// Plays a line (or hands its caption to VoiceOver), taking at least `minimum` seconds.
    private func say(_ voice: [Reveal.VoicePart], fallback: String, caption: String? = nil,
                     minimum: Double, excited: Bool = false) async {
        let start = ContinuousClock.now
        if voiceOver {
            // The announcer would talk over VoiceOver; let VoiceOver read the caption.
            let text = caption ?? fallback
            AccessibilityNotification.Announcement(text).post()
            await pause(1.0 + Double(text.split(separator: " ").count) * 0.35)
        } else if celebration.sound {
            await Announcer.shared.announce(voice, fallback: fallback, excited: excited)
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
        withAnimation(reduceMotion ? .easeInOut(duration: 0.3) : .easeInOut(duration: 0.8)) {
            finished = true
            drumrolling = false
            flashing = []
        }
        if celebration.haptics { HapticManager.success() }
        if celebration.sound { SoundManager.shared.playWinnerFanfare() }
        guard let winner, celebration.sound || voiceOver else { return }
        revealTask = Task {
            await pause(1.1) // let the fanfare land first
            guard !Task.isCancelled else { return }
            await say(winner.voice, fallback: winner.speech, caption: winner.caption, minimum: 0, excited: true)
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
