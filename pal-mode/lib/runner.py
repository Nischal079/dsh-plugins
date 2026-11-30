#!/usr/bin/env python3
"""PAL execution guard.

The Harness copies this file into the run directory and starts it under the
process sandbox. It applies resource limits, installs a Python audit hook that
denies writes outside the run directory, reads outside the workspace/run
directory/system roots, network access, process creation, and native calls
through ctypes, and then executes the submitted program as ``__main__``.

The OS sandbox remains the file-effect boundary. The audit hook is defense in
depth and is not a kernel boundary: a malicious native extension could bypass
it. Submitted code is model-generated and the Harness reports this limitation.
"""

import json
import os
import sys

try:
    import resource
except ImportError:  # Windows has no POSIX resource module
    resource = None
import time
import traceback

SYSTEM_READ_ROOTS = (
    "/usr",
    "/bin",
    "/sbin",
    "/etc",
    "/private/etc",
    "/System",
    "/Library",
    "/private/var",
    "/private/tmp",
    "/tmp",
    "/dev",
    "/proc",
    "/sys",
    "/opt",
    "/run",
    "/nix",
    "/snap",
)

# Denied outside the run/scratch directories even when a broad read root
# contains them (workspace dotfiles, home credentials, key material).
SENSITIVE_SEGMENTS = {
    ".dsh",
    ".ssh",
    ".aws",
    ".gnupg",
    ".config",
    ".kube",
    ".docker",
    ".password-store",
    "keychains",
}
SENSITIVE_NAMES = {
    ".netrc",
    ".git-credentials",
    ".npmrc",
    ".pypirc",
    "credentials",
    "credentials.yaml",
    "credentials.yml",
    "id_rsa",
    "id_dsa",
    "id_ecdsa",
    "id_ed25519",
}
SENSITIVE_PREFIXES = (".env", "credentials.")
SENSITIVE_SUFFIXES = (".pem", ".key", ".p12", ".pfx", ".keystore")

DENIED_EVENTS = {
    "subprocess.Popen": "process creation is blocked",
    "os.system": "process creation is blocked",
    "os.exec": "process creation is blocked",
    "os.posix_spawn": "process creation is blocked",
    "os.spawn": "process creation is blocked",
    "os.fork": "process creation is blocked",
    "os.forkpty": "process creation is blocked",
    "pty.spawn": "process creation is blocked",
    "os.startfile": "process creation is blocked",
}

WRITE_EVENTS = {
    "os.mkdir": (0,),
    "os.rmdir": (0,),
    "os.remove": (0,),
    "os.unlink": (0,),
    "os.chmod": (0,),
    "os.chown": (0,),
    "os.truncate": (0,),
    "os.utime": (0,),
}

TWO_PATH_WRITE_EVENTS = ("os.rename", "os.replace", "os.symlink", "os.link")


def _real(path):
    try:
        return os.path.realpath(os.fspath(path))
    except Exception:
        return ""


def _under(path, root):
    if not root:
        return False
    root = _real(root)
    if not root:
        return False
    return path == root or path.startswith(root + os.sep)


def _sensitive(real):
    lowered = real.lower()
    parts = [part for part in lowered.split(os.sep) if part]
    base = parts[-1] if parts else ""
    if any(part in SENSITIVE_SEGMENTS for part in parts):
        return True
    if base in SENSITIVE_NAMES:
        return True
    if base.startswith(SENSITIVE_PREFIXES):
        return True
    if base.endswith(SENSITIVE_SUFFIXES):
        return True
    return False


def _write_allowed(path, run_dir, scratch_dir):
    real = _real(path)
    if not real:
        return True
    if real == "/dev/null":
        return True
    return _under(real, run_dir) or (scratch_dir is not None and _under(real, scratch_dir))


