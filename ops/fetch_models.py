"""Download the two pinned, public model releases. Never execute downloaded code."""
from pathlib import Path
import hashlib, subprocess, sys, concurrent.futures

ASR = ('Systran/faster-whisper-small.en', 'd1d751a5f8271d482d14ca55d9e2deeebbae577f',
       ['model.bin', 'tokenizer.json', 'config.json', 'vocabulary.txt', 'README.md'])
MT = ('Helsinki-NLP/opus-mt-en-zh', '408d9bc410a388e1d9aef112a2daba955b945255',
      ['pytorch_model.bin', 'config.json', 'generation_config.json', 'source.spm', 'target.spm', 'tokenizer_config.json', 'vocab.json', 'README.md'])
HASHES = {'model.bin':'62b2a45b05ee59acb4a5341b33ee35e041395d378d418a18acfe4c9e768ee37a',
          'pytorch_model.bin':'69a1d6ec829cee349360b3b677ac0aa99a7d88822d1a6578370029efffdca3f5'}

def download(job):
    dest, repo, commit, name = job
    dest.mkdir(parents=True,exist_ok=True)
    path=dest / name
    if path.exists() and (name not in HASHES or digest(path)==HASHES[name]): return
    tmp=path.with_suffix(path.suffix+'.part')
    subprocess.run(['curl','-fLsS','--connect-timeout','15','--retry','4','--retry-all-errors',
                    '--speed-limit','1000','--speed-time','45','--max-time','1200',
                    f'https://huggingface.co/{repo}/resolve/{commit}/{name}?download=true','-o',str(tmp)],check=True)
    if name in HASHES and digest(tmp)!=HASHES[name]: raise RuntimeError('Checksum failed '+name)
    tmp.replace(path)
    print(name,path.stat().st_size,flush=True)

def digest(p):
    h=hashlib.sha256()
    with p.open('rb') as f:
        for block in iter(lambda:f.read(1048576), b''): h.update(block)
    return h.hexdigest()

if __name__ == '__main__':
    root=Path(sys.argv[1])
    tasks=[(root/subdir,repo,sha,name) for subdir,(repo,sha,names) in [('asr',ASR), ('marian',MT)] for name in names]
    with concurrent.futures.ThreadPoolExecutor(3) as ex:
        list(ex.map(download,tasks))
