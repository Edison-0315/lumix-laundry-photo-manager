"""Reproducible synthetic JPEG backend profile, not a RAW/hardware qualification."""
import hashlib,json,sys,time
from dataclasses import asdict
from datetime import datetime,timedelta
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from PIL import Image,ImageDraw
from pianji.bridge import Bridge
from pianji.discovery import scan_source
from pianji.services import culling
root=Path(sys.argv[1]).resolve();root.mkdir(parents=True,exist_ok=True);source=root/'source';source.mkdir(exist_ok=True)
result={'count':800,'dimensions':[1600,1067],'data':'synthetic JPEG only; no real camera RAW','timingsSeconds':{}}
def timed(name,fn):
 t=time.perf_counter();value=fn();result['timingsSeconds'][name]=round(time.perf_counter()-t,3);return value
def generate():
 for i in range(800):
  p=source/f'profile-{i:04}.jpg'
  if p.exists():continue
  image=Image.new('RGB',(1600,1067),(40+i//10%80,50,70));ImageDraw.Draw(image).text((80,80),f'SYNTHETIC {i}',fill='white')
  exif=Image.Exif();exif[36867]=(datetime(2026,11,10,12,0,0)+timedelta(seconds=(i//5)*5+i%5*.3)).strftime('%Y:%m:%d %H:%M:%S');exif[271]='Synthetic';exif[272]='ProfileFixture';image.save(p,quality=85,exif=exif)
timed('generate',generate)
before={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in source.glob('*.jpg')}
result['sourceBytes']=sum(p.stat().st_size for p in source.glob('*.jpg'))
groups=timed('scan800',lambda:scan_source(source));assert len(groups)==800
bridge=Bridge(root/'config');bridge._switch_library(root/'library')
try:
 imported=timed('import800',lambda:bridge._lib.import_groups(groups,'synthetic-profile'))
 photos=timed('list800',lambda:bridge._lib.catalog.photos());assert len(photos)==800
 ids=[p['id'] for p in photos]
 timed('rate800Library',lambda:culling.rate(bridge._lib,ids,4))
 suggested=timed('suggest800JPEG',lambda:culling.suggest_library(bridge._lib));result['candidateGroups']=len(suggested['stacks']);result['candidateErrors']=suggested['errors']
 previews=timed('preview24',lambda:[bridge.get_preview(p['id']) for p in photos[:24]]);assert all(p['ok'] and p['data']['url'] for p in previews)
 bridge._scans['profile']={g.id:g for g in groups}
 source_ratings=timed('sourceRate800HashAndPersist',lambda:bridge.rate_photos([g.id for g in groups],3,'profile'));assert source_ratings['ok']
 result['sourceUnchanged']=all(hashlib.sha256(p.read_bytes()).hexdigest()==before[p.name] for p in source.glob('*.jpg'))
 result['sourceFilesVerified']=len(before);assert result['sourceUnchanged']
finally:bridge._close()
(root/'profile.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps(result,ensure_ascii=False,indent=2))
