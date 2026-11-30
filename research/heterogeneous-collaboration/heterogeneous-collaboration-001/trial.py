import argparse
import fcntl
import json
import os
from pathlib import Path
import shlex
import shutil
import signal
import socket
import stat
import subprocess
import tempfile
import time
from urllib.error import URLError
from urllib.request import ProxyHandler, build_opener


BUNDLE = Path(__file__).resolve().parent
REPO = BUNDLE.parents[2]
PRIVATE_BASE = (Path.home() / ".capy/work").resolve()
CLI = ["/usr/bin/node", str(REPO / "dist/cli/index.js")]
MODEL = "Inkling-2-Mini-Uncensored-AD-Q4_K"
ENGINE = Path.home() / "llama-cpp/llama.cpp/build/bin/llama-server"
GGUF = Path.home() / f"models/inkling-2-mini/atomicchat/{MODEL}.gguf"
PORT = 18091
BASE_URL = f"http://127.0.0.1:{PORT}"
B_PI_ATTACHMENT_SECONDS = 252
CONTEXT_WINDOW = 32768
PHASES = {
    "b-pi": ("legacy", 348, [("pi", "pi.control", "control")]),
    "b-codex": ("legacy", 135, [("codex", "codex.control", "control")]),
    "c": ("concurrent", 450, [
        ("pi", "pi.concurrent", "concurrent-pi"),
        ("codex", "codex.concurrent", "concurrent-codex"),
    ]),
    "c-reopen": ("concurrent", 45, [("pi", "pi.concurrent", "concurrent-pi")]),
    "d": ("pilot", 720, [("pi", "pi.pilot", "reviewer"), ("codex", "codex.pilot", "builder")]),
}
HTTP = build_opener(ProxyHandler({}))


def clock():
    return time.clock_gettime(time.CLOCK_BOOTTIME)


def git(cwd, *args):
    return subprocess.check_output(
        ["/usr/bin/git", "-C", str(cwd), *args], text=True, stderr=subprocess.PIPE
    ).strip()


def fixture_repo(run, name, template, worktrees=()):
    base = run / name
    shutil.copytree(BUNDLE / "fixtures" / template, base)
    git(base, "init", "--initial-branch=baseline")
    git(base, "config", "core.hooksPath", "/dev/null")
    git(base, "config", "commit.gpgsign", "false")
    git(base, "add", "--", ".")
    git(base, "commit", "-m", f"Freeze {template} fixture baseline")
    head = git(base, "rev-parse", "HEAD")
    for worktree in worktrees:
        git(base, "worktree", "add", "-b", worktree, str(run / worktree), head)
    return head


def save(path, value):
    with path.open("x") as file:
        file.write(json.dumps(value, indent=2) + "\n")


def prepare():
    run = Path(tempfile.mkdtemp(prefix="endo-hc001-", dir=PRIVATE_BASE))
    print(run, flush=True)
    (run / "logs").mkdir()
    (run / "legacy" / "events").mkdir(parents=True)
    (run / "pi-agent").mkdir()
    save(run / "pi-agent" / "settings.json", {
        "defaultProjectTrust": "ask", "defaultThinkingLevel": "low",
        "retry": {"enabled": False, "provider": {"maxRetries": 0, "timeoutMs": 60000}},
    })
    save(run / "pi-agent" / "models.json", {"providers": {"inkling-local": {
        "baseUrl": f"{BASE_URL}/v1", "api": "openai-completions", "apiKey": "loopback-no-auth",
        "compat": {"maxTokensField": "max_tokens", "supportsStore": False, "supportsReasoningEffort": False},
        "models": [{"id": MODEL, "name": MODEL, "input": ["text"], "contextWindow": CONTEXT_WINDOW,
                    "reasoning": True, "maxTokens": 768,
                    "samplingParams": {"temperature": 0, "max_tokens": 768}}],
    }}})
    save(run / "prepared.json", {
        "control": fixture_repo(run, "control", "control"),
        "concurrent": fixture_repo(run, "concurrent-origin", "control", ("concurrent-pi", "concurrent-codex")),
        "pilot": fixture_repo(run, "pilot-origin", "pilot", ("builder", "reviewer")),
    })


