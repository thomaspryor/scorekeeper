import SwiftUI

/// End of game: counts down from last place to the winner, with an announcer reading each
/// place, then shows the winner with confetti. Both phases share one layout, and the rows
/// are the scoreboard's own bars (PlayerRowView's colors, fonts and height).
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
    private let textColor = Color.white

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

    /// Six or more players: a smaller header so more of the list fits.
    private var crowded: Bool { standings.ranked.count > 5 }

    /// Row the list should scroll to: the place just announced, or the top. The serial
    /// makes asking for the same row twice (Replay) still scroll.
    private struct ScrollRequest: Equatable {
        let id: String
        let serial: Int
    }
    @State private var scrollRequest: ScrollRequest?

    private func scroll(to id: String?) {
        guard let id else { return }
        scrollRequest = ScrollRequest(id: id, serial: (scrollRequest?.serial ?? 0) + 1)
    }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()

            VStack(spacing: 0) {
                // The header stays put while a long list scrolls beneath it, so the
                // announcement is always readable. Both headers share the same slot.
                ZStack(alignment: .top) {
                    if finished {
                        winnerHeader
                            .transition(reduceMotion ? .opacity : .scale(scale: 0.6).combined(with: .opacity))
                    } else {
                        // .hidden() holds the winner's space without showing it or exposing
                        // it to VoiceOver (opacity 0 still let "Wins!" be read early).
                        winnerHeader.hidden()
                        // Removed (not hidden) once finished: the drum's endless shake
                        // must stop, or the app never goes idle (the UI test waits on that).
                        countdownHeader
                            .transition(.opacity)
                    }
                }
                .padding(.horizontal, 24)
                .frame(maxWidth: 520)
                .padding(.bottom, crowded ? 12 : 24)

                // Edge to edge with no gaps, like the scoreboard.
                ScrollViewReader { proxy in
                    ScrollView {
                        VStack(spacing: 0) {
                            let places = places
                            ForEach(standings.ranked) { player in
                                row(for: player, place: places[player.id] ?? 1)
                                    .id(player.id)
                            }
                        }
                    }
                    .onChange(of: scrollRequest) { _, request in
                        guard let id = request?.id else { return }
                        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.4)) {
                            proxy.scrollTo(id, anchor: id == standings.ranked.first?.id ? .top : .center)
                        }
                    }
                }

                actionBar
            }

            if finished && !reduceMotion {
                // Screenshot demo: keep it falling so a slow simulator still
                // captures confetti mid-air (screenshots.sh checks it moves).
                ConfettiView(loops: DemoScenario.current == .celebration)
                    .ignoresSafeArea()
                    .allowsHitTesting(false)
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

    /// One slim row of buttons pinned under the list, so it never crowds the standings.
    /// Skip takes the same spot during the countdown.
    private var actionBar: some View {
        // Both rows are the same height, so swapping them moves nothing.
        Group {
            if finished {
                HStack(spacing: 8) {
                    celebrationButton("Back", action: onBack)
                    celebrationButton("Replay", action: replay)
                        .accessibilityHint("Plays the countdown again")
                    celebrationButton("Rematch", action: onRematch)
                    celebrationButton("New Game", action: onNewGame)
                }
            } else {
                celebrationButton("Skip", action: skip)
                    .accessibilityHint("Shows the winner now")
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .frame(maxWidth: 560)
    }

    // MARK: - Headers

    private var winnerHeader: some View {
        VStack(spacing: 8) {
            Text("🏆")
                .font(.system(size: crowded ? 48 : 80))
                .padding(.top, crowded ? 12 : 40)
                .accessibilityHidden(true)

            Text(winnerName)
                .font(.system(size: crowded ? 26 : 34, weight: .heavy))
                .textCase(.uppercase)
                .multilineTextAlignment(.center)
                .lineLimit(3)
                .minimumScaleFactor(0.5)

            Text(standings.winners.count > 1 ? "Tied!" : "Wins!")
                .font(.system(size: crowded ? 17 : 22, weight: .bold))
                .opacity(0.8)

            Text("\(standings.winningScore)")
                .font(.system(size: crowded ? 38 : 56, weight: .heavy, design: .rounded))
                .monospacedDigit()
                .accessibilityLabel("with \(standings.winningScore) points")
        }
    }

    /// Mic where the trophy will be, caption where the winner's name and score will be.
    private var countdownHeader: some View {
        VStack(spacing: 8) {
            Text(drumrolling ? "🥁" : "🎤")
                .font(.system(size: crowded ? 48 : 80))
                .scaleEffect(drumrolling && !reduceMotion ? 1.15 : 1)
                .animation(drumrolling && !reduceMotion ? .easeInOut(duration: 0.12).repeatForever() : .default, value: drumrolling)
                .padding(.top, crowded ? 12 : 40)
                .accessibilityHidden(true)

            Text(caption)
                .id(caption)
                .font(.system(size: crowded ? 20 : 26, weight: .heavy))
                .textCase(.uppercase)
                .multilineTextAlignment(.center)
                .minimumScaleFactor(0.5)
                .transition(.opacity)
                .accessibilityAddTraits(.updatesFrequently)
        }
    }

    // MARK: - Standings

    /// A scoreboard bar (same as PlayerRowView): the player's color, 20pt name, 28pt score,
    /// as tall as a row with its +/- buttons. Not yet announced: a dark bar with a "?".
    @ViewBuilder
    private func row(for player: Player, place: Int) -> some View {
        let shown = finished || revealed.contains(player.id)
        let background = shown ? ColorPalette.color(from: player.color) : Color(white: 0.11)
        let foreground = shown ? ColorPalette.textColor(for: player.color) : Color.white

        HStack(spacing: 8) {
            Text("\(place).")
                .font(.system(size: 16, weight: .bold))
                .frame(minWidth: 28, alignment: .leading)
                .opacity(0.6)
            Text(shown ? name(for: player) : "?")
                .font(.system(size: 20, weight: .bold))
                .textCase(.uppercase)
                .lineLimit(1)
                .truncationMode(.tail)
                .opacity(shown ? 1 : 0.4)
            Spacer(minLength: 4)
            if shown {
                Text("\(player.score)")
                    .font(.system(size: 28, weight: .bold, design: .rounded))
                    .monospacedDigit()
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .frame(minHeight: 66) // PlayerRowView: 50pt buttons + 8pt padding top and bottom
        .frame(maxWidth: .infinity)
        .background(background)
        .foregroundStyle(foreground)
        .rotation3DEffect(.degrees(shown || reduceMotion ? 0 : 80), axis: (x: 1, y: 0, z: 0))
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
                withAnimation(reduceMotion ? .default : .spring(response: 0.4, dampingFraction: 0.6)) {
                    revealed.formUnion(step.playerIds)
                    caption = step.caption
                }
                scroll(to: step.playerIds.first)
                if celebration.haptics { HapticManager.medium() }
                if celebration.sound { SoundManager.shared.playReveal() }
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

    /// Plays the whole countdown again over the same standings.
    private func replay() {
        revealTask?.cancel()
        Announcer.shared.stop()
        revealed = []
        caption = Reveal.intro
        drumrolling = false
        withAnimation(.easeInOut(duration: 0.3)) { finished = false }
        scroll(to: standings.ranked.first?.id)
        revealTask = Task { await runCountdown() }
    }

    private func skip() {
        revealTask?.cancel()
        Announcer.shared.stop()
        finish(announcing: nil)
    }

    private func finish(announcing winner: Reveal.Step?) {
        guard !finished else { return }
        withAnimation(reduceMotion ? .easeInOut(duration: 0.3) : .spring(response: 0.5, dampingFraction: 0.7)) {
            finished = true
            drumrolling = false
        }
        scroll(to: standings.ranked.first?.id)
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
                .font(.system(size: 15, weight: .bold))
                .lineLimit(1)
                .minimumScaleFactor(0.7)
                .frame(maxWidth: .infinity, minHeight: 44)
                .background(textColor.opacity(0.15))
                .clipShape(RoundedRectangle(cornerRadius: 10))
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
