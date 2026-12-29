"""Compare live MCP metadata to reviewed policy without auto-enabling changes."""

import hashlib
import json
import os
import tempfile
from copy import deepcopy

from jsonschema import FormatChecker, validate
from paths import STATE_DIR

ROOT = STATE_DIR


def fingerprint(tool):
    return hashlib.sha256(json.dumps(tool, sort_keys=True).encode()).hexdigest()


def report(module, tools, policy):
    rows = [
        "# " + module + " tools",
        "",
        "| Tool | Review | Restricted access | Owner | Available inputs |",
        "|---|---|---|---|---|",
    ]
    for name in sorted(tools.keys() | policy.keys()):
        rule = policy.get(name, {})
        t = tools.get(name)
        status = (
            "removed"
            if t is None
            else "new"
            if not rule
            else "reviewed"
            if rule["hash"] == fingerprint(t)
            else "changed"
        )
        access = rule.get("mode", "blocked") if status == "reviewed" else "blocked"
        if access == "approval":
            access = "proposal only (uid, body.memo)"
        elif access == "read":
            access = "read (" + ", ".join(rule["fields"]) + ")"
        props = (t or {}).get("inputSchema", {}).get("properties", {})
        fields = [k for k in props if k != "body"] + [
            "body." + k for k in props.get("body", {}).get("properties", {})
        ]
        rows.append(
            f"| {name} | {status} | {access} | {'full' if status == 'reviewed' else 'blocked'} | {', '.join(fields)} |"
        )
    return "\n".join(rows) + "\n"


def record(module, tools, policy):
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    for ext, data in [
        ("md", report(module, tools, policy)),
        ("json", json.dumps(tools, indent=2, sort_keys=True)),
    ]:
        with tempfile.NamedTemporaryFile(dir=ROOT, mode="w", delete=False) as f:
            f.write(data)
        os.replace(f.name, ROOT / f"{module}.{ext}")


def schema(tool, rule):
    if fingerprint(tool) != rule["hash"]:
        raise PermissionError
    s = deepcopy(tool["inputSchema"])
    props = s["properties"]
    s["properties"] = {k: props[k] for k in rule["fields"]}
    s["additionalProperties"] = False
    return s


def check(tool, rule, args):
    validate(args, schema(tool, rule), format_checker=FormatChecker())


def reviewed(tools, policy, name):
    return (
        name in tools
        and name in policy
        and fingerprint(tools[name]) == policy[name]["hash"]
    )


def full_schema(tools, policy, name):
    if not reviewed(tools, policy, name):
        raise PermissionError
    return tools[name]["inputSchema"]
