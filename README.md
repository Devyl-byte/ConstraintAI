# ConstraintAI
### Invoice verification with Patram 1.5 · BharatGen Track 3

An accounts clerk can receive a perfectly transcribed invoice that is arithmetically wrong. ConstraintAI checks both the reading and the printed bill. Each invoice gets one decision. **Accept** passes the configured checks, **review** retains a disputed reading, and **abstain** asks for a clearer copy when the first reading is unusable. Both of the latter need a person.

[90-second demo](demo/ConstraintAI-Track-3.mp4) · [Two-page brief](ConstraintAI-Track-3.pdf) · [Hosted scores](challenge/results/hosted-summary.json)

## Open-weight evaluation

ConstraintAI approved **19 of 95 synthetic invoices (20%)**. All 19 approvals were correct. The remaining 76 (80%) needed a person. A sample of 19 approvals cannot establish zero future risk.

| Dataset or policy | Exact | Accept | Review | Abstain | Unsafe accepted | Safe among accepted | Sent to a person |
|---|---:|---:|---:|---:|---:|---:|---:|
| Hyperbots Extraction, INR | 17/28 | 13 | 15 | 0 | 0 | 100.0% | 53.6% |
| Hyperbots Totals, INR | 6/7 | 0 | 7 | 0 | 0 | undefined | 100.0% |
| JPEG and shadow stress set | 6/60 | 6 | 50 | 4 | 0 | 100.0% | 90.0% |
| First read on all 95 | 23/95 | 91 | 0 | 4 | 68 | 25.3% | 4.2% |
| Arithmetic only on all 95 | 23/95 | 24 | 67 | 4 | 1 | 95.8% | 74.7% |
| ConstraintAI on all 95 | 29/95 | 19 | 72 | 4 | 0 | 100.0% | 80.0% |

