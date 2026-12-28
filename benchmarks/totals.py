"""All Indian rupee cases from Hyperbots Synthetic Invoice Totals, test split."""
from prepare import HERE, money, inconsistent, cached_source, sha256, json, re, urlopen
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from time import sleep

DATASET='hyperbots-inc/synthetic-invoice-totals'
REV='bc8c4904063f27b4853d1b72fab98e939760a1cc'
META='7e4d7433f417040d5c635fc3e743587ce8560166da22c697d0202f4236ebf628'
DEST=HERE/'totals'

def item(d):
    labels=json.loads(d['labels'])
    name=d['file_name']
    assert re.fullmatch(r'tot-\d{4}\.jpg',name) and name==d['id']+'.jpg'
    path=DEST/'images'/name
    if not path.exists():
        for attempt in range(3):
            try:
                with urlopen(f'https://huggingface.co/datasets/{DATASET}/resolve/{REV}/data/test/{name}', timeout=60) as f:
                    raw=f.read()
                if raw[:2]!=b'\xff\xd8':raise ValueError('Not a JPEG')
                path.write_bytes(raw)
                break
            except OSError:
                if attempt==2: raise
                sleep(3)
    lines=[dict(qty=str(r['quantity']),rate=money(r['unit_price']),amount=money(r['total'])) for r in labels['line_items']]
    subtotal=money(labels['subtotal'])
    assert Decimal(subtotal)==Decimal(str(next(t['value'] for t in d['totals'] if t['role']=='subtotal')))
    assert lines and all(re.fullmatch('[1-9][0-9]*',l['qty']) for l in lines)
    truth=dict(lines=lines,subtotal=subtotal)
    return dict(file=name,id=d['id'],dataset=DATASET,revision=REV,split='test',sha256=sha256(path.read_bytes()).hexdigest(),
                scenario=d['scenario'],truth=truth,sourceError=inconsistent(truth))

def build():
    raw=cached_source(DATASET,REV,'data/test/metadata.jsonl',META,'totals.jsonl')
    docs=list(map(json.loads,raw.splitlines()))
    subset=[d for d in docs if json.loads(d['labels'])['currency']=='INR']
    assert len(docs)==100 and len(subset)==7
    (DEST/'images').mkdir(parents=True,exist_ok=True)
    with ThreadPoolExecutor(max_workers=3) as pool: records=list(pool.map(item,subset))
    out=DEST/'labels.json'
    if out.exists() and json.loads(out.read_bytes())!=records:raise ValueError('Changed benchmark')
    out.write_bytes((json.dumps(records,indent=2)+'\n').encode())
    print(len(records),'INR totals invoices',sum(len(r['truth']['lines']) for r in records),'lines',sum(r['sourceError'] for r in records),'faults')

if __name__=='__main__':build()

