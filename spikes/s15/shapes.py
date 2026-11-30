# Spike S15: what a session's API requests carried, from its transcript (read-only).
# Usage: python3 -I shapes.py <transcript.jsonl> [--defs]
# Prints the launch-relevant facts: every distinct request shape (tool names, definition sizes in
# chars where the record holds them), and the usage of the first main-thread assistant reply.
import json, sys
path = sys.argv[1]; defs = "--defs" in sys.argv
recs = [json.loads(l) for l in open(path) if l.strip()]
types = {}
for r in recs: types[r.get("type")] = types.get(r.get("type"), 0) + 1
print("record types:", types)
print("version:", next((r["version"] for r in recs if r.get("version")), "?"))
shapes = {}
for r in recs:
    if r.get("type") == "api-request-shape": shapes[r["shapeHash"]] = r["shape"]
seen = []
for r in recs:
    if r.get("type") == "api-request":
        h = r["shapeHash"]
        if h in seen: continue
        seen.append(h)
        s = shapes.get(h, {})
        tools = s.get("tools", [])
        print(f"\nrequest shape {h[:8]} at {r.get('timestamp')} source={r.get('querySource')} keys={sorted(s.keys())} tools={len(tools)}")
        for t in tools:
            size = len(json.dumps(t, ensure_ascii=False))
            extra = {k: (len(json.dumps(v)) if not isinstance(v, (str, int, bool)) else v) for k, v in t.items() if k != "name"}
            print(f"  {t.get('name'):45s} record={size:6d} {extra if defs else ''}")
first = next((r for r in recs if r.get("type") == "assistant" and not r.get("isSidechain") and r.get("message", {}).get("usage")), None)
if first:
    u = first["message"]["usage"]
    keys = ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens"]
    print("\nfirst reply usage:", {k: u.get(k) for k in keys}, "sum_in=", sum(u.get(k) or 0 for k in keys[:3]), "model=", first["message"].get("model"))