The [evaluated code](https://github.com/Devyl-byte/ConstraintAI/tree/f3a9e1c04905a303830ba2c3ee950d90eacfdbe7) ran Patram 1.5-7B with NF4 and FP16 on a free Tesla T4. All 22 inference files matched the upstream manifest. The three policies share the same first readings. The full pipeline used 95 local model generations and no hosted API calls. Four unusable readings stayed in the denominator as abstentions. The verifier held all 12 deliberately faulty invoices. Extraction and the stress set informed development. Totals was kept separate.

Arithmetic alone correctly approved 23 of 35 public invoices. The verifier approved only 13. On the 60 stress pages arithmetic alone approved one wrong invoice. The verifier approved six correct ones. This cost five automatic approvals overall and avoided one silent error. The pooled rate depends on this mix of layouts and image damage.

Run one command to verify the recorded decisions and print the [open-weight results](challenge/results/open-summary.json). For fresh generation see the GPU instructions below.

~~~sh
node challenge/evaluate.cjs replay-open
~~~

## Reproduce the hosted comparison

Use Node.js 22 or later. From the repository root run this single command.

```sh
node challenge/evaluate.cjs
```

This is offline scoring of recorded hosted Patram responses, with no credentials, model downloads or network calls. It checks the prompt implementation and label digests, response and source-image identifiers and the record counts. It recomputes decisions from flags and values, then prints scores for every set. The pixel-level check below independently reruns verification. The hosted runs and the open-weight evaluation have separate result files.

| Hosted responses | Exact invoice | Accepted | Review | Abstain | Unsafe accepted | Sent to a person |
|---|---:|---:|---:|---:|---:|---:|
| Hyperbots Extraction, INR | 20/28 | 14 | 12 | 2 | 0/14 | 50% |
| Hyperbots Totals, INR | 4/7 | 0 | 5 | 2 | 0 accepted | 100% |
| Severe JPEG and shadow stress set | 6/60 | 6 | 51 | 3 | 0/6 | 90% |

All 20 accepted invoices were correct in this sample. This is too small to infer a zero error rate. The first public set informed the grid verifier. The third set was reused to develop the JPEG rules. The separate Totals test yielded no automatic approvals, so precision on that set is undefined. All seven unavailable reads across the sets count in the denominator. The two public runs used 40 provider attempts. The stress replay used 63 earlier attempts.

### Baselines and scoring

All policies use identical first responses to matched image views, including any preparation. The permissive baseline accepts any usable first read, and the arithmetic baseline requires exact products and subtotal. Of 35 public invoices, the permissive policy accepted 31 with seven unsafe, arithmetic alone accepted 24 with none unsafe, and ConstraintAI accepted 14 with none unsafe. On the 60 stress pages, arithmetic accepted one wrong invoice. ConstraintAI accepted six correct invoices and held all 12 incorrect printed bills. The reader prioritizes corroboration at a cost in coverage. See the [per-page records](challenge/results) for the original readings, reasons and alternate policies. The grid check was developed after observing missing geometry on Extraction and replayed using the same first readings.

Each answer is one whole invoice. Exact means every ordered quantity, rate, amount and printed pre-tax subtotal matches the numeric reference. Strings must be plain decimals, with whole positive quantities. The baseline and final scores use the same formatting rule. A held invoice can still be an exact transcription. Unsafe means a transcription mismatch or an inconsistent printed bill. Safe precision is safe acceptances divided by all acceptances, reported as null with no acceptances. Coverage is acceptances divided by all pages.

## Run with fresh open weights

Open [the GPU notebook in Colab](https://colab.research.google.com/github/Devyl-byte/ConstraintAI/blob/main/ConstraintAI.ipynb) and request a free GPU if available. It fetches the pinned source revision, rebuilds the two public datasets and runs the full 95-page comparison with no hosted inference API. To run on your own GPU instead, first install PyTorch and torchvision appropriate for the GPU, then run the following in a fresh Python environment with Node.js 22 or later.

```sh
python -m pip install -r requirements.txt
python -m pip install --no-deps --target .local-ocr rapidocr==3.10.1
python benchmarks/prepare.py
python benchmarks/totals.py
python challenge/open_weights.py
```

The [Patram 1.5-7B model card](https://huggingface.co/bharatgenai/Patram1.5-7B) describes upstream access. Use a Hugging Face login with access for the default local run. The notebook uses the [Apache-2.0 public copy](https://huggingface.co/militresearch/Patram1.5-7B). Set USE_PUBLIC_COPY to 1 to use it locally. All downloaded inference files are checked against the upstream revision 02bef1fe7f87ee19288aacca852a7314567e3d96 before loading the custom Transformers code. The notebook targets lower memory through NF4 quantization. The vision tower, adapter and final output layer remain at floating-point precision. Full weights need substantially more GPU memory. Free compute availability and model download speeds vary.

The GPU runner sends only image and prompt data to the local model through subprocess pipes. Predictions are saved per page for resumption. Use a clean directory to start a new run, since existing matching results act as checkpoints. Run `node challenge/evaluate.cjs replay-open` after all three datasets finish. Model revision, download source, precision, library versions and device are logged. Quantization and provider differences can change predictions.

### Judge an unseen invoice with open weights

After GPU setup, pass one or more single-page PNG or JPEG invoices to the same reader. Replace the example path with a public, synthetic or permitted image up to 5 MB and 18 megapixels. This mode reads no benchmark labels and writes no result files.

```sh
python challenge/open_weights.py --images data/1002.png
```

Each line of standard output is a JSON object. Check `disposition` first. Only an `accept` may pass automatically. Use `output` for a verified recovery or `first` for an unchanged reading. On `review` or `abstain`, show the flags to a person. Run information goes to standard error.

### Recheck from pixels without fresh generation

Install the Python dependencies and prepare the datasets as above. Run `node challenge/recheck.cjs --open` for the open-weight results or `node challenge/recheck.cjs` for the hosted results. This strict check stops at the first difference in the original image, prepared input or prompt. The public image files are downloaded or rendered locally. They are excluded from this repository.

**Cross-platform check.** All 95 original images matched. On Windows, all 35 public cases reproduced the prepared inputs from Colab. For 14 of 60 stress cases the encoded, preprocessed image bytes differed. To diagnose these differences, run `node challenge/recheck.cjs --open --compare-views stress`. With the original Patram responses fixed, the local verifier reproduced every decision, flag and recovered value. Fresh model outputs could change when preprocessing differs. The diagnostic reports mismatches and leaves the strict check and recorded evidence unchanged.

Run `node --test challenge/reader.test.cjs challenge/recheck.test.cjs disposition.test.cjs digits/display.test.cjs` for status, replay and grid checks.

### Try the app

Open index.html for a labelled simulation. For a live run use `node --env-file=.env server.cjs` and open http://127.0.0.1:8787. Configure PATRAM_URL with a trusted OpenAI-compatible chat completions endpoint, PATRAM_MODEL with its deployed identifier, and PATRAM_KEY only if required. A hosted provider may charge for calls. Submit only public, synthetic or permitted images. Never upload real bank, medical, Aadhaar or PAN records.

The prototype accepts single-page invoices, integer quantities and unsigned decimal amounts. It verifies the pre-tax subtotal and does not handle fractional units, multipage bills, discount reconciliation or alternate rounding conventions. Novel layouts and severe compression can leave too little evidence. Next tests should include unseen formats, handwritten quantities and instructions embedded in images.

## Data and attribution

- Hyperbots Inc. (2026), [Synthetic Invoice Extraction](https://huggingface.co/datasets/hyperbots-inc/synthetic-invoice-extraction), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). All 28 Indian invoices from the 200-case public test split across five layouts. We rendered source HTML as PNG with table borders and mapped the labels to the invoice schema.
- Hyperbots Inc. (2026), [Synthetic Invoice Totals](https://huggingface.co/datasets/hyperbots-inc/synthetic-invoice-totals), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). All seven INR cases from its 100-page test split. We mapped item fields and the printed subtotal. This measures our extraction task, not the full payable-amount QA benchmark. The two sets come from one creator and may share templates.
- The stress sample consists of 60 purpose-built synthetic invoices with severe JPEG compression, shadow or both. The local digit classifiers were built on synthetic glyphs. No public test examples were used to train the model.
- BharatGen Team (2026), [Introducing Patram 1.5](https://bharatgen.com/blogs/introducing-patram-1-5/). Patram performs the initial document reading. [RapidOCR](https://github.com/RapidAI/RapidOCR) supplies a separate PP-OCRv6 sequence reader on the CPU. Neither large model weights nor private provider credentials are included.

