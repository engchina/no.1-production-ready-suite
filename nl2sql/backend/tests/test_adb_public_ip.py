"""接続診断は有効な公開 IPv4 を取得した時点で照会を終える。"""

import io
from unittest.mock import patch

import pytest

from scripts.verify_adb_thin_mtls_from_env import print_public_ip

URLS = ("http://whatismyip.akamai.com/", "https://api.ipify.org", "https://ifconfig.me/ip")


@pytest.mark.parametrize("success", [0, 1, 2, None])
def test_public_ip_priority(success: int | None, capsys: pytest.CaptureFixture[str]) -> None:
    replies = [OSError(), io.BytesIO(b"blocked"), io.BytesIO(b"2001:db8::1")]
    if success is not None:
        replies[success] = io.BytesIO(b"198.51.100.8\n")
    with patch("urllib.request.urlopen", side_effect=replies) as get:
        print_public_ip(1)
    count = len(URLS) if success is None else success + 1
    assert [call.args[0].full_url for call in get.call_args_list] == list(URLS[:count])
    output = capsys.readouterr().out
    if success is None:
        assert "public_egress_ip=<not-detected>" in output
    else:
        assert "public_egress_ip=198.51.100.8" in output
        assert f"public_egress_ip_source={URLS[success]}" in output