def _read_allowed(path, roots, run_dir, scratch_dir, python_roots=()):
    real = _real(path)
    if not real:
        return True
    if real == "/dev/null":
        return True
    if _under(real, run_dir) or (scratch_dir is not None and _under(real, scratch_dir)):
        return True
    # The interpreter and its stdlib may live under a credential-looking
    # directory (for example ~/.dsh/dsh-runtimes/...). Python roots are
    # checked before the credential denylist so imports keep working.
    for root in python_roots:
        if root and _under(real, root):
            return True
    if _sensitive(real):
        return False
    return any(_under(real, root) for root in roots)


def _check_path(path, write, run_dir, read_roots, scratch_dir, python_roots=()):
    if isinstance(path, int):
        return
    try:
        text = os.fspath(path)
    except Exception:
        return
    if isinstance(text, bytes):
        try:
            text = os.fsdecode(text)
        except Exception:
            return
    if not isinstance(text, str) or text == "":
        return
    if write:
        if not _write_allowed(text, run_dir, scratch_dir):
            raise PermissionError(
                "PAL sandbox: writes are limited to the run and scratch directories: %s" % text
            )
    else:
        if not _read_allowed(text, read_roots, run_dir, scratch_dir, python_roots):
            raise PermissionError(
                "PAL sandbox: reads outside the workspace, run/scratch directory and Python/system paths are blocked: %s"
                % text
            )


def _install_guard(run_dir, workspace, scratch_dir):
    python_roots = [
        getattr(sys, "prefix", ""),
        getattr(sys, "base_prefix", ""),
        os.path.dirname(os.path.abspath(sys.executable)),
    ]
    roots = []
    for candidate in (
        run_dir,
        workspace,
        scratch_dir if scratch_dir is not None else "",
        getattr(sys, "prefix", ""),
        getattr(sys, "base_prefix", ""),
        getattr(sys, "exec_prefix", ""),
        getattr(sys, "base_exec_prefix", ""),
        os.path.dirname(getattr(sys, "executable", "")) if getattr(sys, "executable", "") else "",
    ):
        if isinstance(candidate, str) and candidate:
            roots.append(candidate)
    try:
        import sysconfig

        for value in sysconfig.get_paths().values():
            if isinstance(value, str) and value:
                roots.append(value)
    except Exception:
        pass
    roots.extend(SYSTEM_READ_ROOTS)

    def hook(event, args):
        if event == "open":
            path = args[0] if len(args) > 0 else None
            mode = args[1] if len(args) > 1 else None
            flags = args[2] if len(args) > 2 else 0
            write = False
            if isinstance(mode, str):
                write = any(character in mode for character in "wax+")
            elif isinstance(flags, int):
                write = bool(
                    flags
                    & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND)
                )
            _check_path(path, write, run_dir, roots, scratch_dir, python_roots)
            return
        if event in ("os.listdir", "os.scandir", "os.stat", "os.lstat", "os.access"):
            if args:
                _check_path(args[0], False, run_dir, roots, scratch_dir, python_roots)
            return
        if event in WRITE_EVENTS:
            for index in WRITE_EVENTS[event]:
                if len(args) > index:
                    _check_path(args[index], True, run_dir, roots, scratch_dir, python_roots)
            return
        if event in TWO_PATH_WRITE_EVENTS:
            for index in (0, 1):
                if len(args) > index:
                    _check_path(args[index], True, run_dir, roots, scratch_dir, python_roots)
            return
        if event.startswith("socket.") or event.startswith("urllib.") or event.startswith("http.client"):
            raise PermissionError("PAL sandbox: network access is blocked")
        if event in DENIED_EVENTS:
            raise PermissionError("PAL sandbox: %s" % DENIED_EVENTS[event])
        if event.startswith("ctypes."):
            raise PermissionError(
                "PAL sandbox: native calls through ctypes are blocked"
            )
        if event in ("os.chdir", "os.chroot"):
            return

    sys.addaudithook(hook)


