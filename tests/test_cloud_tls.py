"""Offline Compose contract. The opt-in smoke uses disposable containers, never the live stack."""
from pathlib import Path
import http.client
import json
import os
import secrets
import shutil
import ssl
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SMOKE = os.environ.get("KNOWLEDGE_TLS_SMOKE_BIN")


@unittest.skipUnless(shutil.which("docker") and shutil.which("openssl"), "requires Docker Compose and OpenSSL")
class CloudTLS(unittest.TestCase):
    def setUp(self):
        if subprocess.run(["docker", "compose", "version"], capture_output=True, timeout=10).returncode:
            self.skipTest("requires Docker Compose")
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        server = self.root / "server"
        server.mkdir()
        for name in ("compose.yaml", "compose.tls.yaml", "compose.cloud-v3.yaml", "haproxy.cfg"):
            shutil.copyfile(ROOT / "server" / name, server / name)
        self.tls = self.root / "tls"
        self.env = dict(
            HOME=tmp.name, PATH="/usr/bin:/bin", COMPOSE_DISABLE_ENV_FILE="1",
            DOCKER_HOST="unix:///nonexistent-in-offline-test",
            ENGRAM_TLS_DIR=str(self.tls), ENGRAM_TLS_ADDRESS="127.0.0.1", ENGRAM_V3_VOLUME="fixture-only",
            ENGRAM_TLS_UID=str(os.getuid()), ENGRAM_TLS_GID=str(os.getgid()),
            ENGRAM_REF="1dafc0f63051b2214100f7bd801357e4aab61c26", ENGRAM_VERSION="fixture",
            ENGRAM_CLOUD_BIND_ADDRESS="127.0.0.1", ENGRAM_CLOUD_PORT="18080",
            POSTGRES_USER="fixture", POSTGRES_DB="fixture", POSTGRES_PASSWORD=secrets.token_hex(24),
            ENGRAM_CLOUD_TOKEN=secrets.token_hex(24), ENGRAM_CLOUD_ALLOWED_PROJECTS="fixture",
            ENGRAM_CLOUD_ADMIN=secrets.token_hex(24), ENGRAM_JWT_SECRET=secrets.token_hex(32),
        )
        self.issue = ["bash", str(ROOT / "server/prepare-tls.sh"), str(self.tls), "127.0.0.1", "127.0.0.1/32"]
        self.compose = ["docker", "compose", "-p", "tlsfixture" + secrets.token_hex(6),
                        "-f", "server/compose.yaml", "-f", "server/compose.tls.yaml"]

    def command(self, args, *, env=None, check=True):
        result = subprocess.run(args, cwd=self.root, env=env or self.env, capture_output=True,
                                timeout=100, check=False)
        if check and result.returncode:
            self.fail(f"{Path(args[0]).name} failed ({result.returncode}); output suppressed")
        return result

    def test_certificate_and_ports(self):
        self.assertNotEqual(self.command(self.issue[:-2] + ["0.0.0.0", "0.0.0.0/0"], check=False).returncode, 0)
        self.command(self.issue)
        self.assertNotEqual(self.command(self.issue, check=False).returncode, 0)
        self.assertEqual((self.tls / "proxy/server.pem").stat().st_mode & 0o777, 0o600)
        self.assertFalse((self.tls / "proxy/ca.key").exists())
        services = json.loads(self.command(self.compose + ["config", "--format", "json"]).stdout)["services"]
        for name in ("postgres", "engram-cloud"):
            self.assertFalse(services[name].get("ports"))
        tls = services["engram-tls"]
        self.assertFalse(tls.get("environment") or tls.get("env_file"))
        self.assertTrue(all(vol["read_only"] for vol in tls["volumes"]))
        self.assertEqual([(port["host_ip"], port["published"]) for port in tls["ports"]], [("127.0.0.1", "8443")])
        candidate = self.compose + ["-f", "server/compose.cloud-v3.yaml"]
        model = json.loads(self.command(candidate + ["config", "--format", "json"]).stdout)
        self.assertEqual(model["volumes"]["engram-cloud-postgres"], {"name": "fixture-only", "external": True})
        v3 = model["services"]
        self.assertTrue(v3["postgres"] == services["postgres"])
        self.assertFalse(v3["engram-cloud"].get("build") or v3["engram-cloud"].get("ports"))
        self.assertEqual(v3["engram-cloud"]["image"], "opencode-knowledge-engram:3.7.2-opencode.1")

    @unittest.skipUnless(SMOKE, "opt-in: local Docker images, free loopback port 8443, isolated Engram binary")
    def test_synthetic_replication(self):
        self.command(self.issue)
        self.env["DOCKER_HOST"] = "unix:///var/run/docker.sock"
        (self.root / "server/test.yaml").write_text(
            "volumes: !reset {}\nservices:\n  postgres:\n    restart: 'no'\n    volumes: !reset []\n    tmpfs: [/var/lib/postgresql/data]\n"
            "  engram-tls:\n    restart: 'no'\n  engram-cloud:\n    restart: 'no'\n")
        cmd = self.compose + ["-f", "server/compose.cloud-v3.yaml", "-f", "server/test.yaml"]
        self.addCleanup(self.command, cmd + ["down", "--volumes", "--timeout", "3"])
        up = cmd + ["up", "--wait", "--wait-timeout", "65", "--pull", "never", "--no-build"]
        self.command(up + ["postgres", "engram-cloud"])
        network = json.loads(self.command(["docker", "network", "inspect", cmd[3] + "_default"]).stdout)[0]
        gateway = network["IPAM"]["Config"][0]["Gateway"]
        (self.tls / "proxy/lan.acl").write_text(f"127.0.0.1\n{gateway}\n")
        self.command(up + ["--no-deps", "engram-tls"])
        context = ssl.create_default_context(cafile=str(self.tls / "ca.crt"))

        def get(path):
            conn = http.client.HTTPSConnection("127.0.0.1", 8443, context=context, timeout=5)
            try:
                conn.request("GET", path)
                return conn.getresponse().status
            finally:
                conn.close()

        self.assertEqual(get("/health"), 200)
        self.assertEqual(get("/sync/pull"), 403)
        with self.assertRaises(ssl.SSLCertVerificationError):
            http.client.HTTPSConnection("127.0.0.1", 8443, context=ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT),
                                        timeout=5).connect()
        (self.tls / "proxy/clients.acl").write_text(f"127.0.0.1\n{gateway}\n")
        self.command(cmd + ["up", "--no-deps", "--force-recreate", "--wait", "--pull", "never", "engram-tls"])
        self.assertEqual(get("/dashboard"), 403)
        self.assertEqual(get("/sync/pull"), 401)
        client = dict(HOME=str(self.root), PATH="/usr/bin:/bin", ENGRAM_NO_UPDATE_CHECK="1",
                      SSL_CERT_FILE=str(self.tls / "ca.crt"), ENGRAM_CLOUD_AUTOSYNC="0",
                      ENGRAM_CLOUD_SERVER="https://127.0.0.1:8443", ENGRAM_CLOUD_TOKEN=self.env["ENGRAM_CLOUD_TOKEN"])
        config = self.root / "fixture.conf"
        config.touch(mode=0o600)
        config.write_text("OPENCODE_KNOWLEDGE_CLOUD_SERVER=https://127.0.0.1:8443\n"
                          "OPENCODE_KNOWLEDGE_CLOUD_PROJECTS=fixture\n")
        client["OPENCODE_KNOWLEDGE_CLOUD_TOKEN"] = self.env["ENGRAM_CLOUD_TOKEN"]
        client["OPENCODE_KNOWLEDGE_ENGRAM_BIN"] = SMOKE
        for name in ("writer", "reader"):
            client["ENGRAM_DATA_DIR"] = str(self.root / name)
            self.command([SMOKE, "cloud", "enroll", "fixture"], env=client)
            if name == "writer":
                self.command([SMOKE, "save", "TLS fixture", "synthetic", "--project", "fixture"], env=client)
            action = "sync" if name == "writer" else "pull"
            self.command([sys.executable, "-IB", str(ROOT / "scripts/knowledge_sync.py"),
                          action, "--config", str(config)], env=client)
        result = self.command([SMOKE, "search", "synthetic", "--project", "fixture"], env=client)
        self.assertTrue(b"TLS fixture" in result.stdout)
