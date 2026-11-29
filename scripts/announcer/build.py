# Joins the announcer clips into one file both apps load, plus an index of where each clip is.
# Usage: python3 scripts/announcer/build.py <clips_dir>
# Writes docs/voice/announcer.{mp3,json} and copies them to ios/Scorekeep/Resources/.
import json, os, shutil, subprocess, sys, wave, tempfile

clips_dir = sys.argv[1]
root = os.path.join(os.path.dirname(__file__), '..', '..')
web = os.path.join(root, 'docs', 'voice')
ios = os.path.join(root, 'ios', 'Scorekeep', 'Resources')
os.makedirs(web, exist_ok=True)
os.makedirs(ios, exist_ok=True)

RATE = 44100
GAP = 0.2  # silence between clips, so decoder padding never clips a word
tmp = tempfile.mkdtemp()
index = {}
pos = GAP
parts = []
silence = os.path.join(tmp, 'gap.wav')
subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', f'anullsrc=r={RATE}:cl=mono', '-t', str(GAP), silence], check=True)
parts.append(silence)
for name in sorted(os.listdir(clips_dir)):
    if not name.endswith('.wav'):
        continue
    cid = name[:-4]
    out = os.path.join(tmp, name)
    # Even loudness across batches, peaks kept below clipping.
    subprocess.run(['ffmpeg', '-v', 'error', '-i', os.path.join(clips_dir, name), '-af',
                    'loudnorm=I=-16:TP=-1.5:LRA=11', '-ar', str(RATE), '-ac', '1', out], check=True)
    with wave.open(out) as w:
        dur = w.getnframes() / w.getframerate()
    index[cid] = [round(pos, 3), round(dur, 3)]
    pos += dur + GAP
    parts += [out, silence]

listing = os.path.join(tmp, 'list.txt')
with open(listing, 'w') as f:
    f.writelines(f"file '{p}'\n" for p in parts)
mp3 = os.path.join(web, 'announcer.mp3')
subprocess.run(['ffmpeg', '-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', listing,
                '-ac', '1', '-ar', str(RATE), '-c:a', 'libmp3lame', '-b:a', '64k', mp3], check=True)
with open(os.path.join(web, 'announcer.json'), 'w') as f:
    json.dump(index, f, separators=(',', ':'), sort_keys=True)
for n in ('announcer.mp3', 'announcer.json'):
    shutil.copy(os.path.join(web, n), os.path.join(ios, n))
print(f'{len(index)} clips, {pos:.1f}s, {os.path.getsize(mp3) // 1024} KB')
