import json
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit
import tempfile
from pathlib import Path

import httpx
import personal
import dropbox_files as files


class Dropbox(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(personal, 'HOME', self.tmp))
        (self.tmp/'key').write_bytes(personal.Fernet.generate_key())
        self.cfg = dict(origin="https://example.test", company="one", dropbox=dict(client_id="app", client_secret="test"), roles={}, members={})
        self.calls = []
        client = httpx.AsyncClient
        self.enterContext(patch.object(files.httpx, 'AsyncClient', lambda **kw: client(transport=httpx.MockTransport(self.route),**kw)))

    def route(self, request):
        self.calls.append(request.url.path)
        if request.url.path.endswith("/oauth2/token"):
            args = parse_qs(request.content.decode())
            self.assertEqual(args["client_id"], ["app"])
            self.assertTrue(args["code_verifier"])
            return httpx.Response(200, json=dict(access_token="sample", refresh_token="refresh",
                                                scope=getattr(self, "scope", files.SCOPE)))
        if request.url.path.endswith("get_current_account"):
            return httpx.Response(200,json=dict(account_id="owner",email="owner@example.test",root_info=dict(root_namespace_id="42")))
        self.assertEqual(json.loads(request.headers['Dropbox-API-Path-Root'])["root"],"42")
        self.assertEqual(request.headers["Authorization"],"Bearer sample")
        if request.url.path.endswith("continue"):
            self.assertEqual(json.loads(request.content), {"cursor":"next"})
            return httpx.Response(200,json=dict(entries=[],has_more=False))
        return httpx.Response(200,json=dict(entries=[{".tag":"file","id":"id:one","name":"A.pdf","path_display":"/A.pdf","rev":"1"}],cursor="next",has_more=True))

    async def test_personal_access(self):
        self.assertEqual(personal.grants(self.cfg,"a","member"),set())
        params=parse_qs(urlsplit(personal.start(self.cfg,"a","dropbox")).query)
        self.assertEqual(params["scope"], [files.SCOPE])
        self.assertEqual(params["token_access_type"],["offline"])
        self.assertEqual(params["redirect_uri"],["https://example.test/api/connections/dropbox/callback"])
        body=dict(action="browse",args={},company="one",id="dropbox")
        file=personal.path(self.cfg,"a","dropbox")
        token=dict(access="sample",account_id="owner",expires=9999999999)
        personal.save(file,token)
        with self.assertRaises(PermissionError):
            await personal.settings(self.cfg,"a",set(),body)
        with self.assertRaises(FileNotFoundError):
            await personal.settings(self.cfg,"b",{"dropbox"},body)
        page=await personal.settings(self.cfg,"a",{"dropbox"},body)
        self.assertEqual(page["entries"][0]["revision"],"1")
        page=await files.read("sample","owner",dict(cursor=page["cursor"]))
        self.assertIsNone(page["cursor"])
        self.assertTrue(self.calls[-1].endswith("list_folder/continue"))
        personal.save(file,dict(token,paused=True))
        with self.assertRaises(PermissionError):
            await personal.settings(self.cfg,"a",{"dropbox"},body)

    async def test_wrong_account(self):
        with self.assertRaises(PermissionError):
            await files.read("sample","other",{})
        self.assertEqual(self.calls,["/2/users/get_current_account"])

    async def test_consent_and_replay(self):
        async def consent():
            params = parse_qs(urlsplit(personal.start(self.cfg, "a", "dropbox")).query)
            body = dict(action="finish", company="one", provider="dropbox", code="sample", state=params["state"][0])
            rows = await personal.settings(self.cfg, "a", {"dropbox"}, body)
            self.assertEqual(rows[0]["account"], "owner@example.test")
            with self.assertRaises(PermissionError):
                await personal.settings(self.cfg, "a", {"dropbox"}, body)

        self.scope = files.SCOPE + " files.content.write"
        with self.assertRaises(PermissionError):
            await consent()
        self.assertFalse(personal.path(self.cfg, "a", "dropbox").exists())
        self.scope = files.SCOPE
        await consent()
        await personal.settings(self.cfg, "a", set(), dict(action="disconnect", company="one", id="dropbox"))
        self.assertFalse(personal.path(self.cfg, "a", "dropbox").exists())
