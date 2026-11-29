import XCTest
@testable import Scorekeep

/// Pure rules: no UI, no storage. These also compile on Linux (see memory/testing.md).
final class GameLogicTests: XCTestCase {
    private func player(_ name: String, _ score: Int, id: String? = nil) -> Player {
        Player(id: id ?? name, name: name, score: score, color: "#AAAAAA")
    }

    // MARK: - Sort modes

    func testSortModeCyclesThroughAllThreeModes() {
        XCTAssertEqual(SortMode.none.next, .desc)
        XCTAssertEqual(SortMode.desc.next, .asc)
        XCTAssertEqual(SortMode.asc.next, .none)
    }

    func testOrderedHighToLowLowToHighAndOriginal() {
        let a = player("A", 5), b = player("B", 9), c = player("C", 1)
        let order = ["A", "B", "C"]
        XCTAssertEqual(GameLogic.ordered([a, b, c], mode: .desc, originalOrder: order).map(\.id), ["B", "A", "C"])
        XCTAssertEqual(GameLogic.ordered([a, b, c], mode: .asc, originalOrder: order).map(\.id), ["C", "A", "B"])
        XCTAssertEqual(GameLogic.ordered([c, b, a], mode: .none, originalOrder: order).map(\.id), ["A", "B", "C"])
    }

    func testOrderedKeepsTiesInOriginalOrder() {
        let players = (1...8).map { player("P\($0)", 3) }
        let order = players.map(\.id)
        XCTAssertEqual(GameLogic.ordered(players.reversed(), mode: .desc, originalOrder: order).map(\.id), order)
        XCTAssertEqual(GameLogic.ordered(players.reversed(), mode: .asc, originalOrder: order).map(\.id), order)
    }

    func testOrderedPutsPlayersMissingFromOriginalOrderLast() {
        let a = player("A", 1), stray = player("Z", 1)
        XCTAssertEqual(GameLogic.ordered([stray, a], mode: .none, originalOrder: ["A"]).map(\.id), ["A", "Z"])
    }

    func testOrderedToleratesRepeatedIdsInOriginalOrder() {
        let a = player("A", 1), b = player("B", 2)
        XCTAssertEqual(GameLogic.ordered([b, a], mode: .none, originalOrder: ["A", "B", "A"]).map(\.id), ["A", "B"])
    }

    // MARK: - Standings

    func testStandingsNeedsTwoPlayers() {
        XCTAssertNil(GameLogic.standings([player("A", 3)], lowestWins: false, originalOrder: ["A"]))
        XCTAssertNil(GameLogic.standings([], lowestWins: false, originalOrder: []))
    }

    func testHighestScoreWinsByDefault() throws {
        let s = try XCTUnwrap(GameLogic.standings([player("A", 4), player("B", 10), player("C", -2)],
                                                  lowestWins: false, originalOrder: ["A", "B", "C"]))
        XCTAssertEqual(s.winners.map(\.id), ["B"])
        XCTAssertEqual(s.winningScore, 10)
        XCTAssertEqual(s.ranked.map(\.id), ["B", "A", "C"])
    }

    func testLowestScoreWinsWhenSortedLowToHigh() throws {
        let s = try XCTUnwrap(GameLogic.standings([player("A", 4), player("B", 10), player("C", -2)],
                                                  lowestWins: true, originalOrder: ["A", "B", "C"]))
        XCTAssertEqual(s.winners.map(\.id), ["C"])
        XCTAssertEqual(s.winningScore, -2)
    }

    func testTiedWinnersAreAllReported() throws {
        let s = try XCTUnwrap(GameLogic.standings([player("A", 7), player("B", 3), player("C", 7)],
                                                  lowestWins: false, originalOrder: ["A", "B", "C"]))
        XCTAssertEqual(s.winners.map(\.id), ["A", "C"])
    }

    // MARK: - Names and colors

    func testDisplayNameFallsBackToPosition() {
        let named = player("MAYA", 0)
        let unnamed = Player(id: "x", name: "", score: 0, color: "#AAAAAA")
        XCTAssertEqual(GameLogic.displayName(for: named, in: [named, unnamed]), "MAYA")
        XCTAssertEqual(GameLogic.displayName(for: unnamed, in: [named, unnamed]), "Player 2")
    }

