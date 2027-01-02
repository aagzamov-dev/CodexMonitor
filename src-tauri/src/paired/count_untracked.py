import base64
import gzip
import hashlib
import json
import os
import stat
import struct
import subprocess
import sys

git = ["git", "--no-optional-locks", "-c", "core.fsmonitor=false"]
cap = int(sys.argv[1])
attachment_paths = sys.argv[2:4]
limit_error = "Remote Git output exceeds the preview limit"

def config(*args):
    result = subprocess.run(git + ["config", *args], stdout=subprocess.PIPE)
    if result.returncode not in (0, 1):
        sys.exit(result.returncode)
    return result.stdout

def git_output(*args, input=None, limit=None):
    command = git + list(args)
    if limit is None:
        return subprocess.check_output(command, input=input)
    with subprocess.Popen(command, stdout=subprocess.PIPE) as child:
        output = child.stdout.read(limit)
        if len(output) >= limit:
            child.terminate()
            sys.exit(limit_error)
        if child.wait():
            sys.exit(child.returncode)
    return output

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

def count_settings(paths):
    threshold = int(config("--type=int", "--get", "core.bigFileThreshold") or 512 * 1024 * 1024)
    driver_config = config("--null", "--get-regexp", r"^diff\..*\.binary$")
    drivers = {}
    for entry in driver_config.split(b"\0")[:-1]:
        key, sep, value = entry.partition(b"\n")
        drivers[key] = value.lower() if sep else b"true"
    attributes = git_output(
        "check-attr", "--stdin", "-z", "diff", "working-tree-encoding", "filter", input=paths,
    )
    return threshold, driver_config, drivers, attributes

def path_settings(attributes, drivers):
    fields = attributes.split(b"\0")[:-1]
    no_value = (b"unspecified", b"unset", b"set")
    for index in range(0, len(fields), 9):
        path, _, diff, _, _, encoding, _, _, clean_filter = fields[index:index + 9]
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
        filtered = clean_filter not in no_value
        yield path, binary, custom or encoding not in no_value or filtered, filtered

def untracked_paths():
    return git_output("ls-files", "--others", "--exclude-standard", "-z", "--",
                      *attachment_paths, limit=cap)

def main():
    paths = untracked_paths()
    if not paths:
        return

    threshold, _, drivers, attributes = count_settings(paths)
    stdout = sys.stdout.buffer
    total = 0
    for path, binary, convert, _ in path_settings(attributes, drivers):
        if path.endswith(b"/"):
            continue
        if convert:
            counts = converted_stat(path)
        else:
            counts = count_file(path, binary, threshold)
        row = counts + b"\t" + path + b"\0"
        total += len(row)
        if total >= cap:
            sys.exit(limit_error)
        stdout.write(row)

def numstat(*args):
    return git_output(
        "--no-pager", "diff", *args, "--no-ext-diff", "--no-textconv", "--no-renames",
        "--no-relative", "--numstat", "-z", "--", limit=cap,
    ).decode("utf-8")

def pack(data):
    if len(data) <= 8192:
        return data
    return b"gzip:" + base64.b64encode(gzip.compress(data, compresslevel=9))

def compact_stats(raw, rows):
    # Align large numstats to the porcelain list by path, independent of Git's sort order.
    if len(raw) <= 8192:
        return raw
    counts = {}
    for entry in raw.split("\0")[:-1]:
        added, deleted, path = entry.split("\t", 2)
        counts[path] = [-1, -1] if added == "-" else [int(added), int(deleted)]
    return [counts.get(row[3:].decode("utf-8")) for row in rows]