def model_argv():
    return [str(ENGINE), "--model", str(GGUF), "--alias", MODEL,
            "--host", "127.0.0.1", "--port", str(PORT), "--parallel", "1",
            "--ctx-size", str(CONTEXT_WINDOW), "--n-predict", "768", "--reasoning", "on", "--reasoning-budget", "192",
            "--no-context-shift", "--n-gpu-layers", "all", "--device", "CUDA0",
            "--flash-attn", "on", "--cache-type-k", "q8_0", "--cache-type-v", "q8_0",
            "--batch-size", "256", "--ubatch-size", "32", "--threads", "4", "--threads-batch", "4",
            "--temp", "0", "--timeout", "60", "--no-webui", "--log-jsonl"]


def harness_argv(run, phase, harness, attachment, cwd):
    root = str(run / PHASES[phase][0])
    common = ["--root", root, "--cwd", str(run / cwd), "--attachment", attachment]
    if harness == "pi":
        return CLI + ["develop", *common, "--pi", "/usr/bin/pi", "--provider", "inkling-local",
                      "--model", MODEL, "--tools", "read", "--mode", "strict", "--confirm", "phrase"]
    mode = "workspace-write" if phase == "d" else "read-only"
    return CLI + ["codex", "session", *common, "--executable", "/usr/bin/codex", "--model", "gpt-6.2-sol",
                  "--effort", "low", "--sandbox", mode, "--ephemeral", "--workbench", "--confirm", "phrase"]


def environment(run, harness=None):
    env = {key: value for key, value in os.environ.items() if not key.startswith(("ENDO_", "PI_"))}
    env.update(ENDO_DIGEST_KEY_FILE=str(run / "digest-key"), PI_CODING_AGENT_DIR=str(run / "pi-agent"))
    if harness == "pi":
        for key in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
            env.pop(key, None)
    return env


def print_plan(run, phase):
    print("Model:", shlex.join(model_argv()) if phase not in ("b-codex", "c-reopen") else "none")
    for harness, attachment, cwd in PHASES[phase][2]:
        print(shlex.join(harness_argv(run, phase, harness, attachment, cwd)))


def start_owned(argv, env, logfile):
    with logfile.open("xb") as out:
        return subprocess.Popen(argv, env=env, stdin=subprocess.DEVNULL, stdout=out, stderr=out,
                                start_new_session=True)


def process_identity(proc):
    try:
        fields = Path(f"/proc/{proc.pid}/stat").read_text().rsplit(") ", 1)[1].split()
        start_ticks = int(fields[19])
    except FileNotFoundError:
        start_ticks = None
    return {"pid": proc.pid, "linuxStartTicks": start_ticks, "processGroup": proc.pid}


def stop_owned(proc):
    if proc.poll() is None:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait(timeout=3)
    return proc.returncode


def ready_model(proc, limit):
    while clock() < limit and proc.poll() is None:
        try:
            with HTTP.open(f"{BASE_URL}/health", timeout=1) as response:
                if json.load(response).get("status") == "ok":
                    return
        except (URLError, OSError, ValueError):
            pass
        time.sleep(0.25)
    raise SystemExit("Standalone model failed to become healthy; retain logs and do not retry")


def check_resources():
    if subprocess.run(["/usr/bin/pgrep", "-x", "llama-server"], stdout=subprocess.DEVNULL).returncode != 1:
        raise SystemExit("A llama-server may already exist; the experiment will not touch it")
    for port in (8091, 55483, PORT, 18092):
        with socket.socket() as sock:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                sock.bind(("127.0.0.1", port))
            except OSError as error:
                raise SystemExit(f"Port {port} not free; refusing to start") from error
    vram = subprocess.check_output(
        ["/usr/bin/nvidia-smi", "--query-gpu=name,memory.free", "--format=csv,noheader,nounits"], text=True
    ).strip().split(", ")
    available = next(int(line.split()[1]) for line in Path("/proc/meminfo").read_text().splitlines()
                     if line.startswith("MemAvailable:"))
    if (len(vram) != 2 or vram[0] != "NVIDIA GeForce RTX 4090" or int(vram[1]) < 19500
        or available < 9 * 1024 * 1024):
        raise SystemExit("Wrong GPU or less than 19,500 MiB free VRAM / 9 GiB available RAM")


