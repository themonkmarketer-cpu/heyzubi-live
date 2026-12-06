"""The PC worker of a showcase series in HeyZubi's Reels Factory (murtazabuildsaidesi).

Half of a showcase episode needs the owner's PC: the reference reel, the channel numbers, the plugin, the test run, the
HyperFrames build and render, the covers, the Systeme page, the records, the pinned comment and the 24 h check. For each
of those HeyZubi writes a job on the box:

    /opt/hq/data/social/shows/<series>/jobs/epNN-<stage>.json        (epNN-followup-pin.json for a follow-up)

This script takes the jobs, runs each one with headless Claude Code (the series' workflow.md and rules.md, the job, the
files the earlier stages made), and pushes the result back: the files into the episode's pc/<stage>/ folder and
epNN-<stage>.result.json beside the job. HeyZubi then shows the stage and stops at its gate for the owner.

    python showcase_bridge.py status            the jobs waiting, taken and done (and checks in, so New episode works)
    python showcase_bridge.py run               takes the oldest waiting job and does it (the scheduled task: every 5 min)
    python showcase_bridge.py run --dry         answers waiting jobs with a stand-in result; Claude Code isn't run.
                                                For testing the exchange only: HeyZubi's dry episodes ask for this anyway.
    python showcase_bridge.py push <series> <job name> <folder>
                                                pushes a job done by hand: <folder> holds result.json and the files

Options: --box hermes-box --app ops-heyzubi-live-1 --social /opt/hq/data/social (the defaults),
         --local <folder>  a folder standing in for the box's social folder (tests; no ssh),
         --work <folder>   where jobs are worked on here (default D:/projects/murtazabuildsaidesi-jobs),
         --permission-mode <mode> for Claude Code (default "auto"; bypassPermissions is refused), --timeout <minutes>,
         --all  keep taking jobs until none waits (still one at a time),
         --log <file>  append the output to a file (Task Scheduler runs it with pythonw, every 5 minutes).

Rules it keeps:
- One job at a time on this PC, and one job per episode (HeyZubi writes only one).
- A job is never published, scheduled or paid for beyond what it says: its phase and its cap are in the job, and the
  owner's gates stay in HeyZubi. A cancelled job (epNN-<stage>.cancel) is never pushed.
- Reads and writes only inside the series' jobs and episode folders on the box, through ssh (the PC's existing key).
  Never deletes anything there. Never prints a token.
"""
import argparse
import io
import json
import os
import shlex
import shutil
import socket
import subprocess
import sys
import tarfile
import time
from datetime import datetime, timezone


# Run from Task Scheduler with pythonw: ssh and Claude Code get no console window of their own.
HIDDEN = {"creationflags": 0x08000000} if os.name == "nt" else {}


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


# ---------- the box: over ssh into the app's container, or a local folder for tests ----------
class SshBox:
    def __init__(self, host, app, social):
        self.host, self.app, self.social = host, app, social.rstrip("/")

    def sh(self, cmd, stdin=None, timeout=900):
        r = subprocess.run(["ssh", self.host, "docker exec -i %s sh -c %s" % (self.app, shlex.quote(cmd))], input=stdin, capture_output=True, timeout=timeout, **HIDDEN)
        if r.returncode != 0:
            raise RuntimeError((r.stderr or b"").decode("utf-8", "replace").strip()[:300] or "ssh failed")
        return r.stdout

    def p(self, rel):
        return "%s/%s" % (self.social, rel)

    def jobs_tar(self):
        """Every series' jobs folder in one go (small JSON files)."""
        return self.sh("cd %s/shows 2>/dev/null && tar -cf - */jobs 2>/dev/null || true" % shlex.quote(self.social))

    def series_ids(self):
        return [x for x in self.sh("ls %s/shows 2>/dev/null || true" % shlex.quote(self.social)).decode().split() if x]

    def write(self, rel, data):
        f = shlex.quote(self.p(rel))
        self.sh("mkdir -p $(dirname %s) && cat > %s.tmp && mv %s.tmp %s" % (f, f, f, f), stdin=data)

    def get(self, rel_files, base, dest):
        """Files (relative to base) into dest; returns the ones that came."""
        if not rel_files:
            return []
        data = self.sh("cd %s && tar -cf - %s 2>/dev/null || true" % (shlex.quote(self.p(base)), " ".join(shlex.quote(f) for f in rel_files)), timeout=3600)
        return extract(data, dest) if data else []

    def put(self, folder, rel_dest):
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w") as t:
            t.add(folder, arcname=".")
        d = shlex.quote(self.p(rel_dest))
        self.sh("mkdir -p %s && tar -C %s -xf -" % (d, d), stdin=buf.getvalue(), timeout=3600)


