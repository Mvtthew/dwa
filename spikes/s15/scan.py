# Spike S15: for every transcript of a project folder, the model of the first reply and which
# tools outside the session's own list its first request shape carried (read-only).
# Usage: python3 -I scan.py <projects/<escaped path> dir> [newest N]
import json, sys, os, glob
WATCH = ["EndConversation", "mcp__easel__chart", "advisor", "DeferredToolPlaceholder", "WaitForMcpServers", "ToolSearch"]
files = sorted(glob.glob(os.path.join(sys.argv[1], "*.jsonl")), key=os.path.getmtime, reverse=True)[: int(sys.argv[2]) if len(sys.argv) > 2 else 40]
for f in files:
    shape = None; model = None; name = None; n = 0
    for line in open(f):
        if '"api-request-shape"' in line and shape is None:
            r = json.loads(line)
            if r.get("type") == "api-request-shape": shape = [t.get("name") for t in r["shape"].get("tools", [])]
        elif model is None and '"type":"assistant"' in line:
            r = json.loads(line); model = r.get("message", {}).get("model")
        elif name is None and '"agent-name"' in line:
            r = json.loads(line); name = r.get("agentName") or r.get("name")
        if shape is not None and model and name: break
    if shape is None: continue
    other = [t for t in shape if not t.startswith("mcp__dwa__") and t in WATCH or (t.startswith("mcp__") and not t.startswith("mcp__dwa__"))]
    print(os.path.basename(f)[:8], f"{str(name)[:18]:18s} {str(model):22s} tools={len(shape):2d}", " ".join(dict.fromkeys(other)))
