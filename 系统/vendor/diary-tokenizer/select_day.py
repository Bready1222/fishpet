"""Pick complete exchanges locally within the former diary input budget."""
import json
import math
import re
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from tokenizers import Tokenizer

def select(data, meter):
    rows = data["rows"]
    def cost(text):
        return len(meter.encode(text, add_special_tokens=False).ids)
    budget = cost(data["baseline"])
    blocks = defaultdict(list)
    previous = None
    for i, r in enumerate(rows):
        minute = int(r["time"][-2:])
        bucket = (r["chat"], r["time"][:2], minute // 15)
        if (bucket != previous or r["who"] != "我" or not blocks[bucket]
                or len(blocks[bucket][-1]) >= 7 or r["t"] - rows[i-1]["t"] > 180000):
            blocks[bucket].append([])
        blocks[bucket][-1].append(i)
        previous = bucket
    def render(ids):
        lines = []
        chat = None
        for i in sorted(ids):
            r = rows[i]
            if r["chat"] != chat:
                chat = r["chat"]
                lines.append(r["heading"])
            lines.append(r["line"])
        return data["before"] + "\n".join(lines) + data["after"]
    turns = {}
    for candidates in blocks.values():
        for indices in candidates:
            whole = " ".join(rows[i]["text"] for i in indices)
            human = " ".join(rows[i]["text"] for i in indices if rows[i]["who"] != "我")
            grams = set(re.findall(r"(?=(\w\w))", whole))
            importance = (0.9 * bool(re.search(r"约好|答应|约定|记住|提醒|明天|怕你忘|但是|其实|希望|说错|我说的是|第一次|不是这个", human))
                          + 0.5 * bool(human.strip() and not human.startswith("["))
                          + 0.4 * any(rows[i]["who"] == "我" for i in indices) + min(len(grams),50)/120)
            turns[indices[0]] = grams, importance
    seen = set()
    selected = []
    taken = defaultdict(int)
    weight = {k: math.sqrt(len(v)) for k,v in blocks.items()}
    def score(indices):
        grams, importance = turns[indices[0]]
        return importance + 1.2 * len(grams-seen)/max(1,len(grams))
    remaining = data["limit"]
    while remaining and blocks:
        key = min(blocks, key=lambda k: (taken[k]/weight[k], blocks[k][0][0]))
        candidates = blocks[key]
        best = max(candidates, key=score)
        candidates.remove(best)
        if not candidates:
            del blocks[key]
        if len(best) > remaining:
            continue
        selected.append(best)
        taken[key] += 1
        remaining -= len(best)
        seen.update(turns[best[0]][0])
    def ids_for(n):
        return [i for t in selected[:n] for i in t]
    lo, hi = 0, len(selected)
    while lo < hi:
        mid = (lo+hi+1)//2
        if cost(render(ids_for(mid))) <= budget:
            lo = mid
        else:
            hi = mid-1
    ids = ids_for(lo)
    prompt = render(ids)
    used = cost(prompt)
    if not ids or used > budget:
        return {"prompt":data["baseline"], "fallback":True}
    buckets = {(rows[i]["chat"], rows[i]["time"][:2], int(rows[i]["time"][-2:])//15) for i in ids}
    return {"prompt":prompt,"count":len(ids),"buckets":len(buckets),"totalBuckets":len(weight),"used":used,"budget":budget}

if __name__ == "__main__":
    meter = Tokenizer.from_file(str(Path(__file__).with_name("vocabulary.json")))
    result = select(json.load(sys.stdin),meter)
    print(json.dumps(result,ensure_ascii=True))