class LocalBox:
    def __init__(self, social):
        self.social = os.path.abspath(social)

    def p(self, rel):
        return os.path.join(self.social, *rel.split("/"))

    def jobs_tar(self):
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w") as t:
            shows = self.p("shows")
            for sid in sorted(os.listdir(shows)) if os.path.isdir(shows) else []:
                j = os.path.join(shows, sid, "jobs")
                if os.path.isdir(j):
                    t.add(j, arcname="%s/jobs" % sid)
        return buf.getvalue()

    def series_ids(self):
        shows = self.p("shows")
        return sorted(os.listdir(shows)) if os.path.isdir(shows) else []

    def write(self, rel, data):
        f = self.p(rel)
        os.makedirs(os.path.dirname(f), exist_ok=True)
        with open(f + ".tmp", "wb") as h:
            h.write(data)
        os.replace(f + ".tmp", f)

    def get(self, rel_files, base, dest):
        got = []
        for f in rel_files:
            src = os.path.join(self.p(base), *f.split("/"))
            if os.path.isfile(src):
                os.makedirs(os.path.dirname(os.path.join(dest, f)), exist_ok=True)
                shutil.copy2(src, os.path.join(dest, f))
                got.append(f)
        return got

    def put(self, folder, rel_dest):
        shutil.copytree(folder, self.p(rel_dest), dirs_exist_ok=True)


def extract(data, dest):
    os.makedirs(dest, exist_ok=True)
    with tarfile.open(fileobj=io.BytesIO(data)) as t:
        members = [m for m in t.getmembers() if m.isfile()]
        t.extractall(dest, members=members, filter="data")
        return [m.name.lstrip("./") for m in members]


# ---------- the jobs ----------
def jobs_on_box(box):
    """{(series, name): {"job": ..., "taken": ..., "result": ..., "cancel": ...}} from every series' jobs folder."""
    out = {}
    data = box.jobs_tar()
    if not data:
        return out
    with tarfile.open(fileobj=io.BytesIO(data)) as t:
        for m in t.getmembers():
            if not m.isfile():
                continue
            parts = m.name.lstrip("./").split("/")
            if len(parts) != 3 or parts[1] != "jobs":
                continue
            sid, fname = parts[0], parts[2]
            if fname.endswith(".result.json"):
                name, key = fname[: -len(".result.json")], "result"
            elif fname.endswith(".taken"):
                name, key = fname[: -len(".taken")], "taken"
            elif fname.endswith(".cancel"):
                name, key = fname[: -len(".cancel")], "cancel"
            elif fname.endswith(".json") and ".result" not in fname:
                name, key = fname[: -len(".json")], "job"
            else:
                continue  # answered results kept by HeyZubi (.result-1.json), temporary files
            try:
                out.setdefault((sid, name), {})[key] = json.loads(t.extractfile(m).read().decode("utf-8"))
            except ValueError:
                pass
    return out


def waiting(all_jobs):
    """Jobs written and not yet taken, answered or cancelled, oldest first."""
    w = []
    for (sid, name), x in all_jobs.items():
        j = x.get("job")
        if not j or j.get("v") != 1:
            continue
        if any((x.get(k) or {}).get("id") == j.get("id") for k in ("taken", "result", "cancel")):
            continue
        w.append((j.get("writtenAt", 0), sid, name, j))
    return [(sid, name, j) for _, sid, name, j in sorted(w, key=lambda q: q[0])]


def check_in(box):
    """HeyZubi starts a showcase episode only once this has checked in (shows/<series>/jobs/.pc-seen)."""
    stamp = json.dumps({"at": now_iso(), "host": socket.gethostname()}).encode()
    for sid in box.series_ids():
        box.write("shows/%s/jobs/.pc-seen" % sid, stamp)


