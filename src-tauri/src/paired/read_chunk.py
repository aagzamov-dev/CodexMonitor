# Called with argv in a read-only sandbox. Walk directory descriptors so
# replacing a path with a symlink cannot redirect a later chunk.
import base64
import os
import stat
import sys

parts = sys.argv[1].split("/")
if any(part in ("", ".", "..") for part in parts):
    sys.exit(1)
flags = os.O_RDONLY | os.O_NOFOLLOW
directory = os.open(".", flags | os.O_DIRECTORY)
for part in parts[:-1]:
    child = os.open(part, flags | os.O_DIRECTORY, dir_fd=directory)
    os.close(directory)
    directory = child
fd = os.open(parts[-1], flags | os.O_NONBLOCK, dir_fd=directory)
info = os.fstat(fd)
if not stat.S_ISREG(info.st_mode):
    sys.exit(1)
data = os.pread(fd, int(sys.argv[3]), int(sys.argv[2]))
after = os.fstat(fd)
if (info.st_mtime_ns, info.st_ctime_ns) != (after.st_mtime_ns, after.st_ctime_ns):
    sys.exit(1)
version = f"{info.st_dev}-{info.st_ino}-{info.st_mtime_ns}-{info.st_ctime_ns}"
sys.stdout.write(f"{info.st_size} {version} " + base64.b64encode(data).decode("ascii"))
