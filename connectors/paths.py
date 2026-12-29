import os
from pathlib import Path

CONFIG_DIR = Path(
    os.environ.get(
        "BUILDTRACK_CONNECTOR_CONFIG", Path.home() / ".config/buildtrack-connectors"
    )
)
STATE_DIR = Path(
    os.environ.get(
        "BUILDTRACK_CONNECTOR_STATE", Path.home() / ".local/state/buildtrack-connectors"
    )
)
PERSONAL_DIR = Path(
    os.environ.get(
        "BUILDTRACK_CONNECTIONS_DIR",
        Path.home() / ".local/share/buildtrack-connections",
    )
)
