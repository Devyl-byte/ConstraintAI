"""Build the India subset of the external Hyperbots test set, without inference."""
from decimal import Decimal
from hashlib import sha256
import json
from pathlib import Path
import re
from urllib.request import urlopen

HERE = Path(__file__).resolve().parent
DATASET = "hyperbots-inc/synthetic-invoice-extraction"
REVISION = "773b5770df1eb891e39469be92490e30daf614db"
PATH = "data/test.jsonl"
EXPECTED = "9b9fdd5f83b9e1bb9311f9046e61770f1ee979b502b955afd4047dfb4e3e769d"


def cached_source(dataset, revision, name, expected, local):
    """Fetch only the fixed test file. Refuse different bytes, even on fallback."""
    path = HERE / ".work" / local
    if not path.exists():
        path.parent.mkdir(exist_ok=True)
        for ref in (revision, "main"):
            try:
                url = f"https://huggingface.co/datasets/{dataset}/resolve/{ref}/{name}"
                with urlopen(url, timeout=180) as response:
                    data = response.read()
                if sha256(data).hexdigest() != expected:
                    raise ValueError("Source digest mismatch")
                path.write_bytes(data)
                break
            except OSError:
                if ref == "main":
                    raise
    data = path.read_bytes()
    if sha256(data).hexdigest() != expected:
        raise ValueError(f"Changed source file {path}")
    return data


def money(value):
    if not re.fullmatch(r"(?:0|[1-9]\d{0,2}(?:,\d{3})*|[1-9]\d*)\.\d{2}", value):
        raise ValueError(f"Unexpected printed amount {value}")
    return value.replace(",", "")


def inconsistent(truth):
    lines = truth["lines"]
    return (any(Decimal(r["qty"]) * Decimal(r["rate"]) != Decimal(r["amount"]) for r in lines)
            or sum(Decimal(r["amount"]) for r in lines) != Decimal(truth["subtotal"]))


def render(html):
    import pymupdf
    # Render source HTML as-is, with explicit table formatting for MuPDF's HTML engine.
    with pymupdf.open() as pdf:
        page = pdf.new_page(width=670, height=950)
        spare, scale = page.insert_htmlbox(
            page.rect, html,
            css="th,td {padding:5px; border:0.6pt solid #aaa;} table{border-collapse:collapse;}")
        if spare < 0 or scale < 0.9:
            raise ValueError("Page did not fit")
        pixels = page.get_pixmap(matrix=pymupdf.Matrix(2, 2), alpha=False)
        return pixels.tobytes("png"), page.get_text()


def build():
    data = cached_source(DATASET, REVISION, PATH, EXPECTED, "test.jsonl")
    docs = [json.loads(row) for row in data.splitlines()]
    selected = [d for d in docs if d["country"] == "IN"]
    if len(docs) != 200 or len(selected) != 28 or len({d["id"] for d in selected}) != 28:
        raise ValueError("Unexpected test population")
    images = HERE / "images"
    images.mkdir(exist_ok=True)
    records = []
    for doc in selected:
        png, text = render(doc["html"])
        items = doc["labels"]["line_items"]
        entities = doc["labels"]["entities"]
        if entities["currency"] != "INR" or len(items) != doc["num_line_items"]:
            raise ValueError("Unexpected schema")
        truth = {"lines": [], "subtotal": money(entities["subtotal"])}
        # Check visible content of the rendered source in reading order. Never
        # generate a missing price from either arithmetic or the gold labels.
        pos = text.index("Description")
        for row in items:
            qty, rate, amount = str(row["quantity"]), row["unit_price"], row["total"]
            if not re.fullmatch(r"[1-9]\d*", qty):
                raise ValueError("Fractional or invalid quantity")
            expected = f"\n{qty}\n{rate}\n{amount}\n"
            pos = text.index(expected, pos) + len(expected)
            truth["lines"].append({"qty": qty, "rate": money(rate), "amount": money(amount)})
        if "Subtotal: ₹" + entities["subtotal"] not in text[pos:]:
            raise ValueError("Subtotal dropped in rendering")
        filename = doc["id"] + ".png"
        (images / filename).write_bytes(png)
        records.append(dict(id=doc["id"], dataset=DATASET, split="test", revision=REVISION,
                            file=filename, sha256=sha256(png).hexdigest(), layout=doc["layout"],
                            currency="INR", truth=truth, sourceError=inconsistent(truth)))
    (HERE / "labels.json").write_bytes((json.dumps(records, indent=2) + "\n").encode())
    print(len(records), "Indian test invoices,", sum(len(d["truth"]["lines"]) for d in records),
          "line items,", sum(d["sourceError"] for d in records), "inconsistencies")


if __name__ == "__main__":
    build()

