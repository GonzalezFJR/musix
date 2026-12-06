"""Visor de partituras en el chat (MCP Apps, fase M5): herramienta `show_score`
enlazada a un recurso `ui://`, y la partitura servida con CORS para el iframe."""

from __future__ import annotations

import json

from app.mcp_viewer import VIEWER_URI

from .test_mcp import client, needs_node, new_token, rpc  # noqa: F401  (fixture)
from .test_mcp_files import path, riff


def test_show_score_is_bound_to_the_viewer_resource(client, user_headers):
    token = new_token(client, user_headers)["token"]  # cuenta standard: es ligero
    tools = {t["name"]: t for t in rpc(client, token, "tools/list").json()["result"]["tools"]}
    assert tools["show_score"]["_meta"]["ui"]["resourceUri"] == VIEWER_URI
    assert tools["show_score"]["annotations"]["readOnlyHint"] is True

    listed = rpc(client, token, "resources/list").json()["result"]["resources"]
    assert any(r["uri"] == VIEWER_URI for r in listed)
    read = rpc(client, token, "resources/read", {"uri": VIEWER_URI}).json()["result"]["contents"][0]
    assert read["mimeType"] == "text/html;profile=mcp-app"
    assert "https://musix.test/embed/alphaTab.min.js" in read["text"] and "{base}" not in read["text"]
    csp = read["_meta"]["ui"]["csp"]
    assert csp == {"connectDomains": ["https://musix.test"], "resourceDomains": ["https://musix.test"]}


@needs_node
def test_show_score_returns_a_readable_link(client, user_headers):
    token = new_token(client, user_headers)["token"]
    pid, _ = riff(client, token)
    resp = rpc(client, token, "tools/call", {"name": "show_score",
                                             "arguments": {"project_id": pid, "from_bar": 1, "to_bar": 0}})
    result = resp.json()["result"]
    assert not result.get("isError"), result
    data = result["structuredContent"]
    assert data["project_id"] == pid and data["title"] == "Riff"
    assert data["from_bar"] == 1 and data["to_bar"] == 1  # rango al revés: se corrige
    assert "Riff" in result["content"][0]["text"] and data["open_url"] in result["content"][0]["text"]

    # El iframe del cliente (otro origen) la lee sin sesión gracias al CORS abierto.
    score = client.get(path(data["score_url"]), headers={"Origin": "https://abc.claudemcpcontent.com"})
    assert score.status_code == 200
    assert score.headers["access-control-allow-origin"] == "*"
    assert json.loads(score.content)["score"]["tracks"]

    other = rpc(client, token, "tools/call", {"name": "show_score", "arguments": {"project_id": "nope"}})
    assert other.json()["result"]["isError"]