def pane(run, phase, attachment, deadline):
    harness, _, cwd = next(row for row in PHASES[phase][2] if row[1] == attachment)
    seconds = int(deadline - clock()) - 6
    if seconds <= 0:
        raise SystemExit("Live window expired")
    proc = subprocess.Popen(["/usr/bin/timeout", "--foreground", "--kill-after=5s", f"{seconds}s",
                             *harness_argv(run, phase, harness, attachment, cwd)],
                            env=environment(run, harness), cwd=run / cwd)
    previous_int = signal.signal(signal.SIGINT, lambda *_: None)
    previous_term = signal.signal(signal.SIGTERM, lambda *_: proc.terminate() if proc.poll() is None else None)
    try:
        code = proc.wait()
    finally:
        signal.signal(signal.SIGINT, previous_int)
        signal.signal(signal.SIGTERM, previous_term)
    save(run / "logs" / f"{phase}.{attachment}.exit.json", {"exit": code, "endBootSeconds": clock()})
    return code


def tmux_session(run, phase, deadline):
    tmux = ["/usr/bin/tmux", "-f", "/dev/null", "-S", str(run / "tmux.sock")]
    env = environment(run)
    env.pop("TMUX", None)
    started = False
    try:
        for idx, (_, attachment, cwd) in enumerate(PHASES[phase][2]):
            argv = ["/usr/bin/python3", str(Path(__file__).resolve()), "pane", str(run), phase,
                    attachment, str(deadline)]
            launch = ["new-session", "-d", "-s", phase, "-n", attachment] if idx == 0 else [
                "new-window", "-d", "-t", f"{phase}:", "-n", attachment]
            subprocess.run([*tmux, *launch, "-c", str(run / cwd), shlex.join(["exec", *argv])],
                           env=env, check=True)
            started = True
        subprocess.run([*tmux, "attach-session", "-t", phase], env=env, check=True,
                       timeout=max(1, deadline - clock()))
    finally:
        if started:
            panes = subprocess.run([*tmux, "list-panes", "-a", "-F", "#{pane_pid}"], env=env,
                                   text=True, capture_output=True, check=False)
            if panes.returncode == 0:
                for pid in panes.stdout.split():
                    try:
                        os.kill(int(pid), signal.SIGTERM)
                    except ProcessLookupError:
                        pass
                until = clock() + 6
                while clock() < until and any(not (run / "logs" / f"{phase}.{p[1]}.exit.json").is_file()
                                              for p in PHASES[phase][2]):
                    time.sleep(0.2)
                subprocess.run([*tmux, "kill-server"], env=env, capture_output=True, check=False)


def private_trial_root(run):
    return (run is not None and run.parent == PRIVATE_BASE and run.name.startswith("endo-hc001-")
            and not run.is_symlink() and run.is_dir() and run.stat().st_uid == os.getuid()
            and stat.S_IMODE(run.stat().st_mode) == 0o700 and (run / "prepared.json").is_file())


def previous_window(run, source):
    if not private_trial_root(source) or source == run:
        raise SystemExit("The previous attempt must be a separate private prepared root")
    logs = source / "logs"
    exited = logs / "b-pi.model-exit.json"
    launcher_exit = logs / "b-pi.launcher-exit.json"
    if not exited.is_file() or not launcher_exit.is_file() or not json.loads(exited.read_text())["ownedProcessExited"]:
        raise SystemExit("Close the previous operator attachment and confirm its worker cleanup first")
    if "request (7261 tokens) exceeds the available context size (4096 tokens)" not in (
        logs / "b-pi.llama.log"
    ).read_text():
        raise SystemExit("The previous trial does not have the recognised context refusal")
    return {**json.loads((source / "live-window.json").read_text()), "continuesFrom": source.name}


