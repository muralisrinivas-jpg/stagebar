#!/usr/bin/env python3
"""StageBar helper, by Rolxx.

Reports long jobs and a video's part stages to StageBar, the band above the
prompt in Claude. Standard library only; Python 3.8+.

  stagebar.py run --name "Render part 2" [--part "Part 2"] -- <command ...>
  stagebar.py start "Cut out pictures" [--steps "A,B,C"] [--total 4] [--part "Part 2"]
  stagebar.py step  "Cut out pictures" B [2 5]
  stagebar.py set   "Cut out pictures" 2 4
  stagebar.py finish "Cut out pictures"
  stagebar.py fail   "Cut out pictures" "why it stopped"
  stagebar.py stage "Part 2" animation [--video "Name"] [--stages "A,B,C"]
  stagebar.py list
"""
import argparse
import json
import os
import re
import signal
import subprocess
import sys
import time

HOME = os.environ.get("STAGEBAR_HOME") or os.path.join(
    os.path.expanduser("~"), ".claude", "stagebar")
JOBS = os.path.join(HOME, "jobs")
VIDEOS = os.path.join(HOME, "videos")
HISTORY = os.path.join(HOME, "history.json")
CHAT = os.environ.get("STAGEBAR_CHAT") or os.environ.get("CLAUDE_CODE_SESSION_ID") or ""
DEFAULT_STAGES = ["Storyboard", "Animation", "Sound", "Review", "Delivered"]
NAME_MAX = 32
KEEP_FINISHED_SECONDS = 2 * 24 * 3600


def slug(text):
    out = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return out[:48] or "job"


