import json
import os
import re
import secrets
import sys
from fcntl import LOCK_EX, flock

from paths import CONFIG_DIR


def issue(name, modules):
    if not re.fullmatch("[a-z0-9-]+", name) or not modules:
        raise SystemExit("Supply a client name and enabled module names")
    os.umask(0o077)
    root = CONFIG_DIR
    root.mkdir(parents=True, exist_ok=True)
    with (root / "lock").open("a") as lock:
        flock(lock, LOCK_EX)
        config = root / "clients.json"
        clients = json.loads(config.read_text()) if config.exists() else {}
        token = secrets.token_urlsafe(48)
        clients[name] = dict(token=token, modules=modules)
        for target, data in [
            (root / (name + ".token"), token),
            (config, json.dumps(clients)),
        ]:
            tmp = target.with_suffix(".tmp")
            tmp.write_text(data)
            tmp.replace(target)


if __name__ == "__main__":
    issue(sys.argv[1], sys.argv[2:])