# ---------- doing one job ----------
RESULT_SHAPE = """{"id": "<the job's id, exactly>", "status": "done" | "failed" | "needs_owner", "report": "<a short report in plain English: what was made and checked, and anything the owner should know>", "files": ["<every file you made, as OUT/<file>>"], "record": {<only the keys listed in the job's "fills"; file paths in it written as OUT/<file>>}, "spend": {"kieCredits": <n>, "elevenChars": <n>, "balanceBefore": {"kie": <n or null>, "elevenlabs": <n or null>}, "balanceAfter": {"kie": <n or null>, "elevenlabs": <n or null>}}, "error": "<why, when not done>"}"""


def prompt_for(job, here):
    return "\n".join([
        "You are the PC worker of the showcase series %s (%s) in HeyZubi's Reels Factory. HeyZubi on the box sent this job: do it here, then stop." % (job["series"]["name"], job["series"]["handle"]),
        "",
        "The job is job.json in this folder: read it first, then the series' files in %s (workflow.md and rules.md above all; they are binding)." % os.path.join(here, "series"),
        "The files earlier stages made are in %s (a copy of the episode folder; paths as the job names them)." % os.path.join(here, "episode"),
        "",
        "What to do (%s%s): %s" % (job["stage"], (", phase " + job["phase"]) if job.get("phase") else "", job["what"]),
        "",
        "Hard rules:",
        *["- " + r for r in job.get("rules", [])],
        "- Spend at most inputs.cap (kie credits, ElevenLabs characters); check the balance before and after and report both.",
        "- The owner's notes for this stage (inputs.notes) and their decisions (inputs.decisions) are binding.",
        "- Every web page (Systeme, PayPal, YouTube Studio, Facebook, Drive) goes through the browse MCP tools (mcp__browse__*), which drive Murtaza's own signed-in Chrome. Never the built-in browser pane, a headless browser or another browser profile. Close the tabs you opened when done.",
        "",
        "Put everything you make for HeyZubi in the out/ folder here (working files may stay in the project folders the workflow names).",
        "Finish by writing out/result.json in exactly this shape, where OUT is %s:" % job["out"],
        RESULT_SHAPE,
        "If you can't finish (a sign-in, a missing key, a cap too small), write it with status needs_owner and say what is needed.",
    ])


def stand_in(job, out):
    """--dry, and HeyZubi's dry episodes: a stand-in result in the stage's shape; nothing is run or spent."""
    st, rec, files = job["stage"], {}, []
    r = (job.get("inputs") or {}).get("record") or {}

    def put(name, text):
        with open(os.path.join(out, name), "w", encoding="utf-8") as h:
            h.write(text)
        return "%s/%s" % (job["out"], name)

    if job.get("task"):
        files.append(put("report.md", "[dry] follow-up %s: nothing was done.\n" % job["task"]))
    elif st == "reference":
        files.append(put("blueprint.md", "# [dry] blueprint\n\n| start | end | on screen | line |\n|---|---|---|---|\n| 0:00 | 0:05 | hook | (dry) |\n"))
        rec = {"reference": dict(r.get("reference") or {}, blueprint=files[0]), "caseStudy": "[dry] case-study channel"}
    elif st == "channel":
        today = datetime.now().strftime("%Y-%m-%d")
        files.append(put("SHORTLIST.md", "# [dry] shortlist\n"))
        rec = {"candidates": [{"name": "[dry] Channel %d" % n, "handle": "@dry%d" % n, "views": 1000 * n, "videos": 10, "viewsPerDay": 100, "numbersAsOf": today, "format": "dry", "why": "dry", "recommended": n == 1} for n in (1, 2, 3)]}
    elif st == "plugin":
        plan = r.get("plan") or {}
        files += [put("FORMAT.md", "# [dry] format\n"), put("plugin-zip.txt", "[dry] no zip\n")]
        rec = {"plugin": {"name": plan.get("pluginName", "Dry Studio"), "command": plan.get("command", "/dry-studio:make"), "zip": files[1], "validated": True}, "formatDoc": files[0]}
    elif st == "testrun":
        files.append(put("REPORT.md", "# [dry] test run\n"))
        rec = {"testrun": {"video": files[0], "report": files[0], "credits": {"kie": 0, "elevenChars": 0}}}
    elif st == "voice":
        files.append(put("timeline.json", json.dumps({"lines": [], "dry": True})))
        rec = {"voice": {"chars": 0, "timeline": files[0]}}
    elif st == "render":
        files += [put("final.txt", "[dry] no render\n"), put("contact-sheet.txt", "[dry]\n")]
        rec = {"render": {"final": files[0], "preview": files[0], "contactSheet": files[1], "seconds": 0}}
    elif st == "covers":
        files += [put("youtube.txt", "[dry]\n"), put("facebook.txt", "[dry]\n")]
        rec = {"covers": {"youtube": files[0], "facebook": files[1]}}
    elif st == "page":
        slug = ((r.get("plan") or {}).get("slug") or "dry-studio") + "-plugin"
        files.append(put("page-%s.md" % (job.get("phase") or "draft"), "[dry] %s\n" % (job.get("phase") or "draft")))
        rec = {"page": {"url": "https://www.murtazabuildsai.com/" + slug, "slug": slug, "published": job.get("phase") == "publish"}}
    elif st == "file":
        files.append(put("records.md", "[dry] nothing filed\n"))
        rec = {"records": {"sheetRow": int(job["episode"]["num"]) + 1, "notion": "dry"}}
    else:
        files.append(put("report.md", "[dry] %s\n" % st))
    return {"id": job["id"], "status": "done", "report": "[dry] Stand-in result from showcase_bridge.py on %s: nothing was run, spent or published." % socket.gethostname(), "files": files, "record": rec, "spend": {"kieCredits": 0, "elevenChars": 0}}


