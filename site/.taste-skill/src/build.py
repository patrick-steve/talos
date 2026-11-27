import json,sys,pathlib
here=pathlib.Path(__file__).parent
data=json.dumps(json.load(open(sys.argv[1])),separators=(',',':'))
t=(here/'index.tpl.html').read_text(encoding='utf-8')
(here.parent.parent/'index.html').write_text(t.replace('/*DATA*/',data),encoding='utf-8')
print('built')