    func testNextColorPicksFirstUnusedThenCycles() {
        let palette = ["#1", "#2", "#3"]
        XCTAssertEqual(GameLogic.nextColor(for: [], palette: palette), "#1")
        let used = [Player(color: "#1"), Player(color: "#3")]
        XCTAssertEqual(GameLogic.nextColor(for: used, palette: palette), "#2")
        let full = palette.map { Player(color: $0) }
        XCTAssertEqual(GameLogic.nextColor(for: full, palette: palette), "#1")
    }

    // MARK: - Trash talk

    func testNoTrashTalkWithFewerThanTwoPlayers() {
        var rng = SeededGenerator(seed: 1)
        XCTAssertNil(TrashTalk.line(for: [], using: &rng))
        XCTAssertNil(TrashTalk.line(for: [player("A", 5)], using: &rng))
    }

    func testAllZeroScoresUseTheZeroLines() {
        var rng = SeededGenerator(seed: 2)
        for _ in 0..<20 {
            let line = TrashTalk.line(for: [player("A", 0), player("B", 0)], using: &rng)
            XCTAssertTrue(TrashTalk.zeroLines.contains(line ?? ""), "\(String(describing: line))")
        }
    }

    func testEveryoneTiedUsesTheAllTiedLines() {
        var rng = SeededGenerator(seed: 3)
        for _ in 0..<20 {
            let line = TrashTalk.line(for: [player("A", 4), player("B", 4), player("C", 4)], using: &rng)
            XCTAssertTrue(TrashTalk.allTiedLines.contains(line ?? ""), "\(String(describing: line))")
        }
    }

    func testEveryLineHasItsPlaceholdersFilled() {
        var rng = SeededGenerator(seed: 4)
        for round in 0..<2_000 {
            let count = 2 + round % 5
            let players = (0..<count).map { i in
                Player(id: "\(i)", name: i == 0 ? "" : "P\(i)", score: Int.random(in: -10...60, using: &rng), color: "#AAAAAA")
            }
            let line = TrashTalk.line(for: players, using: &rng)
            XCTAssertNotNil(line)
            XCTAssertFalse(line!.contains("{"), "Unfilled placeholder: \(line!)")
            XCTAssertFalse(line!.contains("}"), "Unfilled placeholder: \(line!)")
        }
    }

    func testEveryTemplateUsesOnlyKnownPlaceholders() {
        let known: Set<String> = ["{leader}", "{second}", "{last}", "{p1}", "{p2}", "{player}"]
        for template in TrashTalk.allTemplates {
            var rest = Substring(template)
            while let open = rest.firstIndex(of: "{") {
                let close = rest[open...].firstIndex(of: "}")
                XCTAssertNotNil(close, template)
                guard let close else { break }
                XCTAssertTrue(known.contains(String(rest[open...close])), "Unknown placeholder in: \(template)")
                rest = rest[rest.index(after: close)...]
            }
        }
    }

    func testAvoidsRepeatingThePreviousLineWhenPossible() {
        var rng = SeededGenerator(seed: 5)
        let players = [player("A", 30), player("B", 2), player("C", 1)]
        var repeats = 0
        var previous: String?
        for _ in 0..<200 {
            let line = TrashTalk.line(for: players, avoiding: previous, using: &rng)
            if line == previous { repeats += 1 }
            previous = line
        }
        // Two draws from a pool of dozens: a repeat needs both to match.
        XCTAssertLessThan(repeats, 5)
    }

    // MARK: - End-of-game reveal

