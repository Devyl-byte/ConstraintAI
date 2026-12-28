"""Run Patram in this process. Never use a hosted model API or a public endpoint."""
from pathlib import Path
import base64, hashlib, io, json, os, subprocess, sys
ROOT=Path(__file__).resolve().parents[1]
MODEL='bharatgenai/Patram1.5-7B'
REV='02bef1fe7f87ee19288aacca852a7314567e3d96'
MIRROR='militresearch/Patram1.5-7B'
MREV='f2a0fab6b61f0287dff59ce60b3ece0f7ea6ec3a'


def obtain():
    from huggingface_hub import snapshot_download
    # The Apache-2.0 redistribution is optional. Verify every downloaded
    # inference file against the original publisher's pinned manifest.
    source,rev=(MIRROR,MREV) if os.getenv('USE_PUBLIC_COPY')=='1' else (MODEL,REV)
    lock=json.loads((ROOT/'challenge/weights.json').read_bytes())
    folder=Path(snapshot_download(source,revision=rev,allow_patterns=list(lock),max_workers=3,
                                  token=False if source==MIRROR else None))
    for name,(size,expected) in lock.items():
        target=folder/name
        if target.stat().st_size!=size: raise RuntimeError('Size mismatch '+name)
        h=hashlib.sha256() if len(expected)==64 else hashlib.sha1(f'blob {size}\0'.encode())
        with target.open('rb') as f:
            for chunk in iter(lambda:f.read(8<<20),b''):h.update(chunk)
        if h.hexdigest()!=expected:raise RuntimeError('Failed provenance check '+name)
    return folder,dict(upstream=MODEL,revision=REV,download=source,download_revision=rev,
                       checked_files=len(lock))


def load_model():
    import torch,transformers
    from transformers import AutoModelForImageTextToText,AutoProcessor,BitsAndBytesConfig
    if not torch.cuda.is_available():raise RuntimeError('Select a free GPU runtime before downloading weights.')
    folder,meta=obtain()
    torch.manual_seed(0)
    quantized=os.getenv('PATRAM_PRECISION','nf4')=='nf4'
    # Avoid emulated BF16 on T4 and earlier devices.
    native_bf16=torch.cuda.get_device_capability(0)[0]>=8 and torch.cuda.is_bf16_supported()
    dtype=torch.bfloat16 if native_bf16 else torch.float16
    extras={}
    if quantized:
        # Preserve the vision tower, adapter and output projection at native precision.
        extras['quantization_config']=BitsAndBytesConfig(load_in_4bit=True,bnb_4bit_quant_type='nf4',
            bnb_4bit_compute_dtype=dtype,bnb_4bit_use_double_quant=True,
            llm_int8_skip_modules=['vision_tower','adapter','lm_head'])
    processor=AutoProcessor.from_pretrained(str(folder),trust_remote_code=True,local_files_only=True)
    model=AutoModelForImageTextToText.from_pretrained(str(folder),trust_remote_code=True,
          torch_dtype=dtype,device_map={'':0},local_files_only=True,**extras).eval()
    meta.update(transformers=transformers.__version__,torch=torch.__version__,
                device=torch.cuda.get_device_name(0),precision=str(dtype),quantization='NF4' if quantized else 'none')
    print(json.dumps(meta,indent=2),file=sys.stderr,flush=True)
    return model,processor,meta


def generate(request,model,processor):
    import torch
    from PIL import Image
    content=request['messages'][0]['content']
    prompt=next(x['text'] for x in content if x['type']=='text')
    image=next(x['image_url']['url'] for x in content if x['type']=='image_url')
    pixels=Image.open(io.BytesIO(base64.b64decode(image.split(',',1)[1]))).convert('RGB')
    messages=[{'role':'user','content':[{'type':'image'},{'type':'text','text':prompt}]}]
    text=processor.tokenizer.apply_chat_template(messages,tokenize=False,add_generation_prompt=True)
    inputs=processor(text=text,images=[pixels],return_tensors='pt').to(model.device)
    with torch.inference_mode():
        ids=model.generate(**inputs,max_new_tokens=request['max_tokens'],do_sample=False)
    output=ids[:,inputs['input_ids'].shape[1]:]
    result=processor.post_process_image_text_to_text(output)[0].strip()
    return dict(text=result,reason='length' if output.shape[1]>=request['max_tokens'] else 'stop')


def evaluate(datasets):
    predict=datasets[:1]==['--images']
    if predict:
        from PIL import Image
        if len(datasets)<2:raise ValueError('Provide one or more PNG or JPEG files after --images.')
        files=[]
        for filename in datasets[1:]:
            path=Path(filename).resolve(strict=True)
            if not path.is_file() or path.stat().st_size>5_000_000:
                raise ValueError('Pass one single-page invoice per file, up to 5 MB.')
            with Image.open(path) as im:
                if im.format not in ('JPEG','PNG') or im.width*im.height>18_000_000 or getattr(im,'n_frames',1)!=1:
                    raise ValueError('Use one PNG or JPEG page per file, up to 18 megapixels.')
                im.verify()
            files.append(str(path))
        datasets=['--images',*files]
    elif not datasets or any(d not in ('india','totals','stress') for d in datasets):
        raise ValueError('Choose india, totals, stress or --images PATH [PATH ...].')
    model,processor,meta=load_model()
    env={k:v for k,v in os.environ.items() if k not in ('HF_TOKEN','PATRAM_KEY','PATRAM_URL')}
    env.update(CONSTRAINT_RUN_INFO=json.dumps(meta),CONSTRAINT_PYTHON=sys.executable)
    with subprocess.Popen(['node','challenge/open_bridge.cjs',*datasets],cwd=ROOT,env=env,
                          stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,encoding='utf-8') as job:
        try:
            for line in job.stdout:
                if not line.strip():continue
                message=json.loads(line)
                if predict and 'invoiceResult' in message:
                    print(json.dumps(message['invoiceResult']),flush=True)
                    continue
                out=generate(message,model,processor)
                print(json.dumps(out),file=job.stdin,flush=True)
        except BaseException:
            job.kill()
            raise
        if job.wait()!=0:raise RuntimeError('Open-weight evaluation incomplete. See output above.')


if __name__=='__main__':
    evaluate(sys.argv[1:] or ['india','totals','stress'])