def snapshot(previous):
    status_data = git_output(
        "status", "--porcelain=v1", "--no-renames", "-b", "-z", "--untracked-files=no", limit=cap,
    )
    tracked = status_data.split(b"\0")[1:-1]
    paths = untracked_paths().split(b"\0")[:-1]
    status_data += b"".join(b"?? " + path + b"\0" for path in paths)
    if len(status_data) >= cap:
        sys.exit(limit_error)
    status = status_data.decode("utf-8")
    rows = status_data.split(b"\0")[1:-1]
    staged = numstat("--cached") if any(row[:1] != b" " for row in tracked) else ""
    work = numstat() if any(row[1:2] != b" " for row in tracked) else ""

    fingerprint = hashlib.sha256()
    for field in (status_data, staged.encode("utf-8"), work.encode("utf-8")):
        fingerprint.update(struct.pack(">Q", len(field)))
        fingerprint.update(field)

    # Equal line counts can still describe different patches. Track index
    # object IDs and worktree metadata without transferring patch bodies.
    metadata = struct.Struct(">QQQQqq")
    if staged:
        command = git + ["diff", "--cached", "--raw", "--no-abbrev", "--no-renames", "-z", "--"]
        with subprocess.Popen(command, stdout=subprocess.PIPE) as child:
            for chunk in iter(lambda: child.stdout.read(65536), b""):
                fingerprint.update(chunk)
            if child.wait():
                sys.exit(child.returncode)
    for row in tracked:
        if row[1:2] in (b" ", b"D"):
            continue
        info = os.lstat(row[3:])
        fingerprint.update(metadata.pack(
            info.st_dev, info.st_ino, info.st_size, info.st_mode, info.st_mtime_ns, info.st_ctime_ns,
        ))

    settings = []
    filtered_counts = {}
    if paths:
        threshold, driver_config, drivers, attributes = count_settings(b"\0".join(paths) + b"\0")
        conversion_config = config(
            "--null", "--get-regexp",
            r"^(filter\.|core\.(autocrlf|eol|safecrlf|checkroundtripencoding)$)",
        )
        for field in (str(threshold).encode(), driver_config, attributes, conversion_config):
            fingerprint.update(struct.pack(">Q", len(field)))
            fingerprint.update(field)

        settings = list(path_settings(attributes, drivers))
        if [path for path, _, _, _ in settings] != paths:
            sys.exit("Unexpected Git attributes output")
        for path, _, _, filtered in settings:
            info = os.lstat(path.rstrip(b"/"))
            fingerprint.update(metadata.pack(
                info.st_dev, info.st_ino, info.st_size, info.st_mode, info.st_mtime_ns, info.st_ctime_ns,
            ))
            # Clean filters can depend on files or state outside the worktree path.
            if filtered and not path.endswith(b"/"):
                counts = converted_stat(path)
                filtered_counts[path] = counts
                fingerprint.update(struct.pack(">Q", len(counts)))
                fingerprint.update(counts)

    digest = fingerprint.hexdigest()
    if digest == previous:
        sys.stdout.buffer.write(b"same")
        return

    additions = []
    for path, binary, convert, _ in settings:
        if path.endswith(b"/"):
            additions.append(0)
            continue
        if path in filtered_counts:
            counts = filtered_counts[path]
        elif convert:
            counts = converted_stat(path)
        else:
            counts = count_file(path, binary, threshold)
        added = counts.split(b"\t", 1)[0]
        additions.append(-1 if added == b"-" else int(added))

    snapshot_data = [digest, status, compact_stats(staged, rows), compact_stats(work, rows), additions]
    data = json.dumps(snapshot_data, ensure_ascii=False, separators=(",", ":"))
    data = data.encode("utf-8")
    # Preserve separate list limits for unusually large combined results.
    wire_limit = min(cap, 512 * 1024)
    data = pack(data) if len(data) < cap else None
    if data is None or len(data) >= wire_limit:
        data = pack(status_data)
    if len(data) >= wire_limit:
        sys.exit(limit_error)
    sys.stdout.buffer.write(data)

try:
    if len(sys.argv) > 4:
        snapshot(sys.argv[4])
    else:
        main()
except subprocess.CalledProcessError as error:
    sys.exit(error.returncode)
except OSError as error:
    sys.exit(str(error))
except UnicodeDecodeError:
    sys.exit("Remote Git output is not valid UTF-8")