def run_claude(job, here, out, a):
    if a.permission_mode == "bypassPermissions":
        raise SystemExit("bypassPermissions is refused: the owner's gates and Claude Code's own checks both stay on.")
    cmd = ["claude", "-p", prompt_for(job, here), "--permission-mode", a.permission_mode, "--output-format", "json"]
    try:
        r = subprocess.run(cmd, cwd=here, capture_output=True, timeout=a.timeout * 60, text=True, encoding="utf-8", errors="replace", **HIDDEN)
        tail = (r.stdout or "")[-1500:] + (r.stderr or "")[-500:]
    except subprocess.TimeoutExpired:
        tail = "Claude Code ran longer than %d minutes" % a.timeout
    with open(os.path.join(here, "claude.log"), "w", encoding="utf-8") as h:
        h.write(tail)
    try:
        with open(os.path.join(out, "result.json"), encoding="utf-8") as h:
            return json.load(h)
    except (OSError, ValueError):
        return {"status": "failed", "error": "Claude Code didn't write out/result.json. Its last words: " + tail[-600:], "files": []}


def do_job(box, sid, name, job, a):
    num = int(job["episode"]["num"])
    here = os.path.join(a.work, sid, "ep%02d" % num, name)
    out = os.path.join(here, "out")
    shutil.rmtree(out, ignore_errors=True)
    os.makedirs(out, exist_ok=True)
    box.write("shows/%s/jobs/%s.taken" % (sid, name), json.dumps({"id": job["id"], "at": now_iso(), "host": socket.gethostname()}).encode())
    with open(os.path.join(here, "job.json"), "w", encoding="utf-8") as h:
        json.dump(job, h, ensure_ascii=False, indent=2)
    ep_rel = "shows/%s/episodes/ep%02d" % (sid, num)
    dry = a.dry or bool(job.get("dry"))
    if dry:
        res = stand_in(job, out)
    else:
        box.get(job["series"]["files"], "shows/%s/series" % sid, os.path.join(here, "series"))
        box.get(job.get("files") or [], ep_rel, os.path.join(here, "episode"))
        res = run_claude(job, here, out, a)
    # a job HeyZubi cancelled meanwhile is never pushed
    if (jobs_on_box(box).get((sid, name), {}).get("cancel") or {}).get("id") == job["id"]:
        print(json.dumps({"job": name, "series": sid, "pushed": False, "why": "cancelled in HeyZubi"}))
        return
    res["id"] = job["id"]
    res["files"] = [f for f in res.get("files", []) if isinstance(f, str) and f.startswith(job["out"] + "/") and ".." not in f]
    payload = os.path.join(here, "push")
    shutil.rmtree(payload, ignore_errors=True)
    shutil.copytree(out, payload, ignore=shutil.ignore_patterns("result.json"))
    box.put(payload, "%s/%s" % (ep_rel, job["out"]))
    box.write("shows/%s/jobs/%s.result.json" % (sid, name), json.dumps(res, ensure_ascii=False, indent=2).encode())
    print(json.dumps({"job": name, "series": sid, "pushed": True, "status": res.get("status"), "dry": dry}))


