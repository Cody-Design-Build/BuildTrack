"""Forward owner stdio clients to the private Streamable HTTP endpoint."""

import json
import re
import sys

import httpx
from paths import CONFIG_DIR


def main(client):
    if not re.fullmatch("[a-z0-9-]+", client):
        raise ValueError("Invalid client")
    key = CONFIG_DIR / (client + ".token")
    with httpx.Client(
        timeout=60,
        trust_env=False,
        headers={
            "Authorization": "Bearer " + key.read_text().strip(),
            "Accept": "application/json, text/event-stream",
        },
    ) as session:
        for line in sys.stdin:
            response = session.post("http://127.0.0.1:18472/mcp", json=json.loads(line))
            response.raise_for_status()
            if response.content:
                print(json.dumps(response.json()), flush=True)


if __name__ == "__main__":
    main(sys.argv[1])