def live(run, phase, continue_window_from=None, accept_b_codex_watchdog=False):
    if not os.isatty(0) or not os.isatty(2):
        raise SystemExit("Use the operator's interactive requested terminal")
    with (run / "controller.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        ttl = PHASES[phase][1]
        state = run / "live-window.json"
        if not state.exists() and phase != "b-pi":
            raise SystemExit("The first authorised phase must be b-pi")
        if not state.exists():
            if continue_window_from is None:
                initial = {"end": clock() + 1800, "boot": Path("/proc/sys/kernel/random/boot_id").read_text().strip()}
            else:
                initial = previous_window(run, continue_window_from)
            save(state, initial)
        window = json.loads(state.read_text())
        if window["boot"] != Path("/proc/sys/kernel/random/boot_id").read_text().strip():
            raise SystemExit("Boot changed; the live window cannot be reconstructed")
        deadline = min(window["end"], clock() + ttl)
        if deadline - clock() < 25:
            raise SystemExit("Approved live window expired or too little time remains")
        model = None
        studio = None
        witness = None
        previous = {"b-codex": "b-pi", "c": "b-codex", "c-reopen": "c", "d": "c-reopen"}.get(phase)
        previous_exit = 124 if accept_b_codex_watchdog else 0
        if previous is not None and any(
            not (path := run / "logs" / f"{previous}.{attachment}.exit.json").is_file()
            or json.loads(path.read_text())["exit"] != previous_exit for _, attachment, _ in PHASES[previous][2]
        ):
            raise SystemExit("Previous stage has no matching reviewed exit receipt; stop for review")
        if accept_b_codex_watchdog and (
            not (run / "logs/b-codex.launcher-exit.json").is_file()
            or (run / "legacy/events/session-attachment.lock").exists()
        ):
            raise SystemExit("Phase C requires the reviewed Codex launcher receipt and released legacy writer")
        if phase == "b-codex" and (
            not (run / "logs/b-pi.operator-close.json").is_file()
            or not (run / "logs/b-pi.model-exit.json").is_file()
            or (run / "legacy/events/session-attachment.lock").exists()
        ):
            raise SystemExit("Phase B Pi's operator close and released legacy writer are required")
        save(run / "logs" / f"{phase}.started.json", {"startBootSeconds": clock(), "deadlineBootSeconds": deadline})
        try:
            if phase in ("b-pi", "b-codex"):
                prefix = "**B — both, sequentially:** "
                prompt = next(line.removeprefix(prefix) for line in (BUNDLE / "PROMPTS.md").read_text().splitlines()
                              if line.startswith(prefix))
            if phase == "b-pi":
                print("LIVE Phase B Pi only. In your browser, pair without session control and submit this prompt once:",
                      prompt, sep="\n", flush=True)
                print("Answer the approval here. When the reply lands, you must close the session.",
                      "To close after the reply, paste in a second Ghostty tab:",
                      shlex.join(["/usr/bin/python3", str(Path(__file__).resolve()), "close", str(run), phase]),
                      sep="\n", flush=True)
            if phase == "b-codex":
                print("LIVE Phase B Codex only, opening the same legacy store Pi closed.",
                      "Wait for the ready line: gpt-6.2-sol, readOnly, approvalPolicy on-request, reviewer user.",
                      "At the codex> prompt paste this line once, then independently answer its approval here:",
                      f"prompt {prompt}",
                      "Wait for the finished turn (use status or view); then type quit at codex> to close.",
                      sep="\n", flush=True)
            if phase in ("b-pi", "c", "d"):
                check_resources()
            if phase in ("c", "d"):
                subprocess.run([*CLI, "store", "init", "--root", str(run / PHASES[phase][0]),
                                "--format", "per-attachment-v1"], env=environment(run), check=True)
            if phase in ("b-pi", "c", "d"):
                model = start_owned(model_argv(), {"PATH": "/usr/bin:/bin", "HOME": str(run),
                                                   "CUDA_VISIBLE_DEVICES": "0"}, run / "logs" / f"{phase}.llama.log")
                save(run / "logs" / f"{phase}.model-owner.json", process_identity(model))
                ready_model(model, min(deadline - 15, clock() + 75))
                save(run / "logs" / f"{phase}.model-ready.json", {"bootSeconds": clock()})
            if phase == "c":
                studio = start_owned([*CLI, "studio", "--root", str(run / "concurrent"), "--port", "18092",
                                      "--key-file", str(run / "digest-key")],
                                     environment(run), run / "logs" / "c.studio.log")
            if phase in ("c", "d"):
                witness = start_owned(["/usr/bin/node", str(BUNDLE / "witness.mjs"), str(run / PHASES[phase][0]),
                                       str(ttl), *(row[1] for row in PHASES[phase][2])],
                                      environment(run), run / "logs" / f"{phase}.witness.log")
            if phase == "b-pi":
                pane(run, phase, "pi.control", min(deadline - 15, clock() + B_PI_ATTACHMENT_SECONDS + 6))
            elif phase == "b-codex":
                pane(run, phase, "codex.control", deadline - 15)
            else:
                tmux_session(run, phase, deadline - 15)
            for _, attachment, _ in PHASES[phase][2]:
                exit_file = run / "logs" / f"{phase}.{attachment}.exit.json"
                if not exit_file.is_file() or json.loads(exit_file.read_text())["exit"] != 0:
                    raise SystemExit("Harness shutdown nonzero or unknown; retain evidence and do not retry")
        finally:
            errors = []
            for name, proc in (("model", model), ("studio", studio), ("witness", witness)):
                if proc is None:
                    continue
                try:
                    code = stop_owned(proc)
                    save(run / "logs" / f"{phase}.{name}-exit.json",
                         {"exit": code, "ownedProcessExited": True, "endBootSeconds": clock()})
                    print(f"{phase}: owned {name} process exited ({code}).", flush=True)
                except (OSError, subprocess.SubprocessError) as error:
                    errors.append(f"{name}: {error}")
            if errors:
                raise SystemExit(f"Cleanup unverified: {'; '.join(errors)}")


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("prepare", "argv", "live", "pane", "close"))
    parser.add_argument("root", nargs="?", type=Path)
    parser.add_argument("phase", nargs="?", choices=PHASES)
    parser.add_argument("attachment", nargs="?")
    parser.add_argument("deadline", nargs="?", type=float)
    parser.add_argument("--accept-codex-native-retries", action="store_true")
    parser.add_argument("--continue-window-from", type=Path)
    parser.add_argument("--accept-b-codex-watchdog", action="store_true")
    args = parser.parse_args()
    if args.action == "prepare":
        return prepare()
    run = args.root
    if args.phase is None or not private_trial_root(run):
        parser.error("expected a private, prepared ~/.capy/work/endo-hc001-* root and a phase")
    if args.continue_window_from is not None and (args.action != "live" or args.phase != "b-pi"):
        parser.error("--continue-window-from is only for one explicitly re-authorised Phase B Pi launch")
    if args.accept_b_codex_watchdog and (args.action != "live" or args.phase != "c"):
        parser.error("--accept-b-codex-watchdog is only for the explicitly reviewed Phase C entry")
    if args.action == "argv":
        return print_plan(run, args.phase)
    if args.action == "pane":
        return pane(run, args.phase, args.attachment, args.deadline)
    if args.action == "close":
        if args.phase != "b-pi" or not os.isatty(0) or not os.isatty(2):
            parser.error("only the operator's terminal can close the Phase B Pi attachment")
        root = run / "legacy"
        endpoint = root / "control/pi.control/endpoint.sock"
        if not endpoint.is_socket() or not (run / "logs/b-pi.started.json").is_file():
            raise SystemExit("No open Phase B Pi attachment to close")
        save(run / "logs/b-pi.operator-close.json", {"bootSeconds": clock()})
        return subprocess.run([*CLI, "steer", "close", "--root", str(root), "--attachment", "pi.control"],
                              env=environment(run), timeout=5).returncode
    if args.phase in ("b-codex", "c", "d") and not args.accept_codex_native_retries:
        parser.error("built-in Codex retries violate the current constraint; get the operator's decision first")
    def terminate(*_):
        raise SystemExit(143)

    signal.signal(signal.SIGTERM, terminate)
    exit_status = 1
    started = run / "logs" / f"{args.phase}.started.json"
    receipt = run / "logs" / f"{args.phase}.launcher-exit.json"
    previously_started = started.exists()
    try:
        live(run, args.phase, args.continue_window_from, args.accept_b_codex_watchdog)
        exit_status = 0
    except SystemExit as error:
        if isinstance(error.code, int):
            exit_status = error.code
        raise
    except KeyboardInterrupt:
        exit_status = 130
        raise
    finally:
        if not previously_started and started.is_file():
            saved = {
                "launcherExit": exit_status, "endBootSeconds": clock(),
                "modelCleanupReceipt": (run / "logs" / f"{args.phase}.model-exit.json").is_file(),
                "harnessPanes": [attachment for _, attachment, _ in PHASES[args.phase][2]
                                 if (run / "logs" / f"{args.phase}.{attachment}.exit.json").is_file()],
            }
            save(receipt, saved)
            print(f"{args.phase}: launcher receipt: {json.dumps(saved)}", flush=True)
    return exit_status


if __name__ == "__main__":
    raise SystemExit(main())