def read_json(path, default):
    try:
        with open(path, "r", encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return default


def write_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    temp = "%s.%d.tmp" % (path, os.getpid())
    with open(temp, "w", encoding="utf-8") as handle:
        json.dump(data, handle, ensure_ascii=False)
    os.replace(temp, path)


def job_path(name):
    return os.path.join(JOBS, "%s-%s.json" % (slug(name), slug(CHAT)[:8] or "nochat"))


def median(numbers):
    ordered = sorted(numbers)
    middle = len(ordered) // 2
    if not ordered:
        return None
    if len(ordered) % 2:
        return ordered[middle]
    return (ordered[middle - 1] + ordered[middle]) / 2.0


def prune():
    """Drops job files that finished more than two days ago."""
    try:
        names = os.listdir(JOBS)
    except OSError:
        return
    now = time.time()
    for name in names:
        path = os.path.join(JOBS, name)
        if not name.endswith(".json"):
            continue
        job = read_json(path, None)
        ended = (job or {}).get("ended")
        if ended and now - ended > KEEP_FINISHED_SECONDS:
            try:
                os.remove(path)
            except OSError:
                pass


def current_video(explicit=None):
    """The video a part belongs to: named, else this chat's last one, else the folder."""
    if explicit:
        return explicit
    newest = None
    try:
        names = os.listdir(VIDEOS)
    except OSError:
        names = []
    for name in names:
        video = read_json(os.path.join(VIDEOS, name), None)
        if video and CHAT and video.get("chat") == CHAT:
            if newest is None or video.get("updated", 0) > newest.get("updated", 0):
                newest = video
    if newest:
        return newest["video"]
    return os.path.basename(os.getcwd()) or "Video"


def start_job(name, steps=None, total=None, part=None, video=None, wrapped=False):
    if len(name) > NAME_MAX:
        sys.stderr.write(
            "stagebar: the name is %d characters; over %d it is cut short on the bar\n"
            % (len(name), NAME_MAX))
    prune()
    now = time.time()
    history = read_json(HISTORY, {})
    job = {
        "id": os.path.basename(job_path(name))[:-5],
        "name": name,
        "chat": CHAT,
        "cwd": os.getcwd(),
        "status": "running",
        "started": now,
        "updated": now,
        "wrapped": wrapped,
        "pid": os.getpid() if wrapped else None,
    }
    if steps:
        job["steps"] = steps
        job["stepIndex"] = 0
        job["step"] = steps[0]
    if total:
        job["done"] = 0
        job["total"] = total
    if part:
        job["part"] = part
        job["video"] = current_video(video)
    expect = median(history.get(name, []))
    if expect:
        job["expect"] = expect
    write_json(job_path(name), job)
    return job


def load_job(name):
    job = read_json(job_path(name), None)
    if job is None:
        job = start_job(name)
    return job


def save_job(job):
    job["updated"] = time.time()
    write_json(job_path(job["name"]), job)


def end_job(job, status, error=None):
    now = time.time()
    job["status"] = status
    job["ended"] = now
    if error:
        job["error"] = error[:200]
    if status == "done":
        if job.get("total"):
            job["done"] = job["total"]
        if job.get("steps"):
            job["stepIndex"] = len(job["steps"])
        history = read_json(HISTORY, {})
        history[job["name"]] = (history.get(job["name"], []) + [now - job["started"]])[-8:]
        write_json(HISTORY, history)
    save_job(job)


def cmd_start(args):
    steps = [s.strip() for s in args.steps.split(",") if s.strip()] if args.steps else None
    start_job(args.name, steps, args.total, args.part, args.video)


def cmd_step(args):
    job = load_job(args.name)
    steps = job.get("steps") or []
    wanted = args.step.strip().lower()
    index = next((i for i, s in enumerate(steps) if s.lower() == wanted), None)
    if index is None:
        steps = steps + [args.step.strip()]
        index = len(steps) - 1
        job["steps"] = steps
    job["stepIndex"] = index
    job["step"] = steps[index]
    if args.done is not None and args.total:
        job["done"] = args.done
        job["total"] = args.total
    else:
        job.pop("done", None)
        job.pop("total", None)
    job["status"] = "running"
    save_job(job)


def cmd_set(args):
    job = load_job(args.name)
    job["done"] = args.done
    job["total"] = args.total
    job["status"] = "running"
    save_job(job)


def cmd_finish(args):
    end_job(load_job(args.name), "done")


def cmd_fail(args):
    end_job(load_job(args.name), "failed", args.message or "stopped with an error")


def clock_seconds(text):
    hours, minutes, seconds = text.split(":")
    return int(hours) * 3600 + int(minutes) * 60 + float(seconds)


FFMPEG_DURATION = re.compile(r"Duration:\s*(\d+:\d\d:\d\d(?:\.\d+)?)")
FFMPEG_TIME = re.compile(r"time=\s*(\d+:\d\d:\d\d(?:\.\d+)?)")
COUNT = re.compile(r"(?<![\d.:/])(\d+)\s*/\s*(\d+)(?![\d.:/])")
PERCENT = re.compile(r"(?<![\d.])(\d{1,3}(?:\.\d+)?)\s*%")


def read_progress(line, state):
    """Returns (done, total) read from one line of a command's output, or None."""
    found = FFMPEG_DURATION.search(line)
    if found:
        state["duration"] = clock_seconds(found.group(1))
    found = FFMPEG_TIME.search(line)
    if found and state.get("duration"):
        done = min(clock_seconds(found.group(1)), state["duration"])
        return round(done, 1), round(state["duration"], 1)
    found = COUNT.search(line)
    if found:
        done, total = int(found.group(1)), int(found.group(2))
        if 0 < total and done <= total:
            return done, total
    found = PERCENT.search(line)
    if found:
        percent = float(found.group(1))
        if 0 <= percent <= 100:
            return round(percent, 1), 100
    return None


def cmd_run(args):
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    if not command:
        sys.exit("stagebar: nothing to run after --")
    job = start_job(args.name, None, None, args.part, args.video, wrapped=True)
    try:
        child = subprocess.Popen(
            command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, bufsize=0)
    except OSError as error:
        end_job(job, "failed", str(error))
        sys.exit("stagebar: could not start the command: %s" % error)

    def stop(signum, _frame):
        child.terminate()
        end_job(job, "stopped", "stopped before it finished")
        sys.exit(128 + signum)

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    state, pending, last_line, last_write = {}, "", "", 0.0
    out = getattr(sys.stdout, "buffer", None)
    while True:
        chunk = os.read(child.stdout.fileno(), 4096)
        if not chunk:
            break
        if out:
            out.write(chunk)
            out.flush()
        pending += chunk.decode("utf-8", "replace")
        lines = re.split(r"[\r\n]", pending)
        pending = lines.pop()
        for line in lines:
            if not line.strip():
                continue
            last_line = line.strip()
            progress = read_progress(line, state)
            if progress:
                job["done"], job["total"] = progress
        if time.time() - last_write >= 1.0:
            save_job(job)
            last_write = time.time()
    code = child.wait()
    if pending.strip():
        last_line = pending.strip()
    if code == 0:
        end_job(job, "done")
    else:
        end_job(job, "failed", "exit %d: %s" % (code, last_line))
    sys.exit(code)


def cmd_stage(args):
    name = current_video(args.video)
    path = os.path.join(VIDEOS, slug(name) + ".json")
    video = read_json(path, None) or {"video": name, "stages": DEFAULT_STAGES, "parts": []}
    if args.stages:
        video["stages"] = [s.strip() for s in args.stages.split(",") if s.strip()]
    stages = video["stages"]
    wanted = args.stage.strip().lower()
    if wanted in ("done", "finished", "complete"):
        index = len(stages)
    elif wanted.isdigit() and 1 <= int(wanted) <= len(stages):
        index = int(wanted) - 1
    else:
        index = next((i for i, s in enumerate(stages) if s.lower().startswith(wanted)), None)
        if index is None:
            sys.exit("stagebar: no stage '%s'. The stages are: %s, or done"
                     % (args.stage, ", ".join(stages)))
    part = next((p for p in video["parts"] if p["name"].lower() == args.part.lower()), None)
    if part is None:
        part = {"name": args.part}
        video["parts"].append(part)
    part["stage"] = index
    video["chat"] = CHAT
    video["cwd"] = os.getcwd()
    video["updated"] = time.time()
    write_json(path, video)
    where = "done" if index >= len(stages) else stages[index]
    print("%s · %s: %s" % (name, part["name"], where))


def cmd_list(_args):
    try:
        names = sorted(os.listdir(JOBS))
    except OSError:
        names = []
    for name in names:
        job = read_json(os.path.join(JOBS, name), None)
        if not job:
            continue
        count = ""
        if job.get("total"):
            count = " %s/%s" % (job.get("done", 0), job["total"])
        print("%-8s %s%s" % (job.get("status"), job.get("name"), count))
    try:
        names = sorted(os.listdir(VIDEOS))
    except OSError:
        names = []
    for name in names:
        video = read_json(os.path.join(VIDEOS, name), None)
        if not video:
            continue
        stages = video.get("stages", [])
        for part in video.get("parts", []):
            index = part.get("stage", 0)
            where = "done" if index >= len(stages) else stages[index]
            print("%s · %s: %s" % (video.get("video"), part.get("name"), where))


def main():
    parser = argparse.ArgumentParser(prog="stagebar.py", description="StageBar helper, by Rolxx")
    sub = parser.add_subparsers(dest="verb", required=True)

    one = sub.add_parser("start")
    one.add_argument("name")
    one.add_argument("--steps")
    one.add_argument("--total", type=int)
    one.add_argument("--part")
    one.add_argument("--video")
    one.set_defaults(run=cmd_start)

    one = sub.add_parser("step")
    one.add_argument("name")
    one.add_argument("step")
    one.add_argument("done", nargs="?", type=float)
    one.add_argument("total", nargs="?", type=float)
    one.set_defaults(run=cmd_step)

    one = sub.add_parser("set")
    one.add_argument("name")
    one.add_argument("done", type=float)
    one.add_argument("total", type=float)
    one.set_defaults(run=cmd_set)

    one = sub.add_parser("finish")
    one.add_argument("name")
    one.set_defaults(run=cmd_finish)

    one = sub.add_parser("fail")
    one.add_argument("name")
    one.add_argument("message", nargs="?")
    one.set_defaults(run=cmd_fail)

    one = sub.add_parser("run")
    one.add_argument("--name", required=True)
    one.add_argument("--part")
    one.add_argument("--video")
    one.add_argument("command", nargs=argparse.REMAINDER)
    one.set_defaults(run=cmd_run)

    one = sub.add_parser("stage")
    one.add_argument("part")
    one.add_argument("stage")
    one.add_argument("--video")
    one.add_argument("--stages")
    one.set_defaults(run=cmd_stage)

    one = sub.add_parser("list")
    one.set_defaults(run=cmd_list)

    args = parser.parse_args()
    args.run(args)


if __name__ == "__main__":
    main()
