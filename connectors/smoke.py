import asyncio
import os
import sys
from pathlib import Path

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


async def check():
    params = StdioServerParameters(
        command=sys.executable,
        args=[
            str(Path(__file__).with_name("bridge.py")),
            os.environ["BUILDTRACK_OWNER_CLIENT"],
        ],
    )
    async with stdio_client(params) as streams, ClientSession(*streams) as client:
        await client.initialize()
        names = [t.name for t in (await client.list_tools()).tools]
        print(len(names), "tools", flush=True)
        if "--owner" in sys.argv:
            import re

            import gusto
            import truss

            expected = {"gusto_" + n for n in set(gusto.POLICY) | set(gusto.REPORTS)}
            expected.update(
                "truss_"
                + re.sub(
                    r"(?<!^)(?=[A-Z])", "_", n.removesuffix("ViaIntegration")
                ).lower()
                for n in [*truss.POLICY, truss.MEMO]
            )
            assert set(names) == expected and len(names) == len(expected)
            for tool in ["gusto_get_pay_schedules", "truss_get_company"]:
                assert not (await client.call_tool(tool, {})).isError
                print(tool, "succeeded")
            return
        payroll = [n for n in names if n.startswith("gusto_")]
        if "--gusto" in sys.argv or payroll:
            import gusto

            expected = {
                "gusto_" + n for n, r in gusto.POLICY.items() if r["mode"] == "read"
            }
            expected.update("gusto_" + n for n in gusto.REPORTS)
            assert set(payroll) == expected
            assert not (await client.call_tool("gusto_get_pay_schedules", {})).isError
            print("Gusto schedule read succeeded")
        names = [n for n in names if not n.startswith("gusto_")]
        assert names.count("truss_update_payment_memo") == 1
        names.remove("truss_update_payment_memo")
        assert len(names) == 12 and all(
            n.startswith(("truss_get_", "truss_list_", "truss_retrieve_"))
            for n in names
        )
        assert (await client.call_tool("truss_not_a_tool", {})).isError
        assert not (await client.call_tool("truss_get_company", {})).isError
        print("Unknown tool blocked and company read succeeded")


asyncio.run(check())
