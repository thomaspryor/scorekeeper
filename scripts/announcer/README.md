# Announcer voice

The end-of-game countdown plays recorded announcer clips for the fixed words
("In last place,", "with", numbers, "points") and the phone's own voice for
player names only. Clips live in one file per app:
`docs/voice/announcer.{mp3,json}` and `ios/Scorekeep/Resources/announcer.{mp3,json}`.
The JSON maps a clip id to `[start, duration]` in seconds.

Clip ids (built by `Reveal` in GameLogic.swift and `buildRevealSteps` in app.js):
- `intro` "The results are in!", `winner-is`, `winners-are`
- `in-last`, `in-2` ... `in-20` ("In second place,"), `tied-last`, `tied-2` ... `tied-20`
- `with`, `with-score-of`, `points`, `point`, `points-each`, `each`, `is`, `are`, `tied-with`
- winner line, excited: `with-x`, `points-x`, `point-x`
- numbers: `n0` ... `n100`, `h1` ... `h9` ("one hundred" ... "nine hundred"), `thousand`, `minus`

## How they were made
ElevenLabs, model `eleven_v4`, voice "Alex - Lively & Announcing voice"
(`dEc1rkm0ul0kDedEuETS`). Each batch is one generation with `[long pause]`
between phrases, e.g. `[dramatically] In last place, [long pause] In second place, ...`
and `Zero. [long pause] One. [long pause] ...`. Then:

```
python3 scripts/announcer/split.py batch.mp3 clips/ in-last in-2 ...   # cut at the pauses
python3 scripts/announcer/build.py clips/                               # join, index, copy to both apps
```
`split.py` refuses a batch whose pause count doesn't match the ids, so a
skipped or merged phrase can't shift every clip after it.
