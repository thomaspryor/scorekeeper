import Foundation

/// Pure game rules with no UI or platform dependencies, so they can be unit tested anywhere.
enum GameLogic {
    /// Name shown for a player: their name, or "Player N" by position in the list.
    static func displayName(for player: Player, in players: [Player]) -> String {
        if !player.name.isEmpty { return player.name }
        let index = players.firstIndex { $0.id == player.id } ?? 0
        return "Player \(index + 1)"
    }

    /// Players ordered for a sort mode. Ties keep their original order so sorting is stable.
    static func ordered(_ players: [Player], mode: SortMode, originalOrder: [String]) -> [Player] {
        // First position wins if an id repeats, rather than crashing.
        let rank = Dictionary(originalOrder.enumerated().map { ($1, $0) }, uniquingKeysWith: { first, _ in first })
        let position: (Player) -> Int = { rank[$0.id] ?? Int.max }

        switch mode {
        case .none:
            return players.sorted { position($0) < position($1) }
        case .desc:
            return players.sorted { $0.score != $1.score ? $0.score > $1.score : position($0) < position($1) }
        case .asc:
            return players.sorted { $0.score != $1.score ? $0.score < $1.score : position($0) < position($1) }
        }
    }

    struct Standings: Equatable {
        /// Everyone, best first.
        let ranked: [Player]
        /// Everyone tied for first place.
        let winners: [Player]
        let winningScore: Int
    }

    /// Final standings. Lowest score wins when the list is sorted low-to-high (golf, hearts).
    static func standings(_ players: [Player], lowestWins: Bool, originalOrder: [String]) -> Standings? {
        guard players.count >= 2 else { return nil }
        let ranked = ordered(players, mode: lowestWins ? .asc : .desc, originalOrder: originalOrder)
        let winningScore = ranked[0].score
        let winners = ranked.filter { $0.score == winningScore }
        return Standings(ranked: ranked, winners: winners, winningScore: winningScore)
    }

    /// First color in the palette no player is using yet, cycling once all are taken.
    static func nextColor(for players: [Player], palette: [String]) -> String {
        let used = Set(players.map(\.color))
        return palette.first { !used.contains($0) } ?? palette[players.count % palette.count]
    }
}

/// The end-of-game countdown, last place first, as read aloud and captioned on screen.
/// The web app builds the same lines in `docs/app.js` (buildRevealSteps); change both together.
enum Reveal {
    struct Step: Equatable {
        enum Kind: Equatable {
            /// One place (tied players share it), announced from the bottom up.
            case place
            /// "And the winner is…", then a drumroll.
            case drumroll
            /// The winner(s). Always the final step.
            case winner
        }

        let kind: Kind
        /// Players announced in this step. Tied players share one step.
        let playerIds: [String]
        /// Finishing place, 1 for the winner. Tied players share a place (1, 2, 2, 4).
        let place: Int
        /// Shown on screen.
        let caption: String
        /// Read aloud: the caption with ALL-CAPS names in normal case so they aren't spelled out.
        let speech: String
        /// The bottom of three or more places: called "last place", with a sad trombone.
        let isLast: Bool
    }

    /// Opening line before anyone is revealed.
    static let intro = "The results are in!"

    static func steps(for standings: GameLogic.Standings, names: [String: String]) -> [Step] {
        // Group tied scores. ranked is best first.
        var groups: [(place: Int, players: [Player])] = []
        for (index, player) in standings.ranked.enumerated() {
            if let last = groups.last, last.players[0].score == player.score {
                groups[groups.count - 1].players.append(player)
            } else {
                groups.append((index + 1, [player]))
            }
        }

        let name: (Player) -> String = { names[$0.id] ?? "Player" }
        var steps: [Step] = []

        // Everyone below first place, worst first.
        let losers = groups.dropFirst().reversed()
        for (i, group) in losers.enumerated() {
            let isLast = i == 0 && groups.count >= 3
            let placeWord = isLast ? "last" : ordinal(group.place)
            let tied = group.players.count > 1
            let score = scorePhrase(group.players[0].score, alternate: i % 2 == 1, each: tied)
            let line: (String) -> String = { who in
                tied
                    ? "Tied for \(placeWord) place, \(score), are \(who)."
                    : "In \(placeWord) place, \(score), is \(who)."
            }
            steps.append(Step(
                kind: .place,
                playerIds: group.players.map(\.id),
                place: group.place,
                caption: line(list(group.players.map(name))),
                speech: line(list(group.players.map { speakable(name($0)) })),
                isLast: isLast
            ))
        }

        let winners = groups[0].players
        let ids = winners.map(\.id)
        let drumroll = winners.count > 1 ? "And the winners are…" : "And the winner is…"
        steps.append(Step(kind: .drumroll, playerIds: ids, place: 1, caption: drumroll, speech: drumroll, isLast: false))

        let points = pointsPhrase(standings.winningScore)
        let winnerLine: (String) -> String = { who in
            winners.count > 1 ? "\(who), tied with \(points)!" : "\(who), with \(points)!"
        }
        steps.append(Step(
            kind: .winner,
            playerIds: ids,
            place: 1,
            caption: winnerLine(list(winners.map(name))),
            speech: winnerLine(list(winners.map { speakable(name($0)) })),
            isLast: false
        ))
        return steps
    }

    /// "with 5 points" or, every other line for variety, "with a score of 5".
    static func scorePhrase(_ score: Int, alternate: Bool, each: Bool) -> String {
        let phrase = alternate ? "with a score of \(score)" : "with \(pointsPhrase(score))"
        return each ? "\(phrase) each" : phrase
    }

    static func pointsPhrase(_ score: Int) -> String {
        abs(score) == 1 ? "\(score) point" : "\(score) points"
    }

    /// "A", "A and B", "A, B and C".
    static func list(_ names: [String]) -> String {
        guard names.count > 1 else { return names.first ?? "" }
        return names.dropLast().joined(separator: ", ") + " and " + names[names.count - 1]
    }

    private static let ordinals = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh",
                                   "eighth", "ninth", "tenth", "eleventh", "twelfth"]

    static func ordinal(_ n: Int) -> String {
        if n >= 1 && n <= ordinals.count { return ordinals[n - 1] }
        let suffix: String
        switch (n % 10, n % 100) {
        case (_, 11...13): suffix = "th"
        case (1, _): suffix = "st"
        case (2, _): suffix = "nd"
        case (3, _): suffix = "rd"
        default: suffix = "th"
        }
        return "\(n)\(suffix)"
    }

    /// Speech engines spell out short all-caps words ("MAYA" as M-A-Y-A), so names are
    /// typed in capitals often enough to matter. Words of three or more capitals become
    /// "Maya"; initials like "TJ" stay as they are.
    static func speakable(_ name: String) -> String {
        name.split(separator: " ", omittingEmptySubsequences: false).map { word -> String in
            let letters = word.filter(\.isLetter)
            guard letters.count >= 3, letters.allSatisfy(\.isUppercase) else { return String(word) }
            return word.prefix(1) + word.dropFirst().lowercased()
        }.joined(separator: " ")
    }
}
