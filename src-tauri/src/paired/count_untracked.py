import os
import stat
import subprocess
import sys

git = ["git", "--no-optional-locks", "-c", "core.fsmonitor=false"]
cap = int(sys.argv[1])
limit_error = "Remote Git output exceeds the preview limit"

def config(*args):
    result = subprocess.run(git + ["config", *args], stdout=subprocess.PIPE)
    if result.returncode not in (0, 1):
        sys.exit(result.returncode)
    return result.stdout

def text_stat(count):
    return str(count).encode() + b"\t0"

def converted_stat(path):
    result = subprocess.run(
        git + ["--no-pager", "diff", "--no-index", "--no-ext-diff", "--no-textconv",
               "--numstat", "-z", "--", "/dev/null", path],
        stdout=subprocess.PIPE,
    )
    if result.returncode not in (0, 1):
        sys.exit(result.returncode)
    added, removed, _ = result.stdout.split(b"\t", 2)
    return added + b"\t" + removed

def count_file(path, binary, big_file_threshold):
    parts = path.split(b"/")
    directory = os.open(b".", os.O_RDONLY | os.O_DIRECTORY)
    try:
        for part in parts[:-1]:
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
            os.close(directory)
            directory = child
        name = parts[-1]
        mode = os.stat(name, dir_fd=directory, follow_symlinks=False).st_mode
        if stat.S_ISLNK(mode):
            target = os.readlink(name, dir_fd=directory)
            return text_stat(target.count(b"\n") + (bool(target) and not target.endswith(b"\n")))
        if not stat.S_ISREG(mode):
            raise OSError("Untracked path is no longer a regular file")
        flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
        with os.fdopen(os.open(name, flags, dir_fd=directory), "rb") as file:
            info = os.fstat(file.fileno())
            if not stat.S_ISREG(info.st_mode):
                raise OSError("Untracked path is no longer a regular file")
            if binary is True or (binary is None and info.st_size > big_file_threshold):
                return b"-\t-"
            chunk = file.read(8000)
            if binary is None and b"\0" in chunk:
                return b"-\t-"
            count = 0
            unterminated = False
            while chunk:
                count += chunk.count(b"\n")
                unterminated = not chunk.endswith(b"\n")
                chunk = file.read(65536)
            return text_stat(count + unterminated)
    finally:
        os.close(directory)

def main():
    with subprocess.Popen(
        git + ["ls-files", "--others", "--exclude-standard", "-z"],
        stdout=subprocess.PIPE,
    ) as files:
        paths = files.stdout.read(cap)
        if len(paths) >= cap:
            files.terminate()
            sys.exit(limit_error)
        if files.wait() != 0:
            sys.exit(files.returncode)
    if not paths:
        return

    threshold = int(config("--type=int", "--get", "core.bigFileThreshold") or 512 * 1024 * 1024)
    drivers = {}
    for entry in config("--null", "--get-regexp", r"^diff\..*\.binary$").split(b"\0"):
        key, sep, value = entry.partition(b"\n")
        drivers[key] = value.lower() if sep else b"true"
    attributes = subprocess.run(
        git + ["check-attr", "--stdin", "-z", "diff", "working-tree-encoding", "filter"],
        input=paths,
        stdout=subprocess.PIPE,
        check=True,
    ).stdout.split(b"\0")[:-1]
    stdout = sys.stdout.buffer
    total = 0
    for index in range(0, len(attributes), 9):
        path, _, diff, _, _, encoding, _, _, clean_filter = attributes[index:index + 9]
        if path.endswith(b"/"):
            continue
        custom = False
        if diff == b"set":
            binary = False
        elif diff == b"unset":
            binary = True
        else:
            driver = drivers.get(b"diff." + diff + b".binary")
            if driver in (None, b"auto"):
                binary = None
            else:
                binary = driver in (b"true", b"yes", b"on", b"1")
                custom = not binary and driver not in (b"false", b"no", b"off", b"0", b"")
        # Git applies worktree encodings and clean filters even with --no-textconv.
        no_value = (b"unspecified", b"unset", b"set")
        if custom or encoding not in no_value or clean_filter not in no_value:
            counts = converted_stat(path)
        else:
            counts = count_file(path, binary, threshold)
        row = counts + b"\t" + path + b"\0"
        total += len(row)
        if total >= cap:
            sys.exit(limit_error)
        stdout.write(row)

try:
    main()
except subprocess.CalledProcessError as error:
    sys.exit(error.returncode)
except OSError as error:
    sys.exit(str(error))