# ---------- commands ----------
def lock(a):
    f = os.path.join(a.work, ".bridge.lock")
    os.makedirs(a.work, exist_ok=True)
    if os.path.exists(f) and time.time() - os.path.getmtime(f) < a.timeout * 60 + 600:
        return None
    with open(f, "w") as h:
        h.write(str(os.getpid()))
    return f


def main():
    ap = argparse.ArgumentParser(description="The PC worker of a HeyZubi showcase series.")
    ap.add_argument("cmd", choices=["status", "run", "push"])
    ap.add_argument("args", nargs="*")
    ap.add_argument("--box", default="hermes-box")
    ap.add_argument("--app", default="ops-heyzubi-live-1")
    ap.add_argument("--social", default="/opt/hq/data/social")
    ap.add_argument("--local", default="")
    ap.add_argument("--work", default="D:/projects/murtazabuildsaidesi-jobs")
    ap.add_argument("--dry", action="store_true")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--permission-mode", default="auto")
    ap.add_argument("--timeout", type=int, default=240)
    ap.add_argument("--log", default="", help="append what it says (and any error) to this file: for Task Scheduler")
    a = ap.parse_args()
    if a.log:
        os.makedirs(os.path.dirname(os.path.abspath(a.log)), exist_ok=True)
        sys.stdout = sys.stderr = open(a.log, "a", encoding="utf-8", buffering=1)
        print("--- %s %s" % (now_iso(), a.cmd))
    box = LocalBox(a.local) if a.local else SshBox(a.box, a.app, a.social)
    if a.cmd == "status":
        check_in(box)
        rows = [{"series": s, "job": n, "stage": x["job"].get("stage"), "written": x["job"].get("writtenAt"),
                 "state": "cancelled" if x.get("cancel") else "answered" if x.get("result") else "taken" if x.get("taken") else "waiting"}
                for (s, n), x in sorted(jobs_on_box(box).items()) if x.get("job")]
        print(json.dumps(rows, indent=2))
        return 0
    if a.cmd == "push":
        if len(a.args) != 3:
            raise SystemExit("push <series> <job name> <folder with result.json>")
        sid, name, folder = a.args
        job = (jobs_on_box(box).get((sid, name)) or {}).get("job")
        if not job:
            raise SystemExit("No such job on the box.")
        with open(os.path.join(folder, "result.json"), encoding="utf-8") as h:
            res = json.load(h)
        res["id"] = job["id"]
        payload = os.path.join(a.work, ".push-%s-%s" % (sid, name))
        shutil.rmtree(payload, ignore_errors=True)
        shutil.copytree(folder, payload, ignore=shutil.ignore_patterns("result.json"))
        box.put(payload, "shows/%s/episodes/ep%02d/%s" % (sid, int(job["episode"]["num"]), job["out"]))
        box.write("shows/%s/jobs/%s.result.json" % (sid, name), json.dumps(res, ensure_ascii=False, indent=2).encode())
        print(json.dumps({"job": name, "pushed": True}))
        return 0
    held = lock(a)
    if not held:
        print(json.dumps({"busy": True}))
        return 0
    try:
        while True:
            check_in(box)
            w = waiting(jobs_on_box(box))
            if not w:
                print(json.dumps({"waiting": 0}))
                return 0
            sid, name, job = w[0]
            do_job(box, sid, name, job, a)
            if not a.all:
                return 0
    finally:
        os.remove(held)


if __name__ == "__main__":
    sys.exit(main())