def _set_limit(name, value):
    try:
        resource_name = getattr(resource, name)
    except AttributeError:
        return
    try:
        resource.setrlimit(resource_name, (value, value))
    except (ValueError, OSError):
        pass


def _install_limits(limits):
    memory_mb = int(limits.get("memoryMb", 2048) or 2048)
    cpu_seconds = int(limits.get("cpuSeconds", 121) or 121)
    max_output = int(limits.get("maxOutputBytes", 262144) or 262144)
    address_space = memory_mb * 1024 * 1024
    _set_limit("RLIMIT_AS", address_space)
    _set_limit("RLIMIT_CPU", max(1, cpu_seconds))
    _set_limit("RLIMIT_FSIZE", max(1024 * 1024, min(max_output * 8, 64 * 1024 * 1024)))
    _set_limit("RLIMIT_NOFILE", 256)
    _set_limit("RLIMIT_CORE", 0)
    if sys.platform.startswith("linux"):
        _set_limit("RLIMIT_NPROC", 64)


def _write_report(path, report):
    if not path:
        return
    try:
        payload = json.dumps(report, allow_nan=False).encode("utf-8")
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        try:
            os.write(descriptor, payload)
        finally:
            os.close(descriptor)
    except Exception:
        pass


def _exit_code_of(value):
    if value is None:
        return 0
    if isinstance(value, bool):
        return int(value)
    if isinstance(value, int):
        return value if -255 <= value <= 255 else 1
    try:
        sys.stderr.write("%s\n" % value)
    except Exception:
        pass
    return 1


def main():
    limits = {}
    try:
        limits = json.loads(os.environ.get("PAL_LIMITS", "{}") or "{}")
    except Exception:
        limits = {}

    run_dir = os.environ.get("PAL_RUN_DIR") or os.getcwd()
    workspace = os.environ.get("PAL_WORKSPACE") or run_dir
    scratch_dir = os.environ.get("PAL_SCRATCH") or None
    report_path = os.environ.get("PAL_REPORT", "")

    _install_limits(limits)
    if hasattr(sys, "setrecursionlimit"):
        try:
            sys.setrecursionlimit(6000)
        except Exception:
            pass
    _install_guard(run_dir, workspace, scratch_dir)

    program = sys.argv[1] if len(sys.argv) > 1 else ""
    started = time.time()
    exit_code = 0
    ok = True
    error = None

    if not program or not os.path.isfile(program):
        ok = False
        exit_code = 2
        error = {"type": "FileNotFoundError", "message": "no program file was supplied"}
        try:
            sys.stderr.write("PAL: no program file was supplied\n")
        except Exception:
            pass
    else:
        try:
            with open(program, "r", encoding="utf-8") as handle:
                source = handle.read()
            compiled = compile(source, program, "exec")
            namespace = {
                "__name__": "__main__",
                "__file__": program,
                "__package__": None,
                "__builtins__": __builtins__,
            }
            exec(compiled, namespace)
        except SystemExit as raised:
            exit_code = _exit_code_of(raised.code)
            ok = exit_code == 0
            if not ok:
                error = {"type": "SystemExit", "message": "program exited with code %s" % exit_code}
        except BaseException as raised:
            exit_code = 1
            ok = False
            try:
                traceback.print_exc()
            except Exception:
                pass
            try:
                detail = "".join(
                    traceback.format_exception(type(raised), raised, raised.__traceback__)
                )
            except Exception:
                detail = "%s: %s" % (type(raised).__name__, raised)
            error = {
                "type": type(raised).__name__,
                "message": str(raised)[:2000],
                "traceback": detail[:8000],
            }

    duration_ms = round((time.time() - started) * 1000)
    _write_report(
        report_path,
        {
            "ok": ok,
            "exitCode": exit_code,
            "durationMs": duration_ms,
            "error": error,
        },
    )
    try:
        sys.stdout.flush()
        sys.stderr.flush()
    except Exception:
        pass
    raise SystemExit(exit_code)


if __name__ == "__main__":
    main()