    private func revealSteps(_ scores: [(String, Int)], lowestWins: Bool = false) throws -> [Reveal.Step] {
        let players = scores.map { Player(name: $0.0, score: $0.1, color: "#FF4136") }
        let standings = try XCTUnwrap(GameLogic.standings(players, lowestWins: lowestWins, originalOrder: players.map(\.id)))
        let names = Dictionary(players.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first })
        return Reveal.steps(for: standings, names: names)
    }

    func testRevealCountsDownFromLastPlace() throws {
        let steps = try revealSteps([("Tom", 12), ("JULIA", 3), ("Sam", 40), ("Priya", 20)])
        XCTAssertEqual(steps.map(\.caption), [
            "In last place, with 3 points, is JULIA.",
            "In third place, with a score of 12, is Tom.",
            "In second place, with 20 points, is Priya.",
            "And the winner is…",
            "Sam, with 40 points!",
        ])
        XCTAssertEqual(steps.map(\.kind), [.place, .place, .place, .drumroll, .winner])
        XCTAssertEqual(steps.map(\.isLast), [true, false, false, false, false])
        // Spoken names aren't spelled out letter by letter.
        XCTAssertEqual(steps[0].speech, "In last place, with 3 points, is Julia.")
        // The announcer's clips, with only the name in the phone's voice.
        XCTAssertEqual(steps[0].voice, [.clip("in-last"), .clip("with"), .clip("n3"), .clip("points"), .clip("is"), .speech("Julia")])
        XCTAssertEqual(steps[1].voice, [.clip("in-3"), .clip("with-score-of"), .clip("n12"), .clip("is"), .speech("Tom")])
        XCTAssertEqual(steps[3].voice, [.clip("winner-is")])
        XCTAssertEqual(steps[4].voice, [.speech("Sam"), .clip("with-x"), .clip("n40"), .clip("points-x")])
    }

    func testRevealVoiceForTiesAndBigPlaces() throws {
        let tie = try revealSteps([("A", 10), ("B", 1), ("C", 1), ("D", 10), ("E", 0)])
        XCTAssertEqual(tie[1].voice, [.clip("tied-3"), .clip("with-score-of"), .clip("n1"), .clip("each"), .clip("are"), .speech("B and C")])
        XCTAssertEqual(tie.last?.voice, [.speech("A and D"), .clip("tied-with"), .clip("n10"), .clip("points-x")])

        let crowd = try revealSteps((1...22).map { ("P\($0)", $0) })
        XCTAssertEqual(crowd[1].voice.first, .speech("In 21st place,"), "no recording past twentieth")
        XCTAssertEqual(crowd[2].voice.first, .clip("in-20"))
    }

    func testRevealNumberClips() {
        XCTAssertEqual(Reveal.numberVoice(0), [.clip("n0")])
        XCTAssertEqual(Reveal.numberVoice(100), [.clip("n100")])
        XCTAssertEqual(Reveal.numberVoice(362), [.clip("h3"), .clip("n62")])
        XCTAssertEqual(Reveal.numberVoice(500), [.clip("h5")])
        XCTAssertEqual(Reveal.numberVoice(-15), [.clip("minus"), .clip("n15")])
        XCTAssertEqual(Reveal.numberVoice(1250), [.clip("n1"), .clip("thousand"), .clip("h2"), .clip("n50")])
        XCTAssertEqual(Reveal.numberVoice(100_000), [.clip("n100"), .clip("thousand")])
        XCTAssertEqual(Reveal.numberVoice(2_000_000), [.speech("2000000")])
    }

    /// Every clip the countdown can ask for exists in the shipped announcer file.
    func testEveryVoiceClipIsRecorded() throws {
        let url = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Scorekeep/Resources/announcer.json")
        let index = try JSONDecoder().decode([String: [Double]].self, from: Data(contentsOf: url))
        var wanted: Set<String> = ["intro", "winner-is", "winners-are", "tied-with", "with-x", "points-x", "point-x",
                                   "in-last", "tied-last", "with", "with-score-of", "points", "point", "points-each",
                                   "each", "is", "are", "thousand", "minus"]
        for place in 2...Reveal.recordedPlaces { wanted.formUnion(["in-\(place)", "tied-\(place)"]) }
        for n in 0...100 { wanted.insert("n\(n)") }
        for h in 1...9 { wanted.insert("h\(h)") }
        XCTAssertEqual(wanted.subtracting(index.keys), [])
    }

    func testRevealWithTwoPlayersSaysSecondPlace() throws {
        let steps = try revealSteps([("A", 1), ("B", 9)])
        XCTAssertEqual(steps.map(\.caption), ["In second place, with 1 point, is A.", "And the winner is…", "B, with 9 points!"])
        XCTAssertFalse(steps[0].isLast)
    }

    func testRevealGroupsTies() throws {
        let steps = try revealSteps([("A", 10), ("B", 5), ("C", 5), ("D", 10), ("E", 1)])
        XCTAssertEqual(steps.map(\.caption), [
            "In last place, with 1 point, is E.",
            "Tied for third place, with a score of 5 each, are B and C.",
            "And the winners are…",
            "A and D, tied with 10 points!",
        ])
        XCTAssertEqual(steps.map(\.place), [5, 3, 1, 1])
    }

    func testRevealEveryoneTied() throws {
        let steps = try revealSteps([("A", 4), ("B", 4), ("C", 4)])
        XCTAssertEqual(steps.map(\.caption), ["And the winners are…", "A, B and C, tied with 4 points!"])
    }

    func testRevealLowestScoreWins() throws {
        let steps = try revealSteps([("A", 70), ("B", 26), ("C", 31)], lowestWins: true)
        XCTAssertEqual(steps.first?.caption, "In last place, with 70 points, is A.")
        XCTAssertEqual(steps.last?.caption, "B, with 26 points!")
    }

    func testRevealWordHelpers() {
        XCTAssertEqual(Reveal.ordinal(12), "twelfth")
        XCTAssertEqual(Reveal.ordinal(13), "13th")
        XCTAssertEqual(Reveal.ordinal(21), "21st")
        XCTAssertEqual(Reveal.ordinal(22), "22nd")
        XCTAssertEqual(Reveal.ordinal(111), "111th")
        XCTAssertEqual(Reveal.pointsPhrase(-1), "-1 point")
        XCTAssertEqual(Reveal.speakable("MAYA"), "Maya")
        XCTAssertEqual(Reveal.speakable("TJ"), "TJ")
        XCTAssertEqual(Reveal.speakable("MARY JO"), "Mary JO")
        XCTAssertEqual(Reveal.speakable("Player 2"), "Player 2")
        XCTAssertEqual(Reveal.speakable("D'ARCY"), "D'arcy")
    }

    // MARK: - Voice for names

    private func voice(_ id: String, _ quality: VoicePick.Voice.Quality = .standard,
                       language: String = "en-US", novelty: Bool = false) -> VoicePick.Voice {
        VoicePick.Voice(identifier: id, language: language, quality: quality, isNovelty: novelty)
    }

    /// An iPhone with no downloaded voices: stay on the default, never a joke voice.
    func testVoicePickKeepsTheDefaultWithoutAGoodVoice() {
        let installed = [
            voice("com.apple.voice.compact.en-US.Samantha"),
            voice("com.apple.eloquence.en-US.Grandpa"),
            voice("com.apple.eloquence.en-US.Rocko"),
            voice("com.apple.speech.synthesis.voice.Bahh", novelty: true),
            voice("com.apple.speech.synthesis.voice.Zarvox", novelty: true),
        ]
        XCTAssertNil(VoicePick.choose(installed, language: "en-US"))
    }

    func testVoicePickPrefersPremiumThenEnhancedInTheUsersLanguage() {
        let installed = [
            voice("com.apple.voice.compact.en-US.Samantha"),
            voice("com.apple.voice.enhanced.en-GB.Daniel", .enhanced, language: "en-GB"),
            voice("com.apple.voice.enhanced.en-US.Ava", .enhanced),
            voice("com.apple.voice.enhanced.fr-FR.Thomas", .premium, language: "fr-FR"),
            voice("com.apple.eloquence.en-US.Grandpa", .enhanced),
        ]
        XCTAssertEqual(VoicePick.choose(installed, language: "en_US"), "com.apple.voice.enhanced.en-US.Ava")
        let withPremium = installed + [voice("com.apple.voice.premium.en-GB.Serena", .premium, language: "en-GB")]
        XCTAssertEqual(VoicePick.choose(withPremium, language: "en-US"), "com.apple.voice.premium.en-GB.Serena")
    }

    // MARK: - Persistence model

    func testPlayerDecodesWithMissingFields() throws {
        let data = Data(#"{"id":"abc"}"#.utf8)
        let decoded = try JSONDecoder().decode(Player.self, from: data)
        XCTAssertEqual(decoded, Player(id: "abc", name: "", score: 0, color: "#AAAAAA"))
    }

    func testSavedGameDecodesWithMissingFields() throws {
        let data = Data(##"{"id":"g1","players":[{"id":"p","name":"A","score":3,"color":"#FF4136"}]}"##.utf8)
        let decoded = try JSONDecoder().decode(SavedGame.self, from: data)
        XCTAssertEqual(decoded.name, "Untitled")
        XCTAssertEqual(decoded.increment, 1)
        XCTAssertEqual(decoded.players.first?.score, 3)
    }
}

/// Deterministic random numbers so trash talk tests are repeatable (SplitMix64).
struct SeededGenerator: RandomNumberGenerator {
    private var state: UInt64

    init(seed: UInt64) {
        state = seed
    }

    mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }
}
