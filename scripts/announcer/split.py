# Split a batch recording into clips at the pauses. Usage: split.py in.mp3 out_dir id1 id2 ...
import subprocess, sys, re, os
src, out, ids = sys.argv[1], sys.argv[2], sys.argv[3:]
os.makedirs(out, exist_ok=True)
def detect(db, d):
    log = subprocess.run(['ffmpeg','-hide_banner','-i',src,'-af',f'silencedetect=noise={db}dB:d={d}','-f','null','-'],capture_output=True,text=True).stderr
    starts=[float(x) for x in re.findall(r'silence_start: ([\d.]+)',log)]
    ends=[float(x) for x in re.findall(r'silence_end: ([\d.]+)',log)]
    return list(zip(starts,ends))
dur=float(subprocess.run(['ffprobe','-v','error','-show_entries','format=duration','-of','csv=p=0',src],capture_output=True,text=True).stdout)
for db, d in [(-40,0.35),(-40,0.3),(-38,0.4),(-42,0.3),(-45,0.25),(-35,0.45)]:
    sil=[(s,e) for s,e in detect(db,d) if s>0.05 and e<dur-0.05]
    if len(sil)==len(ids)-1: break
else:
    sys.exit(f'{src}: found {len(sil)+1} segments, expected {len(ids)}')
bounds=[0.0]+[x for s,e in sil for x in (s,e)]+[dur]
for i,cid in enumerate(ids):
    a=max(0,bounds[2*i]-0.04); b=min(dur,bounds[2*i+1]+0.06)
    subprocess.run(['ffmpeg','-y','-v','error','-ss',f'{a}','-to',f'{b}','-i',src,
      '-af','silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse,afade=t=in:d=0.01,areverse,afade=t=in:d=0.03,areverse',
      '-ac','1','-ar','44100',f'{out}/{cid}.wav'],check=True)
    print(cid, round(b-a,2))
